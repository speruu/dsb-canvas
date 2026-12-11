import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { open, readFile, mkdir, mkdtemp, rename, stat, writeFile } from 'node:fs/promises'
import { availableParallelism, cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { sampleImage } from '../stage-1/fixtures.mjs'
import { runBenchmark, seedBenchmark } from './benchmark-stage6.mjs'

const asarPath = process.argv[2] ?? process.env.DSBOT_ASAR
if (!asarPath) throw new Error('需要 DS Bot 0.4.9 的 app.asar 路径')
const repoPkg = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
const options = process.argv.slice(3)
const packPath = resolve(options.find(arg => arg !== '--benchmark') ?? `dist/${repoPkg.name}-${repoPkg.version}.tgz`)
const tempParent = resolve('stage-1/.test-data')
await mkdir(tempParent, { recursive: true })
const temp = await mkdtemp(join(tempParent, 'dsb-host-'))
const archive = await open(asarPath, 'r')
const loopback = [127, 0, 0, 1].join('.')
let server
let browser
const log = text => console.log(text)

async function checkDownloadDestinations(downloadSaver, archivePath, temp) {
  const fileName = 'dsb-canvas-project.tar'
  const defaultFolder = join(temp, 'system-downloads')
  const saved = join(temp, 'chosen-project.tar')
  const fallback = join(defaultFolder, 'dsb-canvas-project (2).tar')
  await mkdir(defaultFolder)
  await writeFile(join(defaultFolder, fileName), 'existing')
  const bytes = await readFile(archivePath)
  const source = {}
  for (const [answer, destination] of [[saved, saved], [undefined, fallback]]) {
    let staged
    let asked
    const item = new EventEmitter()
    item.getFilename = () => fileName
    item.setSavePath = path => { staged = path }
    const transfer = downloadSaver({
      window: { webContents: source },
      staging: () => join(temp, 'host-download-staging'),
      getPath: key => { assert.equal(key, 'downloads'); return defaultFolder },
      ask: async (name, start) => { asked = { name, start }; return answer },
    })
    transfer({ preventDefault: () => assert.fail('host rejected the download') }, item, source)
    assert.deepEqual(asked, { name: fileName, start: defaultFolder })
    await writeFile(staged, bytes)
    item.emit('done', null, 'completed')
    for (let attempts = 0; attempts < 40; attempts += 1) {
      try { await stat(destination); break } catch (error) { if (error.code !== 'ENOENT') throw error }
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.deepEqual(await readFile(destination), bytes)
  }
  assert.equal(await readFile(join(defaultFolder, fileName), 'utf8'), 'existing')
}

try {
  const preamble = Buffer.alloc(16)
  await archive.read(preamble, 0, preamble.length, 0)
  const header = Buffer.alloc(preamble.readUInt32LE(12))
  assert.ok(header.length < 24 * 1024 * 1024)
  await archive.read(header, 0, header.length, 16)
  const tree = JSON.parse(header.toString())
  const base = 8 + preamble.readUInt32LE(4)
  async function readStock(filename) {
    const entry = filename.split('/').reduce((node, part) => node?.files?.[part], tree)
    assert.ok(entry && !entry.unpacked && entry.size < 3 * 1024 * 1024, filename)
    const bytes = Buffer.alloc(entry.size)
    const { bytesRead } = await archive.read(bytes, 0, bytes.length, base + Number(entry.offset))
    assert.equal(bytesRead, bytes.length)
    return bytes.toString()
  }

  const version = JSON.parse(await readStock('node_modules/ds-bot/package.json')).version
  assert.equal(version, '0.4.9')
  assert.match(await readStock('ui/src/app.js'), /className: 'dsb-conversation-seat', hidden: sidebarPanelOpen/)
  const { discoverUiPlugins, createUiPluginsResource } = await import(
    'data:text/javascript;base64,' + Buffer.from(await readStock('node_modules/dsbot-engine/ui-plugins.js')).toString('base64'))
  const expected = ['LICENSE', 'README.md', 'config.example.json', 'cordis.patch.yml', 'dist/THIRD-PARTY-LICENSES.txt',
    'dist/desktop.mjs', 'dist/host.mjs', 'docs/stage-2.md', 'docs/stage-4-host-contract.md', 'docs/stage-4.md',
    'docs/stage-5.md', 'docs/stage-6.md', 'package.json']
  const entries = execFileSync('tar', ['-tf', packPath], { encoding: 'utf8' }).trim().split(/\r?\n/)
  assert.deepEqual(entries.sort(), expected.map(name => 'package/' + name).sort())
  execFileSync('tar', ['-xf', packPath, '-C', temp])
  const pkgRoot = join(temp, 'package')
  const pkg = JSON.parse(await readFile(join(pkgRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.version, repoPkg.version)
  assert.equal(pkg.main, './dist/host.mjs')
  assert.equal(pkg.dependencies, undefined)
  const snapshot = await discoverUiPlugins({
    bundles: [{ name: pkg.name, enabled: true, availability: 'installed' }],
    resolveBundleDir: () => pkgRoot,
  })
  assert.equal(snapshot.plugins.length, 1)
  assert.equal(snapshot.plugins[0].id, 'bundle:dsb-canvas')
  assert.ok(snapshot.plugins[0].url)
  log(`PASS DS Bot ${version} stock scanner: bundle:dsb-canvas, packaged files ${entries.length}`)

  const connectionNamespace = Object.entries(tree.files.node_modules.files)
    .find(([, entry]) => entry.files?.['dsh-client-connection'])?.[0]
  assert.ok(connectionNamespace)
  const stockConnection = `node_modules/${connectionNamespace}/dsh-client-connection/src/`
  // Stock admission, signed cookies, exact route matching and HTTP bridge; no profile or production credentials.
  const hostStubs = {
    'cordis': 'export class Service { constructor(ctx) { this.ctx = ctx } }',
    'dsh-credentials': 'export const credentialKey = (...parts) => parts.join("/")',
    'peer.ts': 'export class Peer { constructor(ctx, { principal }) { this.ctx = ctx; this.principal = principal } async dispose() {} }',
    'rpc-schema.ts': 'export const clientRequestSchema = { safeParse() { throw new Error("RPC not used in this fixture") } }',
  }
  const transportFile = join(temp, 'stock-connection.mjs')
  const stockUiStubs = {
    'diagnostics.js': 'export function noteClientError(...args) { console.error(...args) }',
    'i18n.js': 'export const t = text => text',
    'retryable-lazy.js': 'export function reloadWindowSafely() {}',
    'themes.js': 'export const registerShape = () => () => {}; export const registerTheme = () => () => {}',
    'theme-css.js': 'export const sanitizeUserSheet = css => css; export const themeCssLoadsRemoteFiles = () => false; export const themeCssWithoutImports = css => css',
  }
  const [ui] = await Promise.all([
    build({
      entryPoints: ['scripts/stage4-fixture-ui.mjs'], bundle: true, write: false, minify: true, format: 'esm',
      define: { 'process.env.NODE_ENV': '"production"' },
      plugins: [{
        name: 'stock-desktop-from-asar',
        setup(builder) {
          builder.onResolve({ filter: /^stock-ui:/ }, ({ path }) => ({ path: path.slice(9), namespace: 'stock-ui' }))
          builder.onResolve({ filter: /^\./, namespace: 'stock-ui' }, ({ path }) => ({ path: path.split('/').at(-1), namespace: 'stock-ui' }))
          builder.onLoad({ filter: /.*/, namespace: 'stock-ui' }, async ({ path }) => ({
            contents: path.endsWith('.css') ? '' : stockUiStubs[path] ?? await readStock('ui/src/' + path),
            loader: 'js', resolveDir: resolve('.'),
          }))
        },
      }],
    }),
    build({
      stdin: { contents: `export { HostConnectionService } from 'stock-host:rpc-host.ts';
        export { BrowserAuth } from 'stock-host:browser-auth.ts'; export { bridge } from 'stock-host:http-bridge.ts';` },
      outfile: transportFile, platform: 'node', format: 'esm', bundle: true,
      plugins: [{
        name: 'stock-connection-from-asar',
        setup(builder) {
          builder.onResolve({ filter: /^stock-host:/ }, ({ path }) => ({ path: path.slice(11), namespace: 'stock-host' }))
          builder.onResolve({ filter: /^\./, namespace: 'stock-host' }, ({ path }) => ({ path: path.split('/').at(-1), namespace: 'stock-host' }))
          builder.onResolve({ filter: /\/(?:cordis|dsh-credentials)$/, namespace: 'stock-host' },
            ({ path }) => ({ path: path.split('/').at(-1), namespace: 'stock-host' }))
          builder.onLoad({ filter: /.*/, namespace: 'stock-host' }, async ({ path }) => ({
            contents: hostStubs[path] ?? await readStock(stockConnection + path), loader: 'ts', resolveDir: resolve('.'),
          }))
        },
      }],
    }),
  ])
  const { HostConnectionService, BrowserAuth, bridge } = await import(pathToFileURL(transportFile).href)
  const webContext = { get: () => undefined, effect: setup => setup() }
  const auth = await BrowserAuth.create(webContext, { modifyRecord: (_key, mutate) => mutate(undefined) }, 1)
  const connection = new HostConnectionService(webContext, [], auth)
  const dispatcher = connection.createSharedFetchHandler('/api')
  const { apply, inject } = await import(pathToFileURL(join(pkgRoot, pkg.main)).href)
  assert.deepEqual(inject, ['connection'])
  const fakeHome = join(temp, 'host-data')
  async function mountHost(home) {
    const routes = []
    const unload = []
    const previousHome = process.env.DSH_HOME
    try {
      process.env.DSH_HOME = home
      await apply({ connection: { fetch: { register(route) {
        routes.push(route.path)
        unload.push(connection.fetch.register(route))
      } } } })
    } finally {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    }
    return { routes, unload }
  }
  const { routes, unload } = await mountHost(fakeHome)
  const root = '/api/design-studio'
  assert.deepEqual(routes, ['', '/media', '/save', '/run', '/confirm', '/action', '/upload', '/export-project', '/import-project', '/project']
    .map(tail => root + tail))
  const uiResource = createUiPluginsResource({ getSnapshot: () => snapshot })
  const carrier = {
    requestBodyMode: facts => dispatcher.requestBodyMode(facts),
    fetch: (request, peer) => new URL(request.url).pathname.startsWith('/api/ui-plugins/')
      ? uiResource(request, peer) : dispatcher.fetch(request, peer),
  }
  const html = '<!doctype html><html data-windows-titlebar><meta charset="utf-8"><link rel="stylesheet" href="/host.css"><div id="root"></div><script type="module" src="/fixture.mjs"></script>'
  const stockIndex = await readStock('ui/dist/index.html')
  const cssPath = stockIndex.match(/href="\.\/(assets\/[^"/]+\.css)"/)?.[1]
  assert.ok(cssPath, 'missing desktop stylesheet in stock index')
  const sidebarCss = await readStock('ui/dist/' + cssPath)
  const failures = []
  server = createServer((req, res) => {
    void (async () => {
      const path = new URL(req.url, 'http://localhost').pathname
      if (path.startsWith('/api/')) {
        const admission = connection.admit(req)
        if ('rejection' in admission) return res.writeHead(admission.rejection).end()
        return bridge(req, res, carrier, admission.peer)
      }
      if (path === '/') {
        if (!connection.authorizeIndex(req, res)) return
        return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self'" }).end(html)
      }
      if (path === '/host.css') return res.writeHead(200, { 'content-type': 'text/css' }).end(sidebarCss)
      if (path === '/fixture.mjs') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(ui.outputFiles[0].text)
      return res.writeHead(204).end()
    })().catch(error => {
      failures.push(error.message)
      if (res.headersSent) res.destroy()
      else res.writeHead(500).end()
    })
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, loopback, done)
  })
  const origin = `http://localhost:${server.address().port}`
  assert.equal((await fetch(origin + root)).status, 401)
  assert.equal((await fetch(origin + root + '/unknown')).status, 401)
  assert.equal((await fetch(origin + root + '/export-project')).status, 401)
  assert.equal((await fetch(origin + root + '/import-project', { method: 'POST' })).status, 401)
  assert.equal((await fetch(origin + root + '/project', { method: 'POST' })).status, 401)
  assert.equal((await fetch(origin + root, { headers: { origin: 'https://foreign.example.test' } })).status, 403)
  assert.equal((await dispatcher.fetch(new Request(origin + root), { principal: { kind: 'fixture-guest' } })).status, 403)
  const dataDir = join(fakeHome, 'plugin-data', pkg.name)
  await assert.rejects(stat(dataDir), { code: 'ENOENT' })

  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  page.setDefaultTimeout(10_000)
  page.on('pageerror', error => failures.push(error.message))
  page.on('console', message => { if (message.type() === 'error') failures.push(message.text()) })
  await page.goto(auth.authenticatedUrl(origin))
  const cookies = await page.context().cookies(origin)
  assert.equal(cookies.length, 1)
  assert.deepEqual([cookies[0].httpOnly, cookies[0].sameSite], [true, 'Strict'])
  const authenticated = (path, options = {}) => page.request.fetch(origin + path, options)
  assert.equal((await authenticated(root + '/unknown')).status(), 404)
  const first = await authenticated(root)
  assert.equal(first.status(), 200)
  assert.equal((await first.json()).generation.state, 'channel_missing')
  log('PASS stock Connection: naked 401, cross-origin and non-owner 403, signed browser cookie 200, unknown authenticated path 404')

  const button = name => page.getByRole('button', { name, exact: true })
  await page.locator('#draft').fill('fixture draft')
  const before = await page.evaluate(() => {
    const history = document.getElementById('history')
    history.scrollTop = 352
    window.fixtureHistory = history
    window.fixtureDraft = document.getElementById('draft')
    return { scrollTop: history.scrollTop, ...window.conversationLife }
  })
  assert.equal(before.scrollTop, 352)
  await button('设计模式').press('Enter')
  await page.getByText('还没配置渠道 · 仅模拟', { exact: true }).waitFor()
  await page.getByRole('region', { name: '创作输入条' }).waitFor()
  const mounted = await page.evaluate(() => {
    const shadow = document.querySelector('[data-dsb-canvas]').shadowRoot
    const pane = shadow.querySelector('.react-flow__pane')
    return {
      hidden: getComputedStyle(document.getElementById('conversation-seat')).display,
      inside: getComputedStyle(pane).position, outside: getComputedStyle(document.getElementById('css-control')).position,
      leaked: !!document.querySelector('.react-flow'),
      height: pane.getBoundingClientRect().height,
    }
  })
  assert.deepEqual({ ...mounted, height: undefined }, { hidden: 'none', inside: 'absolute', outside: 'static', leaked: false, height: undefined })
  assert.ok(mounted.height > 250)
  log(`PASS stock sidebar/main and loader: mounted creator and canvas (${Math.round(mounted.height)}px); CSS inside absolute / outside static`)

  const layout = () => page.evaluate(() => {
    const host = document.querySelector('[data-dsb-canvas]')
    const shadow = host.shadowRoot
    const bottom = document.querySelector('.dsb-main').getBoundingClientRect().bottom
    const band = document.querySelector('.dsb-band')
    const bandRect = band.getBoundingClientRect()
    const top = shadow.querySelector('.project-trigger').getBoundingClientRect().top
    const close = host.previousElementSibling.getBoundingClientRect()
    return { band: bandRect.height, region: getComputedStyle(band).getPropertyValue('-webkit-app-region'),
      topGap: top - bandRect.bottom, closeOffset: close.top - top,
      creatorTopGap: shadow.querySelector('.creator').getBoundingClientRect().top - shadow.querySelector('.canvas').getBoundingClientRect().bottom,
      creatorBottomGap: bottom - shadow.querySelector('.creator').getBoundingClientRect().bottom }
  })
  const expectedLayout = { band: 52, region: 'drag', topGap: 0, closeOffset: 0, creatorTopGap: 0, creatorBottomGap: 0 }
  assert.deepEqual(await layout(), expectedLayout)
  const details = button('项目详情')
  const drawer = page.getByRole('complementary', { name: '项目详情' })
  const workbenchFocused = () => page.evaluate(() =>
    Boolean(document.querySelector('[data-dsb-canvas]')?.shadowRoot?.activeElement))
  const closeFocused = () => button('Close').evaluate(element => element.ownerDocument.activeElement === element)
  await page.waitForFunction(() =>
    document.querySelector('[data-dsb-canvas]')?.shadowRoot?.activeElement?.classList.contains('project-trigger'))
  await page.keyboard.press('Shift+Tab')
  assert.equal(await closeFocused(), true)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await workbenchFocused(), true)
  await page.keyboard.press('Tab')
  assert.equal(await closeFocused(), true)
  await page.keyboard.press('Tab')
  assert.equal(await workbenchFocused(), true)
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab')
    assert.ok(await workbenchFocused() || await closeFocused())
  }
  assert.equal(await details.getAttribute('aria-expanded'), 'true')
  await drawer.locator('.inspector-identity').getByText('本地设计项目', { exact: true }).waitFor()
  await drawer.getByText('节点参数', { exact: true }).waitFor()
  await drawer.getByText('还没配置渠道', { exact: true }).waitFor()
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.DSB_TEST_EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-4-layout.png'), animations: 'disabled' })
  }
  await button('素材库').click()
  await drawer.getByText('素材库 · 0', { exact: true }).waitFor()
  await button('运行记录').click()
  await drawer.getByText('运行记录 · 0', { exact: true }).waitFor()
  await details.click()
  await drawer.waitFor({ state: 'hidden' })
  await details.getByText('项目 · 素材', { exact: true }).waitFor()
  await button('Close').click()
  await button('设计模式').press('Enter')
  await details.getByText('项目 · 素材', { exact: true }).waitFor()
  assert.equal(await details.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await layout(), expectedLayout)
  await page.setViewportSize({ width: 740, height: 640 })
  assert.deepEqual(await layout(), expectedLayout)
  await details.click()
  await drawer.getByText('节点参数', { exact: true }).waitFor()
  await button('Close').click()
  await button('设计模式').press('Enter')
  await drawer.getByText('节点参数', { exact: true }).waitFor()
  assert.equal(await details.getAttribute('aria-expanded'), 'true')
  await details.click()
  await drawer.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1320, height: 860 })
  log('PASS stock layout at 1320 × 860 and 740 × 640: ' + JSON.stringify(expectedLayout) + '; drawer opens, switches and closes')
  log('PASS stock keyboard and drawer: keyboard entry, Tab loop with stock Close, visible collapsed cue, default open and both states persist on reopen')

  await button('+ 参考').click()
  const sample = await sampleImage()
  await page.getByLabel('上传参考图片').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: sample })
  await page.getByText('1 / 1', { exact: true }).waitFor()
  await page.getByRole('textbox', { name: '创作提示词' }).fill('fixture creation')
  await page.getByRole('button', { name: '创作 · 模拟', exact: true }).click()
  await button('确认提交').click()
  await details.click()
  await button('运行记录').click()
  await page.getByText(/模拟完成 · v1/).waitFor()
  await button('模拟运行').click()
  await page.getByText('运行记录 · 2', { exact: true }).waitFor()
  const clipBytes = await readFile(new URL('../stage-1/fixtures/synthetic-clip.mp4', import.meta.url))
  const clipUpload = await authenticated(root + '/upload?name=fixture.mp4', {
    method: 'POST', headers: { 'content-type': 'application/octet-stream' }, data: clipBytes,
  })
  assert.equal(clipUpload.status(), 201)
  const { versionId: clipId } = await clipUpload.json()
  const state = await (await authenticated(root)).json()
  assert.equal(state.graph.draft.nodes.length, 1)
  assert.deepEqual(state.runs.map(run => run.mode), ['mock', 'mock'])
  const imported = state.assetVersions.find(version => version.source.kind === 'import')
  const clipVersion = state.assetVersions.find(version => version.id === clipId)
  assert.ok(imported)
  assert.ok(clipVersion)
  const media = await authenticated(`${root}/media?id=${imported.id}`, { headers: { range: 'bytes=0-15' } })
  assert.equal(media.status(), 206)
  assert.deepEqual(await media.body(), sample.subarray(0, 16))
  assert.deepEqual(await readFile(join(dataDir, 'blobs', imported.sha256)), sample)
  assert.equal(JSON.parse(await readFile(join(dataDir, 'document.json'), 'utf8')).runs.length, 2)
  const invalidAction = await authenticated(root + '/action', {
    method: 'POST', data: { runId: state.runs[0].id, stepId: null, action: 'query' },
  })
  assert.equal(invalidAction.status(), 404)
  assert.match((await invalidAction.json()).error, /找不到这次真实运行/)
  log('PASS packaged host: upload, save, confirm and run in mock; document + blob on disk; media 206; mock remote action rejected')

  await button('Close').click()
  await page.locator('#draft').waitFor({ state: 'visible' })
  const after = await page.evaluate(() => ({
    sameHistory: document.getElementById('history') === window.fixtureHistory,
    sameDraft: document.getElementById('draft') === window.fixtureDraft,
    scrollTop: document.getElementById('history').scrollTop, draft: document.getElementById('draft').value,
    ...window.conversationLife, unmounted: !document.querySelector('[data-dsb-canvas]'),
  }))
  assert.deepEqual(after, { ...before, sameHistory: true, sameDraft: true, draft: 'fixture draft', unmounted: true })
  await button('设计模式').click()
  await button('运行记录').click()
  await page.getByText('运行记录 · 2', { exact: true }).waitFor()
  await button('项目').click()
  const downloading = page.waitForEvent('download')
  await button('导出项目').click()
  const download = await downloading
  assert.equal(download.suggestedFilename(), 'dsb-canvas-project.tar')
  const projectArchive = join(temp, 'transferred-project.tar')
  await download.saveAs(projectArchive)
  assert.deepEqual(execFileSync('tar', ['-tf', projectArchive], { encoding: 'utf8' }).trim().split(/\r?\n/),
    ['manifest.json', 'document.json', 'blobs/' + imported.sha256, 'blobs/' + clipVersion.sha256])
  const { downloadSaver } = await import('data:text/javascript;base64,' + Buffer.from(await readStock('src/downloads.mjs')).toString('base64'))
  await checkDownloadDestinations(downloadSaver, projectArchive, temp)
  log('PASS stock download saver with injected picker: selected destination and conflict-free system Downloads fallback')
  await button('Close').click()
  await page.locator('#draft').waitFor({ state: 'visible' })
  for (const dispose of unload) await dispose()
  assert.equal((await authenticated(root)).status(), 404)
  assert.deepEqual(failures, [])
  log('PASS synthetic chat: same DOM and mount count, draft preserved, scroll 352 → 352; reopen preserves graph; routes dispose')

  await rename(fakeHome, join(temp, 'original-path-offline'))
  await assert.rejects(stat(dataDir), { code: 'ENOENT' })
  const importedHome = join(temp, 'fresh-destination')
  const transferred = await mountHost(importedHome)
  await button('设计模式').click()
  await page.getByLabel('导入项目', { exact: true }).setInputFiles(projectArchive)
  await page.getByRole('status').filter({ hasText: '项目已导入' }).waitFor()
  const migrated = await (await authenticated(root)).json()
  assert.equal(migrated.project.id, state.project.id)
  assert.deepEqual(migrated.graph.draft, state.graph.draft)
  assert.deepEqual(migrated.runs.map(run => run.id), state.runs.map(run => run.id))
  await button('素材库').click()
  await drawer.getByRole('button', { name: /fixture.png/ }).click()
  await drawer.getByRole('img', { name: '本地素材预览' }).waitFor()
  await page.waitForFunction(() => document.querySelector('[data-dsb-canvas]').shadowRoot
    .querySelector('img[alt="本地素材预览"]')?.naturalWidth > 0)
  await drawer.getByRole('button', { name: /fixture.mp4/ }).click()
  await drawer.locator('video').evaluate(async video => {
    video.muted = true
    await video.play()
  })
  await page.waitForFunction(() => {
    const video = document.querySelector('[data-dsb-canvas]').shadowRoot.querySelector('video')
    return video?.currentTime > 0.2 && video?.videoWidth === 160
  })
  log('PASS packaged migration with stock transport and UI: browser download, old path absent, clean destination upload, same graph and runs, image decoded and video played')
  await button('项目').click()
  await button('新建项目').click()
  await page.getByRole('status').filter({ hasText: '已新建空白项目' }).waitFor()
  const empty = await (await authenticated(root)).json()
  assert.notEqual(empty.project.id, migrated.project.id)
  assert.deepEqual(empty.graph.draft, { nodes: [], edges: [] })
  assert.deepEqual(empty.assetVersions, [])
  await page.getByLabel('当前项目', { exact: true }).selectOption(migrated.projectKey)
  await page.getByRole('status').filter({ hasText: '已打开：' }).waitFor()
  const restored = await (await authenticated(root)).json()
  assert.equal(restored.project.id, migrated.project.id)
  assert.deepEqual(restored.graph.draft, migrated.graph.draft)
  assert.deepEqual(restored.assetVersions, migrated.assetVersions)
  log('PASS packaged projects with stock transport: new empty project and switch back to the migrated project')

  await page.setViewportSize({ width: 1340, height: 880 })
  await page.getByLabel('当前项目', { exact: true }).selectOption(empty.projectKey)
  await page.getByRole('status').filter({ hasText: '已打开：' }).waitFor()
  const fitAll = page.getByRole('button', { name: '显示全部节点', exact: true })
  const canvasStats = () => page.locator('.canvas').evaluate(canvas => {
    const frame = canvas.getBoundingClientRect()
    const inspector = canvas.parentElement.querySelector('.inspector:not([inert])')
    const right = Math.min(frame.right, inspector?.getBoundingClientRect().left ?? frame.right)
    const contains = box => box.left >= frame.left - 0.5 && box.top >= frame.top - 0.5 && box.right <= right + 0.5 && box.bottom <= frame.bottom + 0.5
    const hits = element => {
      const box = element.getBoundingClientRect()
      const hit = canvas.getRootNode().elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return element.contains(hit)
    }
    const nodes = [...canvas.querySelectorAll('.media-node')].map(card => {
      const box = card.getBoundingClientRect()
      return { x: Math.round(box.x - frame.x), y: Math.round(box.y - frame.y), w: Math.round(box.width), h: Math.round(box.height),
        visible: contains(box), hittable: [card.querySelector('header'), ...card.querySelectorAll('.react-flow__handle')].every(hits) }
    })
    return { width: Math.round(right - frame.left), height: Math.round(frame.height), nodes }
  })
  const placements = []
  for (const label of ['导入素材', '生图（模拟）', '生视频（模拟）', '语音（模拟）', '文本', '输出']) {
    if (label === '导入素材') {
      const chooser = page.waitForEvent('filechooser')
      await button('＋ 导入素材').click()
      await (await chooser).setFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: sample })
      await page.getByRole('status').filter({ hasText: '素材已写入本地' }).waitFor()
    } else await button(`＋ ${label}`).click()
    await page.locator('.media-node').nth(placements.length).waitFor()
    const { width, height, nodes } = await canvasStats()
    placements.push({ label, width, height, ...nodes.at(-1) })
    assert.equal(nodes.length, placements.length)
    assert.ok(nodes.every(node => node.visible && node.hittable), JSON.stringify({ width, height, nodes }))
  }
  log('PASS stock six-node placement at 1340 × 880: ' + JSON.stringify(placements))
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-4-six-node-placement.png'), animations: 'disabled' })
  }

  const pane = await page.locator('.canvas .react-flow__pane').boundingBox()
  await page.mouse.move(pane.x + 12, pane.y + 35)
  await page.mouse.down()
  await page.mouse.move(pane.x + 520, pane.y + 223, { steps: 12 })
  await page.mouse.up()
  assert.ok((await canvasStats()).nodes.some(node => !node.visible))
  await fitAll.click()
  assert.ok((await canvasStats()).nodes.every(node => node.visible && node.hittable))

  const nodePort = (title, id) => page.locator('.media-node').filter({ has: page.getByText(title, { exact: true }) }).locator(`[data-handleid="${id}"]`)
  const originPort = nodePort('文本', 'text')
  for (const [title, port] of [['生图（模拟）', 'prompt'], ['生视频（模拟）', 'prompt'], ['语音（模拟）', 'text']]) {
    const from = await originPort.boundingBox()
    const to = await nodePort(title, port).boundingBox()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
  }
  assert.equal(await page.locator('.react-flow__edge').count(), 3)
  log('PASS stock Fit View after panning off-screen and drag one text output to 3 branches')
  await button('Close').click()
  for (const dispose of transferred.unload) await dispose()
  assert.deepEqual(failures, [])

  if (options.includes('--benchmark')) {
    const benchmarkHome = join(temp, 'benchmark')
    const fixture = await seedBenchmark(join(benchmarkHome, 'plugin-data', pkg.name))
    const benchmarkHost = await mountHost(benchmarkHome)
    const benchmarkPage = await browser.newPage({ viewport: { width: 1320, height: 860 } })
    benchmarkPage.setDefaultTimeout(10_000)
    benchmarkPage.on('pageerror', error => failures.push(error.message))
    log(`BENCH environment ${process.platform} ${process.arch}, ${cpus()[0].model.trim()}, ${availableParallelism()} logical CPUs available`)
    await benchmarkPage.goto(auth.authenticatedUrl(origin))
    await runBenchmark(browser, benchmarkPage, fixture)
    await benchmarkPage.close()
    for (const dispose of benchmarkHost.unload) await dispose()
    assert.deepEqual(failures, [])
  }
} finally {
  await browser?.close()
  await archive.close()
  if (server?.listening) await new Promise(done => server.close(done))
}
