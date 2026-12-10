import { isAbsolute, join } from 'node:path'
import { createStudioRoutes } from '../stage-1/http.mjs'

export const name = 'dsb-canvas'
export const inject = ['connection']

export async function apply(ctx) {
  const home = process.env.DSH_HOME?.trim()
  if (!home || !isAbsolute(home)) throw new Error('设计模式需要宿主提供数据目录')
  const dataRoot = join(home, 'plugin-data', name)
  const routes = await createStudioRoutes({ dataRoot, configFile: join(dataRoot, 'config.local.json') })
  for (const route of routes) ctx.connection.fetch.register(route)
}
