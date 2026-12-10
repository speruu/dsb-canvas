import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'

const [desktop] = await Promise.all([
  build({
    entryPoints: ['plugin/desktop.mjs'], outfile: 'dist/desktop.mjs', bundle: true, format: 'esm',
    minify: true, target: 'chrome130', jsx: 'automatic', loader: { '.css': 'text' },
    define: { 'process.env.NODE_ENV': '"production"' }, metafile: true,
  }),
  build({
    entryPoints: ['plugin/host.mjs'], outfile: 'dist/host.mjs', bundle: true, platform: 'node', format: 'esm',
    target: 'node22',
  }),
])

const modulesRoot = resolve('node_modules')
const packages = new Set()
for (const input of Object.keys(desktop.metafile.inputs)) {
  const parts = relative(modulesRoot, resolve(input)).split(sep)
  if (parts[0] === '..') continue
  packages.add(join(modulesRoot, ...parts.slice(0, parts[0].startsWith('@') ? 2 : 1)))
}
const notices = []
for (const directory of [...packages].sort()) {
  const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  const licenses = (await readdir(directory)).filter(name => /^(licen[cs]e|copying|notice)(\..+)?$/i.test(name)).sort()
  if (!licenses.length) throw new Error(`缺少第三方许可文件：${manifest.name}`)
  for (const file of licenses) {
    const content = await readFile(join(directory, file), 'utf8')
    notices.push(`===== ${manifest.name}@${manifest.version}: ${file} =====\n${content}`)
  }
}
await writeFile('dist/THIRD-PARTY-LICENSES.txt', notices.join('\n\n') + '\n')
console.log(`Built desktop and host modules with license notices for ${packages.size} bundled dependencies.`)
