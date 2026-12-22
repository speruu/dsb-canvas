// 构建画布「本地离线预览」包：dist/web-preview/
// 只读仓库源码，只写自己的输出目录；绝不清空 dist 的其他内容。
// 产物无需 npm install：前端已预构建，服务端已单文件打包。

import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const distRoot = path.join(repoRoot, 'dist')
const outDir = path.join(distRoot, 'web-preview')
const staging = path.join(distRoot, `.web-preview.tmp-${process.pid}`)
const previous = path.join(distRoot, `.web-preview.prev-${process.pid}`)

const index = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="dsb-preview" content="offline">
<title>设计模式 · 本地离线预览</title>
<style>html,body{height:100%;margin:0}#design-studio-app{display:block;height:100%}</style>
</head><body><div id="design-studio-app" data-home="{{HOME}}"></div>
<script type="module" src="/app.js"></script></body></html>`

const start = `#!/usr/bin/env node
// 本地离线预览入口：只监听回环随机空闲端口。不联网、不生成、不读宿主配置。
import { startPreviewServer } from './server.mjs'

const instance = await startPreviewServer({ root: import.meta.dirname })
console.log('画布本地预览：' + instance.url + '/?home=1')
console.log('根路径会自动跳转到创作起点 /?home=1')
console.log('本地数据目录：' + instance.dataRoot + '（在 dist 之外，重建 dist 不受影响）')
console.log('关闭：Ctrl+C')

let stopping = false
async function stop() {
  if (stopping) return
  stopping = true
  await instance.close().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
`

function packagesOf(metafile) {
  const found = new Map()
  for (const input of Object.keys(metafile.inputs)) {
    // 取最后一个 node_modules 段，正确处理嵌套依赖。
    const pattern = /node_modules\/((?:@[^/]+\/)?[^/]+)\//g
    let last
    for (const match of input.matchAll(pattern)) last = match
    if (!last) continue
    const dir = input.slice(0, last.index + last[0].length - 1)
    // 保留 scope：@xyflow/react 不能写成 react。
    found.set(dir, last[1])
  }
  return found
}

async function licenseText(dir) {
  let entries
  try { entries = await readdir(dir) } catch { return null }
  const name = entries.find(entry => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(entry))
  if (!name) return null
  return (await readFile(path.join(dir, name), 'utf8')).trim()
}

async function collectLicenses(metafiles) {
  const packages = new Map()
  for (const metafile of metafiles)
    for (const [dir, name] of packagesOf(metafile)) packages.set(dir, name)
  const sections = []
  const missing = []
  for (const [dir, name] of [...packages].sort((a, b) => a[1].localeCompare(b[1]))) {
    const pkgDir = path.resolve(repoRoot, dir)
    const text = await licenseText(pkgDir)
    if (text) sections.push(`## ${name}\n来源：${path.relative(repoRoot, pkgDir).replace(/\\/g, '/')}\n\n${text}\n`)
    else missing.push(name)
  }
  return { text: sections.join('\n'), missing, count: packages.size }
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

try {
  const manifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'))
  const shared = {
    bundle: true, write: false, metafile: true, legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' }, absWorkingDir: repoRoot,
  }

  // 前端：与 dev / 桌面宿主同一份 entry.jsx 与 CSS，预构建成单文件。
  const client = await build({
    ...shared, entryPoints: ['stage-1/entry.jsx'], outfile: 'dist/app.js',
    format: 'esm', minify: true, target: 'chrome130', jsx: 'automatic', loader: { '.css': 'text' },
  })

  // 服务端：打包成单文件，运行时只依赖 Node 24 内置模块。
  const server = await build({
    ...shared, entryPoints: ['stage-1/web-preview.mjs'], outfile: 'dist/server.mjs',
    platform: 'node', format: 'esm', target: 'node24', minify: true, external: ['esbuild'],
  })

  const licenses = await collectLicenses([client.metafile, server.metafile])
  const projectLicense = await readFile(path.join(repoRoot, 'LICENSE'), 'utf8').catch(() => null)

  await mkdir(staging, { recursive: true })
  const notices = `画布本地离线预览包含以下第三方组件，各自保留原许可：\n\n${licenses.text}` +
    (licenses.missing.length ? `\n未找到许可文件（需人工补齐）：${licenses.missing.join('、')}\n` : '')
  const files = new Map([
    ['app.js', client.outputFiles[0].contents],
    ['server.mjs', server.outputFiles[0].contents],
    ['start.mjs', Buffer.from(start)],
    ['index.html', Buffer.from(index)],
    ['LICENSE.txt', Buffer.from(projectLicense ?? '(project license unavailable)\n')],
    ['THIRD-PARTY-LICENSES.txt', Buffer.from(notices)],
  ])

  const record = { name: manifest.name, version: manifest.version, entry: 'start.mjs', files: {} }
  for (const [name, bytes] of files) {
    record.files[name] = { bytes: bytes.length, sha256: sha256(bytes) }
    await writeFile(path.join(staging, name), bytes)
  }
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify(record, null, 2) + '\n')

  // 用户数据绝不由构建脚本移动或删除：旧版 data/ 存在时安全停止。
  const legacyData = path.join(outDir, 'data')
  if (existsSync(legacyData))
    throw new Error('检测到 ' + legacyData + '：这是用户项目数据，构建不会移动或删除它。请先自行备份到其他位置再重试。')

  // 只替换自己的输出目录：先把旧目录挪开，成功后删除，失败则原样还原。
  await rm(previous, { recursive: true, force: true })
  const existed = await rename(outDir, previous).then(() => true, () => false)
  try {
    await rename(staging, outDir)
  } catch (error) {
    if (existed) await rename(previous, outDir).catch(() => {})
    throw error
  }
  if (existed) await rm(previous, { recursive: true, force: true })

  console.log(`构建完成：dist/web-preview（${Object.keys(record.files).length} 个文件，${licenses.count} 个第三方组件）`)
  console.log(`入口：node dist/web-preview/start.mjs`)
  console.log(`版本：${manifest.version}`)
} catch (error) {
  await rm(staging, { recursive: true, force: true }).catch(() => {})
  throw error
}
