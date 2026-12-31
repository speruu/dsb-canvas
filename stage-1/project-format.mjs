import { checkStructure, uuid } from './model.mjs'
import { failure } from './store.mjs'

export const shaPattern = /^[a-f0-9]{64}$/
export const mediaLimit = 64 * 1024 * 1024
const mediaKinds = { 'image/png': 'image', 'image/jpeg': 'image', 'image/webp': 'image',
  'video/mp4': 'video', 'audio/wav': 'audio', 'audio/mpeg': 'audio' }
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const primitive = value => value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)
const positive = value => Number.isSafeInteger(value) && value > 0
const mediaName = value => typeof value === 'string' && value.length > 0 && value.length <= 180

function require(condition, detail) {
  if (!condition) throw failure(422, `项目记录无效：${detail}`)
}

function flat(item, keys) {
  require(record(item), '应为对象')
  return Object.fromEntries(keys.split(' ').filter(key => Object.hasOwn(item, key)).map(key => {
    require(primitive(item[key]), `${key} 字段类型错误`)
    return [key, item[key]]
  }))
}

function list(value, copy) {
  require(Array.isArray(value), '应为清单')
  return value.map(copy)
}

function graphCopy(graph) {
  require(record(graph), '缺少图')
  return {
    ...(graph.movie===undefined?{}:{movie:structuredClone(graph.movie)}),
    ...(graph.sheets===undefined?{}:{sheets:structuredClone(graph.sheets)}),
    nodes: list(graph.nodes, node => ({
      ...flat(node, 'id kind version title parentId snapshot'),
      ...(node.batchIds===undefined?{}:{batchIds:list(node.batchIds,id=>{require(uuid(id),'批量编号无效');return id})}), position: flat(node.position, 'x y'),
      params: flat(node.params, 'text assetVersionId size count duration resolution aspectRatio voice format delivery speaker speed label modelId width height slots mixed useMask frameMode quality tier soundtrack emotion style similarity'),
      ...(node.creation === undefined ? {} : { creation: {
        ...flat(node.creation, 'prompt referenceMode maskId'),
        ...(node.creation.extraRefs===undefined?{}:{extraRefs:list(node.creation.extraRefs,id=>{require(uuid(id),'参考图编号无效');return id})}),
        reference: node.creation.reference === null ? null : flat(node.creation.reference, 'nodeId assetVersionId label'),
      } }),
    })),
    edges: list(graph.edges, edge => ({
      ...flat(edge, 'id'), source: flat(edge.source, 'nodeId portId'), target: flat(edge.target, 'nodeId portId'),
    })),
  }
}

function portValues(values) {
  require(record(values), '缺少端口值')
  const copy = value => flat(value, 'kind text assetVersionId')
  return Object.fromEntries(['text', 'media', 'prompt', 'reference', 'mask', 'videoRef', 'audioRef', ...Array.from({length:15},(_,i)=>'reference'+(i+2)), 'image', 'images', 'video', 'audio']
    .filter(port => Object.hasOwn(values, port))
    .map(port => [port, port === 'images' ? list(values[port], copy) : copy(values[port])]))
}

function index(records, label, projectId) {
  const result = new Map()
  for (const row of records) {
    require(uuid(row.id) && row.projectId === projectId && !result.has(row.id), `${label} ID 重复或不属于本项目`)
    result.set(row.id, row)
  }
  return result
}

