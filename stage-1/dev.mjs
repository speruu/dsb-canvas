import { createServer } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createStudioRoutes } from './http.mjs'

const stageRoot = new URL('./', import.meta.url)
const loopback = [127, 0, 0, 1].join('.')
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>设计模式 · 本地工作台</title>
<style>html,body{height:100%;margin:0}#design-studio-app{display:block;height:100%}</style>
</head><body><div id="design-studio-app"></div><script type="module" src="/board.mjs"></script></body></html>`

// Shared by the dev server and the offline web preview (see stage-1/web-preview.mjs).
export const securityHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'",
}

export function loopbackHost(request, port) {
  return [`${loopback}:${port}`, `localhost:${port}`].includes(request.headers.host)
}

export function foreignRequest(request) {
  const origin = `http://${request.headers.host}`
  if ((request.headers.origin !== undefined && request.headers.origin !== origin) ||
      (request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) ||
      (request.method === 'POST' && request.headers.origin !== origin))
    return Response.json({ error: '跨来源请求被拒绝' }, { status: 403 })
  return null
}

export async function startDevServer({
  port = 4179, dataRoot = fileURLToPath(new URL('.data/', stageRoot)), adapter, local,
  configFile = new URL('../config.local.json', stageRoot),
} = {}) {
  const { build } = await import('esbuild')
  const bundled = await build({
    entryPoints: [fileURLToPath(new URL('entry.jsx', stageRoot))],
    bundle: true, write: false, minify: true, format: 'esm', target: 'chrome130',
    jsx: 'automatic', loader: { '.css': 'text' }, define: { 'process.env.NODE_ENV': '"production"' },
  })
  const board = bundled.outputFiles[0].contents
  const routes = new Map((await createStudioRoutes({ dataRoot, configFile, adapter, local })).map(route => [route.path, route]))

  async function serve(request) {
    const actualPort = server.address().port
    if (!loopbackHost(request, actualPort))
      return Response.json({ error: '只允许本机开发入口' }, { status: 403 })
    const rejected = foreignRequest(request)
    if (rejected) return rejected
    const origin = `http://${request.headers.host}`
    const url = new URL(request.url, origin)
    if (request.method === 'GET') {
      if (url.pathname === '/') return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
      if (url.pathname === '/board.mjs') return new Response(board, { headers: { 'content-type': 'text/javascript; charset=utf-8' } })
      if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 })
    }
    const route = routes.get(url.pathname)
    if (!route?.methods.includes(request.method)) return Response.json({ error: '找不到该入口' }, { status: 404 })
    return route.fetch(new Request(url, {
      method: request.method, headers: request.headers,
      ...(request.method === 'POST' ? { body: Readable.toWeb(request), duplex: 'half' } : {}),
    }))
  }

  const server = createServer(async (request, response) => {
    for (const [name, value] of Object.entries(securityHeaders)) response.setHeader(name, value)
    try {
      const result = await serve(request)
      response.writeHead(result.status, Object.fromEntries(result.headers))
      if (result.body) await pipeline(Readable.fromWeb(result.body), response)
      else response.end()
    } catch {
      if (response.headersSent) return response.destroy()
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: '本地项目读写失败' }))
    }
  })
  await new Promise((accept, reject) => {
    server.once('error', reject)
    server.listen(port, loopback, accept)
  })
  return {
    url: `http://localhost:${server.address().port}`,
    close: () => new Promise((accept, reject) => server.close(error => error ? reject(error) : accept())),
  }
}

if (import.meta.main) {
  const instance = await startDevServer()
  console.log(`本地工作台：${instance.url}（不写 DS Bot profile）`)
}
