import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath, readdir, rmdir, unlink, mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fingerprint } from './channel.mjs'
import { checkStructure, contracts, creationInputs, emptyGraph, graphForRun, nodeIssues, orderGraph, uuid } from './model.mjs'

const timestamp = () => new Date().toISOString()
export const uploadLimit = 20 * 1024 * 1024
// 画布原图优先：嗅探确认为 PNG/JPEG/WebP 且客户端声明图片时可到 64 MiB；音视频仍 20 MiB。
export const imageUploadLimit = 64 * 1024 * 1024
export const documentLimit = 32 * 1024 * 1024
// 旧标签和旧取件地址的摘要只用于识别迁移，不用于构造请求地址。
const legacyKind = '0906d2f9ae88923306f24048bb0ee997'
const legacyChannel = 'b8ca06fa9f29534e1fc97825657bba96'
const isLegacy = value => typeof value === 'string' && fingerprint(value) === legacyKind

export function failure(status, message) {
  return Object.assign(new Error(message), { status })
}

function initialDocument(name) {
  const projectId = randomUUID()
  return {
    schemaVersion: 1,
    project: { id: projectId, name, createdAt: timestamp() },
    graph: { id: randomUUID(), projectId, name: '主画布', headRevisionId: null, draftSeq: 0, draft: emptyGraph() },
    revisions: [], assets: [], assetVersions: [], runs: [], nodeRuns: [],
  }
}

export async function replaceFile(filePath, bytes) {
  const temporary = `${filePath}.${randomUUID()}.tmp`
  try {
    const file = await open(temporary, 'wx')
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, filePath)
  } finally {
    await rm(temporary, { force: true }).catch(() => {})
  }
}

