import { homedir } from 'node:os'
import { dataDirectory, registerStudio } from './host-runtime.mjs'
export { name, inject } from './host-runtime.mjs'

export function apply(ctx) {
  return registerStudio(ctx, dataDirectory(process.env.DSH_HOME, homedir()))
}
