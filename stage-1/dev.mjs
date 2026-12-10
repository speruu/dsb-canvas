import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { build } from 'esbuild'
import { createStore, failure, uploadLimit } from './store.mjs'
import { createGeneration } from './generation.mjs'
import { loadChannel } from './channel.mjs'
import { createProvider } from './provider.mjs'

const stageRoot = new URL('./', import.meta.url)
const routeRoot = '/api/design-studio'
const bodyLimit = 2 * 1024 * 1024
const loopback = [127, 0, 0, 1].join('.')
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>设计模式 · 本地工作台</title>
<style>html,body{height:100%;margin:0}#design-studio-app{display:block;height:100%}</style>
</head><body><div id="design-studio-app"></div><script type="module" src="/board.mjs"></script></body></html>`

async function boundedRead(request, limit) {
  if (Number(request.headers['content-length']) > limit) {
    request.resume()
    throw failure(413, '请求体超过大小限制')
  }
  let size = 0
  let oversized = false
  const chunks = []
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) oversized = true
    if (!oversized) chunks.push(chunk)
  }
  if (oversized) throw failure(413, '请求体超过大小限制')
  return Buffer.concat(chunks)
}
async function readJson(request) {
  if (request.headers['content-type'] !== 'application/json') throw failure(415, '需要 JSON 请求')
  let body
  try { body = JSON.parse((await boundedRead(request, bodyLimit)).toString('utf8')) } catch (error) {
    throw error.status ? error : failure(400, 'JSON 无效')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure(400, '请求必须是 JSON 对象')
  return body
}
const json = (response, status, value) => {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

export async function startDevServer({
  port = 4179, dataRoot = fileURLToPath(new URL('.data/', stageRoot)), adapter,
  configFile = new URL('../config.local.json', stageRoot),
} = {}) {
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL('entry.jsx', stageRoot))],
    bundle: true, write: false, minify: true, format: 'esm', target: 'chrome130',
    jsx: 'automatic', loader: { '.css': 'text' }, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const board = bundled.outputFiles[0].contents
  const store = createStore(dataRoot)
  const generation = createGeneration(store, adapter ?? createProvider({ channel: await loadChannel(configFile) }))
  await store.read()
  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store')
    response.setHeader('x-content-type-options', 'nosniff')
    response.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'; object-src 'none'")
    try {
      const actualPort = server.address().port
      const allowedHosts = new Set([`${loopback}:${actualPort}`, `localhost:${actualPort}`])
      if (!allowedHosts.has(request.headers.host)) throw failure(403, '只允许本机开发入口')
      const origin = `http://${request.headers.host}`
      if ((request.headers.origin !== undefined && request.headers.origin !== origin) ||
          (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) ||
          (request.method === 'POST' && request.headers.origin !== origin)) throw failure(403, '跨来源请求被拒绝')
      const url = new URL(request.url, origin)
      if (request.method === 'GET') {
        if (url.pathname === '/') {
          response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          return response.end(html)
        }
        if (url.pathname === '/board.mjs') {
          response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
          return response.end(board)
        }
        if (url.pathname === routeRoot) return json(response, 200, generation.view(await store.read()))
        if (url.pathname === routeRoot + '/media') {
          const { filePath, version } = await store.getMedia(url.searchParams.get('id'))
          const headers = { 'content-type': version.mediaType, 'content-length': version.byteLength, 'accept-ranges': 'bytes' }
          const range = request.headers.range
          if (range) {
            const match = /^bytes=(\d+)-(\d*)$/.exec(range)
            const start = Number(match?.[1])
            const end = Math.min(Number(match?.[2] || version.byteLength - 1), version.byteLength - 1)
            if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
              response.writeHead(416, { 'content-range': `bytes */${version.byteLength}` })
              return response.end()
            }
            response.writeHead(206, { ...headers, 'content-length': end - start + 1,
              'content-range': `bytes ${start}-${end}/${version.byteLength}` })
            return await pipeline(createReadStream(filePath, { start, end }), response)
          }
          response.writeHead(200, headers)
          return await pipeline(createReadStream(filePath), response)
        }
      }
      if (request.method === 'POST') {
        if (url.pathname === routeRoot + '/save') return json(response, 200, generation.view(await store.save(await readJson(request))))
        if (url.pathname === routeRoot + '/run') {
          const { revisionId } = await readJson(request)
          const payload = await store.run(revisionId)
          return json(response, 200, { ...payload, document: generation.view(payload.document) })
        }
        if (url.pathname === routeRoot + '/confirm') {
          const { revisionId, operationId, targetNodeId, configurationId } = await readJson(request)
          generation.checkConfiguration(configurationId)
          return json(response, 200, await generation.confirm(revisionId, operationId, targetNodeId))
        }
        if (url.pathname === routeRoot + '/action') {
          const { runId, stepId, action } = await readJson(request)
          return json(response, 200, await generation.act(runId, stepId, action))
        }
        if (url.pathname === routeRoot + '/upload') {
          if (request.headers['content-type'] !== 'application/octet-stream') throw failure(415, '需要二进制文件')
          const bytes = await boundedRead(request, uploadLimit)
          const payload = await store.importFile(url.searchParams.get('name') ?? '', bytes)
          return json(response, 201, { ...payload, document: generation.view(payload.document) })
        }
      }
      if (request.method === 'GET' && url.pathname === '/favicon.ico') { response.writeHead(204); return response.end() }
      return json(response, 404, { error: '找不到该入口' })
    } catch (error) {
      if (response.headersSent) return response.destroy()
      if (!error.status) console.error('[design-studio] 本地请求处理失败')
      return json(response, error.status ?? 500, { error: error.status ? error.message : '本地项目读写失败' })
    }
  })
  await new Promise((accept, reject) => {
    server.once('error', reject)
    server.listen(port, loopback, accept)
  })
  const url = `http://localhost:${server.address().port}`
  return {
    url,
    close: () => new Promise((accept, reject) => server.close(error => error ? reject(error) : accept())),
  }
}

if (import.meta.main) {
  const instance = await startDevServer()
  console.log(`本地工作台：${instance.url}（不写 DS Bot profile）`)
}
