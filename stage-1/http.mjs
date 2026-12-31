import { draftRoutes } from './draft-store.mjs'
import { exportRoutes } from './exports.mjs'
import { localRoutes } from './local-jobs.mjs'
import { settingsRoutes } from './settings.mjs'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { profiles } from './profiles.mjs'
import { createGeneration, createSubmissionQueue } from './generation.mjs'
import { createProvider } from './provider.mjs'
import { archiveType, exportProject, importProject } from './project-archive.mjs'
import { createProjectCatalog, failure, imageUploadLimit, uploadLimit } from './store.mjs'

const routeRoot = '/api/design-studio'
const bodyLimit = 2 * 1024 * 1024
const responseHeaders = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (value, status = 200) => Response.json(value, { status, headers: responseHeaders })

async function boundedRead(request, limit) {
  if (Number(request.headers.get('content-length')) > limit) throw failure(413, '请求体超过大小限制')
  if (!request.body) return Buffer.alloc(0)
  let size = 0
  const chunks = []
  for await (const chunk of request.body.values({ preventCancel: true })) {
    size += chunk.byteLength
    if (size > limit) throw failure(413, '请求体超过大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function readJson(request) {
  if (request.headers.get('content-type') !== 'application/json') throw failure(415, '需要 JSON 请求')
  const bytes = await boundedRead(request, bodyLimit)
  let body
  try {
    body = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw failure(400, 'JSON 无效')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, '请求必须是 JSON 对象')
  return body
}

async function mediaResponse(store, request) {
  const { filePath, version } = await store.getMedia(new URL(request.url).searchParams.get('id'))
  const headers = { ...responseHeaders, 'content-type': version.mediaType, 'content-length': version.byteLength, 'accept-ranges': 'bytes' }
  const range = request.headers.get('range')
  if (!range) return new Response(Readable.toWeb(createReadStream(filePath)), { headers })
  const match = /^bytes=(\d+)-(\d*)$/.exec(range)
  const start = Number(match?.[1])
  const end = Math.min(Number(match?.[2] || version.byteLength - 1), version.byteLength - 1)
  if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    return new Response(null, { status: 416, headers: { ...responseHeaders, 'content-range': `bytes */${version.byteLength}` } })
  }
  const bytes = Readable.toWeb(createReadStream(filePath, { start, end }))
  return new Response(bytes, { status: 206, headers: { ...headers, 'content-length': end - start + 1,
    'content-range': `bytes ${start}-${end}/${version.byteLength}` } })
}

export async function createStudioRoutes({ dataRoot, configFile, adapter, local }) {
  const catalog = createProjectCatalog(dataRoot)
  const activeProfile = adapter ? null : (await profiles(configFile)).active
  let provider = adapter ?? createProvider(activeProfile)
  let channelName = activeProfile?.channel.state==='configured' ? activeProfile.name : undefined
  let submissions = createSubmissionQueue(provider.concurrency)
  const generations = new Map()
  const pending=new Set()
  let active = 0, editing = false
  function attach(project) {
    const { key, projects, store } = project
    if (!generations.has(key)) generations.set(key, createGeneration(store, provider, submissions))
    const generation = generations.get(key)
    const decorate = document => ({ ...jobs.decorate(document), generation:{...document.generation,channelName}, backgroundRuns:document.runs.filter(r=>pending.has(r.id)).map(r=>r.id), projectKey: key, projects, recycled:project.recycled,
      project:{...document.project,name:projects.find(p=>p.key===key).name} })
    return { ...project, generation, decorate, view: document => decorate(generation.view(document)) }
  }
  const route = (method, suffix, handle) => ({
    path: routeRoot + suffix,
    methods: [method],
    requestBody: method === 'POST' ? 'streaming' : 'buffered',
    async fetch(request) {
      try {
        const execution = suffix === '/confirm' || suffix === '/action'
        const config = suffix === '/save-settings' && method === 'POST'
        if ((config && (active || editing)) || (execution && editing)) throw failure(409, '渠道正在使用，请稍后再试')
        if (execution) active++
        if (config) editing = true
        try { return await handle(request) }
        finally {
          if (execution) active--
          if (config) editing = false
        }
      } catch (error) {
        if (!error.status) console.error('[design-studio] 本地请求处理失败')
        return json({ error: error.status ? error.message : '本地项目读写失败' }, error.status ?? 500)
      }
    },
  })
  const projectRoute = (method, suffix, handle) => route(method, suffix, async request => {
    const key = new URL(request.url).searchParams.get('project')
    return handle(request, attach(await catalog.open(key)))
  })
  const jobs = localRoutes({ route, projectRoute, readJson, json, dataRoot, local })
  function updateProvider({channel,name}) {
    channelName = channel.state==='configured' ? name : undefined
    provider = createProvider({ channel })
    submissions = createSubmissionQueue(provider.concurrency)
    generations.clear()
  }
  return [
    ...jobs.routes,
    ...draftRoutes({projectRoute,json,readJson}),
    ...exportRoutes({ projectRoute, dataRoot, boundedRead, json }),
    ...settingsRoutes({ route, projectRoute, readJson, json, dataRoot, configFile, updateProvider }),
    projectRoute('GET', '', async (_request, { store, view }) => json(view(await store.read()))),
    projectRoute('GET', '/media', (request, { store }) => mediaResponse(store, request)),
    projectRoute('POST', '/save', async (request, { store, view }) => json(view(await store.save(await readJson(request))))),
    projectRoute('POST', '/run', async (request, { store, view }) => {
      const { revisionId } = await readJson(request)
      const payload = await store.run(revisionId)
      return json({ ...payload, document: view(payload.document) })
    }),
    projectRoute('POST', '/confirm', async (request, { generation, decorate }) => {
      const { revisionId, operationId, targetNodeId, configurationId, allowSimulation, background, pins, visual, acceptUnknown } = await readJson(request)
      generation.checkConfiguration(configurationId)
      const args=[revisionId,operationId,targetNodeId,allowSimulation!==false,configurationId]
      if(background===true){
        // Acknowledge only after validation, preflight and durable creation of the run.
        // Keep the original serialized job and settings lock alive until its final result.
        let accept
        const started=new Promise(resolve=>{accept=resolve})
        const job=generation.confirm(...args,receipt=>{
          active++
          pending.add(operationId)
          const finish=()=>{pending.delete(operationId);active--}
          job.then(finish,finish)
          accept(json({...receipt,document:decorate(receipt.document)},202))
        },pins,{visual,acceptUnknown})
        return Promise.race([started,job.then(receipt=>json({...receipt,document:decorate(receipt.document)}))])
      }
      const payload=await generation.confirm(...args,null,pins,{visual,acceptUnknown})
      return json({ ...payload, document: decorate(payload.document) })
    }),
    projectRoute('POST', '/action', async (request, { generation, decorate }) => {
      const { runId, stepId, action } = await readJson(request)
      const payload = await generation.act(runId, stepId, action)
      return json({ ...payload, document: decorate(payload.document) })
    }),
    projectRoute('POST', '/upload', async (request, { store, view }) => {
      if (request.headers.get('content-type') !== 'application/octet-stream') throw failure(415, '需要二进制文件')
      // 仅客户端明确声明图片时放宽读取上限；store 仍按魔数复核类型与 20/64 MiB 限制。
      const image = new URL(request.url).searchParams.get('image') === '1'
      const bytes = await boundedRead(request, image ? imageUploadLimit : uploadLimit)
      const payload = await store.importFile(new URL(request.url).searchParams.get('name') ?? '', bytes, { image })
      return json({ ...payload, document: view(payload.document) }, 201)
    }),
    projectRoute('GET', '/export-project', async (request, { store }) => {
      const { size, body } = await exportProject(store, request.signal)
      return new Response(body, { headers: { ...responseHeaders, 'content-type': archiveType, 'content-length': size,
        'content-disposition': 'attachment; filename="dsb-canvas-project.tar"' } })
    }),
    projectRoute('POST', '/import-project', async (request, { store, folder, view }) => {
      if (request.headers.get('content-type') !== archiveType) throw failure(415, '请选择设计模式导出的 TAR 项目包')
      return json(view(await importProject(store, folder, request)), 201)
    }),
    route('POST', '/project', async request => {
      const { project, document, removed=[] } = await catalog.change(await readJson(request))
      for(const id of removed)generations.delete(id)
      return json(attach(project).view(document))
    }),
  ]
}
