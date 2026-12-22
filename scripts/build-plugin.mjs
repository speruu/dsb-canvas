import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { build } from 'esbuild'

const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const shared = {
  bundle: true, minify: true, target: 'chrome130', jsx: 'automatic', loader: { '.css': 'text' },
  define: { 'process.env.NODE_ENV': '"production"' }, metafile: true,
}
const host = { bundle: true, platform: 'node', format: 'esm', target: 'node22' }
const [desktop, dsh] = await Promise.all([
  build({
    ...shared, entryPoints: ['plugin/desktop.mjs'], outfile: 'dist/desktop.mjs', format: 'esm',
  }),
  build({
    ...shared, entryPoints: ['plugin/dsh.jsx'], outfile: 'dist/dsh/client.js', format: 'cjs',
    external: ['react', 'react-dom'],
    // DSH concatenates client scripts. Only the registration runs before factory resolution.
    banner: { js: `;window.__ModuleLoader__.load({id:${JSON.stringify(pkg.name)},factory(require){const module={exports:{}};` },
    footer: { js: 'return module.exports;}});' },
  }),
  build({ ...host, entryPoints: ['plugin/host.mjs'], outfile: 'dist/host.mjs' }),
  build({ ...host, entryPoints: ['plugin/dsh-host.mjs'], outfile: 'dist/dsh/host.mjs' }),
])

const modulesRoot = resolve('node_modules')
async function writeLicenses(buildResult, destination) {
  const packages = new Set()
  for (const input of Object.keys(buildResult.metafile.inputs)) {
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
  await writeFile(destination, notices.join('\n\n') + '\n')
}
await writeLicenses(desktop, 'dist/THIRD-PARTY-LICENSES.txt')
await writeLicenses(dsh, 'dist/dsh/THIRD-PARTY-LICENSES.txt')

// Keep the two discovery mechanisms out of each other's install archives.
const { name, version, type, license } = pkg
const standalone = {
  name, version, type, license, private: true, main: './host.mjs',
  description: 'DSH 桌面端的无限画布面板：与 DS Bot 共享创作起点模板、统一风格与节点来源追溯。',
  exports: { '.': './host.mjs', './client': './client.js', './package.json': './package.json' },
  files: ['host.mjs', 'client.js', 'cordis.patch.yml', 'THIRD-PARTY-LICENSES.txt'],
  dsh: {
    bundle: pkg.dsh.bundle,
    client: {
      platform: 'web',
      inject: ['@deepseek-ai/dsh-client-ui-layout', '@deepseek-ai/dsh-client-ui-sidebar'],
    },
  },
}
// 插件包只带宿主运行所需文件：独立网页、内部阶段文档、隐私与本地数据一律不得进入任一包。
const forbidden = /(^|\/)(?:index\.html?|docs\/stage-[0-5]|stage-4-host-contract|acceptance-|review-|data-model|image-adapters|roadmap-legacy|\.env[^/]*|node_modules|evidence|runs)(?:\/|$)/i
for (const [label, list] of [['DS Bot', pkg.files], ['DSH', standalone.files]])
  for (const file of list) if (forbidden.test(file)) throw new Error(`${label} 插件包白名单包含禁止文件：${file}`)
await Promise.all([
  writeFile('dist/dsh/package.json', JSON.stringify(standalone, null, 2) + '\n'),
  copyFile('cordis.patch.yml', 'dist/dsh/cordis.patch.yml'),
  copyFile('LICENSE', 'dist/dsh/LICENSE'),
  copyFile('docs/dsh.md', 'dist/dsh/README.md'),
  mkdir('dist/dsh-artifacts', { recursive: true }),
])
console.log('Built DS Bot and DSH packages with separate UI entry points.')
