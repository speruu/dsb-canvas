import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { loadChannel } from './channel.mjs'
import { createGeneration } from './generation.mjs'
import { createProvider } from './provider.mjs'
import { archiveType, exportProject, importProject } from './project-archive.mjs'
import { createStore, failure, uploadLimit } from './store.mjs'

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

export async function createStudioRoutes({ dataRoot, configFile, adapter }) {
  const store = createStore(dataRoot)
  const generation = createGeneration(store, adapter ?? createProvider({ channel: await loadChannel(configFile) }))
  const route = (method, suffix, handle) => ({
    path: routeRoot + suffix,
    methods: [method],
    requestBody: method === 'POST' ? 'streaming' : 'buffered',
    async fetch(request) {
      try {
        return await handle(request)
      } catch (error) {
        if (!error.status) console.error('[design-studio] 本地请求处理失败')
        return json({ error: error.status ? error.message : '本地项目读写失败' }, error.status ?? 500)
      }
    },
  })
  return [
    route('GET', '', async () => json(generation.view(await store.read()))),
    route('GET', '/media', request => mediaResponse(store, request)),
    route('POST', '/save', async request => json(generation.view(await store.save(await readJson(request))))),
    route('POST', '/run', async request => {
      const { revisionId } = await readJson(request)
      const payload = await store.run(revisionId)
      return json({ ...payload, document: generation.view(payload.document) })
    }),
    route('POST', '/confirm', async request => {
      const { revisionId, operationId, targetNodeId, configurationId } = await readJson(request)
      generation.checkConfiguration(configurationId)
      return json(await generation.confirm(revisionId, operationId, targetNodeId))
    }),
    route('POST', '/action', async request => {
      const { runId, stepId, action } = await readJson(request)
      return json(await generation.act(runId, stepId, action))
    }),
    route('POST', '/upload', async request => {
      if (request.headers.get('content-type') !== 'application/octet-stream') throw failure(415, '需要二进制文件')
      const bytes = await boundedRead(request, uploadLimit)
      const payload = await store.importFile(new URL(request.url).searchParams.get('name') ?? '', bytes)
      return json({ ...payload, document: generation.view(payload.document) }, 201)
    }),
    route('GET', '/export-project', async request => {
      const { size, body } = await exportProject(store, request.signal)
      return new Response(body, { headers: { ...responseHeaders, 'content-type': archiveType, 'content-length': size,
        'content-disposition': 'attachment; filename="dsb-canvas-project.tar"' } })
    }),
    route('POST', '/import-project', async request => {
      if (request.headers.get('content-type') !== archiveType) throw failure(415, '请选择设计模式导出的 TAR 项目包')
      return json(generation.view(await importProject(store, dataRoot, request)), 201)
    }),
  ]
}
