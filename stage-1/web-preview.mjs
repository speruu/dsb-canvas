// 无限画布 · 本地离线预览服务
// 只监听回环随机端口，复用 dev.mjs 的 Host/Origin/CSP 防护与 stage-1 项目接口。
// 不联网、不执行本地订阅、不读取宿主配置：渠道固定未配置，只能走本地模拟。

import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createStudioRoutes } from './http.mjs'
import { createProvider } from './provider.mjs'
import { foreignRequest, loopbackHost, securityHeaders } from './dev.mjs'

const defaultRoot = fileURLToPath(new URL('..', import.meta.url))
const loopback = [127, 0, 0, 1].join('.')
// 预览包只暴露这三类静态入口，其余路径交给画布接口；不做目录映射。
const assets = new Map([
  ['/app.js', 'text/javascript; charset=utf-8'],
])

// 运行数据放在 dist 之外：重建 dist 不会碰它，也不进源码目录。
export function previewDataDirectory(env = process.env) {
  if (env.DSB_WEB_PREVIEW_DATA?.trim()) return path.resolve(env.DSB_WEB_PREVIEW_DATA.trim())
  const base = env.LOCALAPPDATA?.trim() || env.XDG_DATA_HOME?.trim()
    || path.join(homedir(), '.local', 'share')
  return path.join(base, 'dsb-canvas-web-preview')
}

export async function startPreviewServer({
  root = defaultRoot,
  dataRoot = previewDataDirectory(),
  port = 0,
} = {}) {
  const template = await readFile(path.join(root, 'index.html'), 'utf8')
  const app = await readFile(path.join(root, 'app.js'))
  // adapter 固定未配置渠道：不读 config.local.json，生成只能落到本地模拟。
  const adapter = createProvider()
  const routes = new Map((await createStudioRoutes({
    dataRoot, configFile: path.join(dataRoot, 'config.local.json'), adapter, local: [],
  })).map(route => [route.path, route]))

  function page(search) {
    const home = search.get('home') === '1' ? '1' : ''
    return new Response(template.replace('{{HOME}}', home), {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }

  function serve(request) {
    const actualPort = server.address().port
    if (!loopbackHost(request, actualPort))
      return Response.json({ error: '只允许本机预览入口' }, { status: 403 })
    const rejected = foreignRequest(request)
    if (rejected) return rejected
    const origin = `http://${request.headers.host}`
    const url = new URL(request.url, origin)
    if (request.method === 'GET') {
      // 独立启动直接进创作起点；只有显式 home=1 才渲染该视图。
      if (url.pathname === '/') {
        if (url.searchParams.get('home') !== '1')
          return new Response(null, { status: 302, headers: { location: '/?home=1' } })
        return page(url.searchParams)
      }
      if (url.pathname === '/index.html') return page(url.searchParams)
      const type = assets.get(url.pathname)
      if (type) return new Response(app, { headers: { 'content-type': type } })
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
    dataRoot,
    close: () => new Promise((accept, reject) => server.close(error => error ? reject(error) : accept())),
  }
}