export function sniff(bytes) {
  const tag = (offset, text) => bytes.subarray(offset, offset + text.length).toString('ascii') === text
  const hex = (count, prefix) => bytes.subarray(0, count).toString('hex') === prefix
  if (bytes.length >= 24 && hex(8, '89504e470d0a1a0a') && tag(12, 'IHDR')) return ['image', 'image/png']
  if (bytes.length >= 16 && hex(3, 'ffd8ff')) return ['image', 'image/jpeg']
  if (bytes.length >= 16 && tag(0, 'RIFF') && tag(8, 'WEBP')) return ['image', 'image/webp']
  if (bytes.length >= 44 && tag(0, 'RIFF') && tag(8, 'WAVE')) return ['audio', 'audio/wav']
  if (bytes.length >= 16 && (tag(0, 'ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) return ['audio', 'audio/mpeg']
  if (bytes.length >= 16 && tag(4, 'ftyp')) return ['video', 'video/mp4']
  throw failure(415, '不识别该文件；支持 PNG、JPEG、WebP、WAV、MP3、MP4')
}

export function addAsset(document, { name, kind, mediaType, bytes, digest, source }) {
  const projectId = document.project.id
  const createdAt = timestamp()
  const asset = { id: randomUUID(), projectId, name, kind, createdAt }
  const version = {
    id: randomUUID(), projectId, assetId: asset.id, seq: 1, createdAt, kind, mediaType,
    byteLength: bytes, sha256: digest, source,
  }
  document.assets.push(asset)
  document.assetVersions.push(version)
  return version
}

function checkedDocument(document) {
  if (document?.schemaVersion !== 1 || !uuid(document.project?.id) || !uuid(document.graph?.id) ||
      document.graph.projectId !== document.project.id || !Number.isSafeInteger(document.graph.draftSeq) ||
      !['revisions', 'assets', 'assetVersions', 'runs', 'nodeRuns'].every(key => Array.isArray(document[key])) ||
      checkStructure(document.graph.draft, document.assetVersions)) throw new Error('状态文件损坏或版本不支持')
  for (const run of document.runs) {
    if (!isLegacy(run.mode)) continue
    run.mode = 'live'
    run.channelId = legacyChannel
  }
  for (const version of document.assetVersions) {
    if (isLegacy(version.source?.kind)) version.source.kind = 'live'
  }
  return document
}

// The first project shares its directory with settings, exports and all other projects.
// Never remove a directory tree. Enumerate only project-owned files, and reject links.
async function deletionPlan(root,key,retry){
  const conflict=()=>failure(409,'项目目录或文件异常，已停止清理')
  const check=async(path,dir)=>{
    try{
      const stat=await lstat(path)
      if(stat.isSymbolicLink()||!(dir?stat.isDirectory():stat.isFile())||await realpath(path)!==path)throw conflict()
      return true
    }catch(e){if(e.code==='ENOENT')return false;throw e}
  }
  if(key!=='default'&&!uuid(key))throw conflict()
  const base=await realpath(root)
  const folder=key==='default'?base:join(base,'projects',key)
  if(key!=='default'&&(!await check(join(base,'projects'),true)||!await check(folder,true))){
    if(retry)return async()=>{}
    throw conflict()
  }
  const files=[]
  const doc=join(folder,'document.json')
  if(await check(doc,false)){
    const state=JSON.parse(await readFile(doc,'utf8'))
    if(!uuid(state?.project?.id)||!Array.isArray(state.runs))throw conflict()
    if(state.runs.some(r=>['running','queued','preflight','pending'].includes(r.status)))
      throw failure(409,'项目有未结束的任务，请先恢复项目并核对运行记录')
  }else if(!retry)throw conflict()
  const blobs=join(folder,'blobs')
  const hasBlobs=await check(blobs,true)
  if(hasBlobs)for(const entry of await readdir(blobs)){
    if(!/^[0-9a-f]{64}$/.test(entry))throw conflict()
    const file=join(blobs,entry)
    if(await check(file,false))files.push(file)
  }
  for(const name of ['studio-draft.json','studio-draft.json.bak','document.previous.json','document.json']){
    const file=join(folder,name)
    if(await check(file,false))files.push(file)
  }
  return async()=>{
    for(const file of files)await unlink(file)
    if(hasBlobs)await rmdir(blobs)
    if(key!=='default'&&!(await readdir(folder)).length)await rmdir(folder)
  }
}

export function createProjectCatalog(dataRoot) {
  const root = resolve(dataRoot)
  const indexPath = join(root, 'projects.json')
  const defaultKey = 'default'
  const stores = new Map()
  let index
  let tail = Promise.resolve()
  const schedule = work => {
    const next = tail.then(work)
    tail = next.catch(() => {})
    return next
  }
  async function loadIndex() {
    if (index) return index
    try {
      const saved = JSON.parse(await readFile(indexPath, 'utf8'))
      const { keys, active } = saved
      if (!Array.isArray(keys) || !keys.length || keys.some(k=>k!==defaultKey&&!uuid(k)) ||
          (saved.trash!==undefined&&(!Array.isArray(saved.trash)||saved.trash.some(k=>!keys.includes(k)||k===active))) ||
          new Set(keys).size !== keys.length || !keys.includes(active)) throw new Error('项目索引损坏')
      index = saved
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      index = { keys: [defaultKey], active: defaultKey }
    }
    return index
  }
  function projectAt(keys, key, trash = [], names = {}) {
    if (trash.includes(key)) throw failure(409, '项目已在回收站，请先恢复')
    if (!keys.includes(key)) throw failure(404, '找不到该项目')
    const projects = keys.map((id, i) => ({ key: id, name: names[id] || (id === defaultKey ? '本地设计项目' : `项目 ${i + 1}`) }))
    const folder = key === defaultKey ? root : join(root, 'projects', key)
    if (!stores.has(key)) stores.set(key, createStore(folder, projects.find(project => project.key === key).name))
    return { key, projects: projects.filter(p=>!trash.includes(p.key)),
      recycled: projects.filter(p=>trash.includes(p.key)), folder, store: stores.get(key) }
  }
  return {
    open: key => schedule(async () => {
      const current = await loadIndex()
      return projectAt(current.keys, key ?? current.active, current.trash, current.names)
    }),
    change: ({ action, projectKey, name, targets, confirmed }) => schedule(async () => {
      const current = await loadIndex()
      const retrying=new Set(current.purging||[])
      if(action==='purge'||action==='emptyTrash'){
        const trash=new Set(current.trash||[])
        if(confirmed!==true||!Array.isArray(targets)||!targets.length||targets.length!==new Set(targets).size||
          (action==='purge'?targets.length!==1:targets.length!==trash.size)||
          targets.some(k=>k===current.active||!current.keys.includes(k)||!trash.has(k)))
          throw failure(409,'回收站内容已变化，请刷新后重新确认')
        const plans=[]
        for(const id of targets)plans.push(await deletionPlan(root,id,retrying.has(id)))
        const persist=async next=>{
          await replaceFile(indexPath,Buffer.from(JSON.stringify(next)+'\n'))
          index=next
        }
        // A partial purge can only be resumed by explicit confirmation. Never auto-delete on open.
        await persist({...current,purging:[...new Set([...retrying,...targets])]})
        try{
          for(const erase of plans)await erase()
          const removed=new Set(targets)
          const names={...current.names}
          current.keys.forEach((id,i)=>{
            if(removed.has(id)){delete names[id];stores.delete(id)}
            else if(!names[id])names[id]=id===defaultKey?'本地设计项目':'项目 '+(i+1)
          })
          const keep=k=>!removed.has(k)
          await persist({...current,names,keys:current.keys.filter(keep),trash:[...trash].filter(keep),purging:[...retrying].filter(keep)})
        }catch{throw failure(409,'清理未完成，关闭占用文件后请再次确认彻底删除')}
        const project=projectAt(index.keys,index.active,index.trash,index.names)
        return {project,document:await project.store.read(),removed:targets}
      }
      if(retrying.has(projectKey))throw failure(409,'项目删除中断，请再次彻底删除')
      if (!['new','select','trash','restore','rename'].includes(action)) throw failure(400,'未知的项目操作')
      if (action !== 'new' && !current.keys.includes(projectKey)) throw failure(404,'项目不存在')
      const trash = new Set(current.trash || [])
      const names = { ...current.names }
      let key = current.active
      if (action === 'new'){
        key=randomUUID()
        const used=new Set(current.keys.map((id,i)=>names[id]||(id===defaultKey?'本地设计项目':'项目 '+(i+1))))
        let number=current.keys.length+1
        while(used.has('项目 '+number))number++
        names[key]='项目 '+number
      }
      if (action === 'select') key = projectKey
      if (action === 'rename') {
        if (typeof name!=='string' || !name.trim() || name.length>48 || /[\x00-\x1f]/.test(name)) throw failure(400,'项目名称须为 1–48 个字符')
        names[projectKey] = name.trim()
      }
      if (action === 'trash') {
        const target=projectAt(current.keys,projectKey,[...trash],names)
        if ((await target.store.read()).runs.some(run=>['running','queued','preflight','pending'].includes(run.status)))
          throw failure(409,'请先等待项目任务结束')
        trash.add(projectKey)
        if (key===projectKey) key=current.keys.find(id=>!trash.has(id))
        if (!key) throw failure(409,'至少保留一个项目，请先新建项目')
      }
      if (action === 'restore') trash.delete(projectKey)
      const keys = action === 'new' ? [...current.keys, key] : current.keys
      const project = projectAt(keys, key, [...trash], names)
      // Materialize the target before making it active. The old project stays in place.
      const document = await project.store.read()
      if (key !== current.active || action!=='select') {
        const next = { ...current, keys, active: key, trash:[...trash], names }
        await replaceFile(indexPath, Buffer.from(JSON.stringify(next) + '\n'))
        index = next
      }
      return { project, document }
    }),
  }
}

export function createStore(dataRoot, projectName = '本地设计项目') {
  const folder = resolve(dataRoot)
  const documentPath = join(folder, 'document.json')
  const blobs = join(folder, 'blobs')
  let tail = Promise.resolve()
  let document
  const schedule = operation => {
    const next = tail.then(operation)
    tail = next.catch(() => {})
    return next
  }
  async function load() {
    if (document) return document
    await mkdir(blobs, { recursive: true })
    try {
      document = checkedDocument(JSON.parse(await readFile(documentPath, 'utf8')))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await commit(initialDocument(projectName))
    }
    return document
  }
  async function commit(next) {
    const bytes = Buffer.from(JSON.stringify(next) + '\n')
    if (bytes.length > documentLimit) throw failure(413, '项目 JSON 已达 32 MiB，不能继续追加；请备份后迁移')
    if (document) {
      const previous = Buffer.from(JSON.stringify(document) + '\n')
      await replaceFile(join(folder, 'document.previous.json'), previous)
    }
    await replaceFile(documentPath, bytes)
    document = next
  }
  function requireEmpty(current) {
    if (current.graph.draftSeq !== 0 || current.graph.draft.nodes.length || current.graph.draft.edges.length ||
        ['revisions', 'assets', 'assetVersions', 'runs', 'nodeRuns'].some(key => current[key].length))
      throw failure(409, '当前工作台已有项目。请在空白工作台导入，现有项目未被覆盖。')
  }
  return {
    read: () => schedule(async () => structuredClone(await load())),
    requireEmptyProject: () => schedule(async () => requireEmpty(await load())),
    importProject: (snapshot, staged) => schedule(async () => {
      requireEmpty(await load())
      const next = checkedDocument(snapshot)
      for (const { filePath, sha256 } of staged) await rename(filePath, join(blobs, sha256))
      await commit(next)
      return structuredClone(next)
    }),
    transact: change => schedule(async () => {
      const next = structuredClone(await load())
      const writeOutput = async (kind, name, nodeRunId, { bytes, mediaType }) => {
        const digest = createHash('sha256').update(bytes).digest('hex')
        await replaceFile(join(blobs, digest), bytes)
        return addAsset(next, { name, kind, mediaType, bytes: bytes.length, digest, source: { kind: 'live', nodeRunId } })
      }
      const result = await change(next, writeOutput)
      await commit(next)
      return structuredClone(result)
    }),
    save: ({ draftSeq, graph } = {}) => schedule(async () => {
      const current = await load()
      if (draftSeq !== current.graph.draftSeq) throw failure(409, '保存冲突：磁盘上有更新版本，当前编辑没有被覆盖')
      const problem = checkStructure(graph, current.assetVersions)
      if (problem) throw failure(400, problem)
      if (JSON.stringify(current.graph.draft) === JSON.stringify(graph)) return structuredClone(current)
      const next = structuredClone(current)
      const seq = draftSeq + 1
      const cleanGraph = structuredClone(graph)
      const revision = { id: randomUUID(), projectId: next.project.id, graphId: next.graph.id,
        parentRevisionId: next.graph.headRevisionId, seq, createdAt: timestamp(), graph: cleanGraph }
      next.revisions.push(revision)
      next.graph = { ...next.graph, draftSeq: seq, headRevisionId: revision.id, draft: structuredClone(cleanGraph) }
      await commit(next)
      return structuredClone(next)
    }),
    importFile: (rawName, bytes, options = {}) => schedule(async () => {
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw failure(413, '文件不能为空')
      const [kind, mediaType] = sniff(bytes)
      const limit = options?.image === true && kind === 'image' ? imageUploadLimit : uploadLimit
      if (bytes.length > limit) throw failure(413, kind === 'image' && options?.image === true ? '图片最大 64 MiB' : '文件最大 20 MiB')
      const name = rawName.replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 180) || '未命名素材'
      const digest = createHash('sha256').update(bytes).digest('hex')
      const next = structuredClone(await load())
      const existing = next.assetVersions.some(version => version.sha256 === digest)
      if (!existing) await replaceFile(join(blobs, digest), bytes)
      const version = addAsset(next, { name, kind, mediaType, bytes: bytes.length, digest, source: { kind: 'import' } })
      await commit(next)
      return { versionId: version.id, document: structuredClone(next) }
    }),
    getMedia: versionId => schedule(async () => {
      if (!uuid(versionId)) throw failure(404, '找不到该素材版本')
      const current = await load()
      const version = current.assetVersions.find(item => item.id === versionId && item.projectId === current.project.id)
      if (!version?.sha256 || !/^[0-9a-f]{64}$/.test(version.sha256)) throw failure(404, '找不到真实素材文件')
      return { version: structuredClone(version), filePath: join(blobs, version.sha256) }
    }),
    run: (revisionId, { operationId, fallback, targetNodeId = null } = {}) => schedule(async () => {
      const next = structuredClone(await load())
      const existing = operationId && next.runs.find(item => item.id === operationId)
      if (existing && (existing.revisionId !== revisionId || (existing.targetNodeId ?? null) !== targetNodeId))
        throw failure(409, '确认与图版本或目标不匹配')
      if (existing && existing.status !== 'preflight') return { runId: existing.id, document: next }
      const revision = next.revisions.find(item => item.id === revisionId && item.projectId === next.project.id && item.graphId === next.graph.id)
      if (!revision) throw failure(404, '找不到已保存的图版本')
      const graph = graphForRun(revision.graph, targetNodeId)
      if (!graph) throw failure(400, '创作目标不存在或不是生图／生视频节点')
      const problem = checkStructure(revision.graph, next.assetVersions)
      if (problem) throw failure(400, problem)
      const issues = nodeIssues(graph, next.assetVersions, revision.graph)
      const invalid = Object.values(issues).find(issue => issue.invalid)
      if (invalid) throw failure(400, invalid.invalid)
      if (Object.values(issues).some(issue => issue.invalid || issue.missing.length) || !Object.keys(issues).length)
        throw failure(400, '图为空或存在未接必填端口／无效参数')
      const run = {
        id: operationId ?? randomUUID(), projectId: next.project.id, graphId: next.graph.id, revisionId, status: 'completed',
        mode: 'mock', createdAt: existing?.createdAt ?? timestamp(), finishedAt: null,
        ...(targetNodeId ? { targetNodeId } : {}), ...(fallback ? { fallback } : {}),
      }
      const byId = new Map(graph.nodes.map(node => [node.id, node]))
      const incoming = new Map()
      for (const edge of graph.edges) {
        const list = incoming.get(edge.target.nodeId) ?? []
        list.push(edge)
        incoming.set(edge.target.nodeId, list)
      }
      const outputsByNode = new Map()
      for (const nodeId of orderGraph(graph)) {
        const node = byId.get(nodeId)
        const nodeRun = {
          id: randomUUID(), projectId: next.project.id, runId: run.id, nodeId, status: 'completed', inputs: {}, outputs: {},
        }
        nodeRun.inputs = { ...Object.fromEntries((incoming.get(nodeId) ?? []).map(edge =>
          [edge.target.portId, outputsByNode.get(edge.source.nodeId)[edge.source.portId]])), ...creationInputs(node) }
        if (node.kind === 'text') nodeRun.outputs.text = { kind: 'text', text: node.params.text }
        if (node.kind === 'import') {
          const version = next.assetVersions.find(item => item.id === node.params.assetVersionId)
          nodeRun.outputs.media = { kind: version.kind, assetVersionId: version.id }
        }
        if (['image', 'video', 'speech'].includes(node.kind)) {
          const port = contracts[node.kind].outputs[0]
          const asset = addAsset(next, { name: node.title, kind: port.type, mediaType: null, bytes: 0,
            digest: null, source: { kind: 'mock', nodeRunId: nodeRun.id } })
          nodeRun.outputs[port.id] = { kind: port.type, assetVersionId: asset.id }
        }
        outputsByNode.set(nodeId, nodeRun.outputs)
        next.nodeRuns.push(nodeRun)
      }
      run.finishedAt = timestamp()
      if (existing) next.runs[next.runs.indexOf(existing)] = run
      else next.runs.push(run)
      await commit(next)
      return { runId: run.id, document: structuredClone(next) }
    }),
  }
}