// Project data is copied by fields. Host configuration, task credentials and remote handles
// are deliberately outside the portable format.
export function portableDocument(raw) {
  require(raw?.schemaVersion === 1, '项目版本不受支持')
  const document = {
    schemaVersion: 1,
    project: flat(raw.project, 'id name createdAt'),
    graph: { ...flat(raw.graph, 'id projectId name headRevisionId draftSeq'), draft: graphCopy(raw.graph.draft) },
    revisions: list(raw.revisions, row => ({
      ...flat(row, 'id projectId graphId parentRevisionId seq createdAt'), graph: graphCopy(row.graph),
    })),
    assets: list(raw.assets, row => flat(row, 'id projectId name kind createdAt')),
    assetVersions: list(raw.assetVersions, row => ({
      ...flat(row, 'id projectId assetId seq createdAt kind mediaType byteLength sha256'),
      source: flat(row.source, 'kind nodeRunId'),
    })),
    runs: list(raw.runs, run => ({
      ...flat(run, 'id projectId graphId revisionId status mode createdAt finishedAt targetNodeId fallback outcome'),
      ...(run.budget ? { budget: flat(run.budget, 'totalCents waveCents concurrency maxRunCny unknownCount') } : {}),
      ...(run.mode === 'live' ? { archived: true } : {}),
    })),
    nodeRuns: list(raw.nodeRuns, step => ({
      ...flat(step, 'id projectId runId nodeId status issue simulated'),
      inputs: portValues(step.inputs), outputs: portValues(step.outputs),
      ...(step.execution ? { execution: flat(step.execution, 'phase kind model submittedAt') } : {}),
    })),
  }
  const { project, graph } = document
  require(uuid(project.id) && uuid(graph.id) && graph.projectId === project.id && mediaName(project.name) && mediaName(graph.name),
    '项目或画布标识不合法')
  const revisions = index(document.revisions, '图版本', project.id)
  const assets = index(document.assets, '素材', project.id)
  const versions = index(document.assetVersions, '素材版本', project.id)
  const runs = index(document.runs, '运行', project.id)
  const steps = index(document.nodeRuns, '节点运行', project.id)
  const blobs = new Map()
  for (const version of versions.values()) {
    const asset = assets.get(version.assetId)
    require(asset && mediaName(asset.name) && asset.kind === version.kind && positive(version.seq), '素材版本关联无效')
    if (version.source.kind !== 'import')
      require(['live', 'mock'].includes(version.source.kind) && steps.has(version.source.nodeRunId), '生成素材缺少来源记录')
    if (version.source.kind === 'mock') {
      require(version.sha256 === null && version.byteLength === 0 && version.mediaType === null, '模拟素材有意外字节')
      continue
    }
    require(typeof version.sha256 === 'string' && shaPattern.test(version.sha256) && positive(version.byteLength) &&
      version.byteLength <= mediaLimit && Object.hasOwn(mediaKinds, version.mediaType) &&
      mediaKinds[version.mediaType] === version.kind, '媒体元数据无效')
    const entry = blobs.get(version.sha256)
    if (entry) {
      require(entry.byteLength === version.byteLength && entry.mediaType === version.mediaType, '同一素材哈希的元数据冲突')
      entry.names.add(asset.name)
    } else blobs.set(version.sha256, { version, names: new Set([asset.name]), byteLength: version.byteLength, mediaType: version.mediaType })
  }
  require(!checkStructure(graph.draft, document.assetVersions), '草稿结构无效')
  const head = revisions.get(graph.headRevisionId)
  require(graph.headRevisionId === null ? graph.draftSeq === 0 && !revisions.size : head?.seq === graph.draftSeq, '当前图版本不存在')
  const revisionNodes = new Map()
  for (const revision of revisions.values()) {
    require(revision.graphId === graph.id && positive(revision.seq) &&
      (revision.parentRevisionId === null ? revision.seq === 1 : revisions.get(revision.parentRevisionId)?.seq === revision.seq - 1),
    '图版本链无效')
    require(!checkStructure(revision.graph, document.assetVersions), `图版本 v${revision.seq} 的结构无效`)
    revisionNodes.set(revision.id, new Set(revision.graph.nodes.flatMap(node => node.batchIds||[node.id])))
  }
  for (const run of runs.values()) {
    const nodes = revisionNodes.get(run.revisionId)
    require(run.graphId === graph.id && nodes && ['live', 'mock'].includes(run.mode) &&
      ['preflight', 'running', 'blocked', 'completed'].includes(run.status) &&
      (run.targetNodeId == null || nodes.has(run.targetNodeId)), '运行未关联有效图版本')
  }
  for (const step of steps.values()) {
    const run = runs.get(step.runId)
    require(run && revisionNodes.get(run.revisionId).has(step.nodeId) &&
      ['waiting', 'active', 'failed', 'completed'].includes(step.status), '节点运行关联无效')
    for (const value of [...Object.values(step.inputs).flat(), ...Object.values(step.outputs).flat()])
      require(value.kind === 'text' ? typeof value.text === 'string' :
        versions.get(value.assetVersionId)?.kind === value.kind && ['image', 'video', 'audio'].includes(value.kind),
      '运行记录的素材版本缺失或类型不匹配')
  }
  return { document, blobs }
}
