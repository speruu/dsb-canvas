import path from 'node:path'
import { createStudioRoutes } from '../stage-1/http.mjs'

export const name = 'dsb-canvas'
export const inject = ['connection']

export function dataDirectory(home, userHome, paths = path) {
  // Only standalone DSH supplies userHome and allows the standard ~/.dsh default.
  let root = home?.trim()
  if (userHome) {
    if (!root) root = paths.join(userHome, '.dsh')
    else if (/^~(?:[\\/]|$)/.test(root)) root = paths.join(userHome, root.slice(2))
  }
  const invalid = () => { throw new Error('设计模式需要宿主提供绝对数据目录') }
  if (!root || !paths.isAbsolute(root)) invalid()
  // On Windows, isAbsolute also accepts a path relative to the current drive.
  if (paths.sep === '\\' && paths.parse(root).root.length === 1) invalid()
  return paths.join(root, userHome ? 'data' : 'plugin-data', name)
}

export async function registerStudio(ctx, dataRoot) {
  const registry = ctx.connection?.fetch
  if (typeof registry?.register !== 'function') throw new Error('当前宿主不支持画布所需的连接接口，请升级客户端')
  const routes = await createStudioRoutes({ dataRoot, configFile: path.join(dataRoot, 'config.local.json') })
  for (const route of routes) registry.register(route)
}
