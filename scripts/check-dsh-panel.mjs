import assert from 'node:assert/strict'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { startDevServer } from '../stage-1/dev.mjs'
import { dataRoot } from '../stage-1/fixtures.mjs'

// Use the generated client artifact, a host-owned React instance and late slot declarations.
// No installed app, stored credentials, or real subscription providers are involved.
const entry = await readFile('dist/dsh/client.js', 'utf8')
const pkg = JSON.parse(await readFile('dist/dsh/package.json', 'utf8'))
const upstream = process.env.DSH_MODULES_SRC
const shell = await build({
  alias: upstream ? { 'upstream-modules': upstream } : {},
  stdin: { contents: `
    import * as React from 'react'
    import {createRoot} from 'react-dom/client'
    const table = new Map([
      ['react', require('react')], ['react/jsx-runtime', require('react/jsx-runtime')],
      ['react-dom', require('react-dom')], ['react-dom/client', require('react-dom/client')],
    ])
    window.__ModuleLoader__ = {mode: 'queue', pendingQueue: [], load(reg) {
      if (window.registration) throw Error('duplicate bundle')
      window.registration = reg
      this.pendingQueue.push(reg)
    }}
    const root = createRoot(document.querySelector('main'))
    ${upstream ? `
      import { ClientModuleSystem } from 'upstream-modules/client/system.ts'
      import { parseDshClient, NO_ISOLATION } from 'upstream-modules/protocol.ts'
      let system
      async function loadPlugin() {
        const id = ${JSON.stringify(pkg.name)}
        const decl = parseDshClient(id, ${JSON.stringify(pkg.dsh.client)})
        system ??= new ClientModuleSystem({
          manifest: { modules: [{id, ...decl, external: [], isolation: NO_ISOLATION, rev: 'fixture'}], plugins: [] },
          bootstrapModule: { id: 'bootstrap', exports: {} },
          registrationTarget: window.__ModuleLoader__,
          staticModules: Array.from(table, ([id, value]) => ({id, factory: () => value})),
          loadBundle: async () => { throw Error('unexpected bundle request') },
        })
        return system.import(id)
      }
    ` : `
      const loadPlugin = () => registration.factory(id => {
        if (!table.has(id)) throw Error('undeclared module ' + id)
        return table.get(id)
      })
    `}
    window.enable = async () => {
      const plugin = await loadPlugin()
      const declarations = new Map(), entries = new Map()
      const slots = {
        inject(name, cb) {
          if (declarations.has(name)) throw Error('duplicate subscription')
          declarations.set(name, cb)
        },
        register(options, component) {
          if (entries.has(options.name)) throw Error('duplicate slot')
          entries.set(options.name, { options, component })
          return () => entries.delete(options.name)
        }
      }
      plugin.apply({slots})
      if (entries.size || declarations.size !== 2) throw Error('unexpected eager registration')
      const release = [...declarations.values()].map(fn => fn())
      const side = entries.get('sidebar.panellist'), panel = entries.get('main')
      if (side.options.id !== panel.options.key || panel.options.key !== registration.id) throw Error('wrong panel')
      root.render(React.createElement(React.StrictMode, null, React.createElement(panel.component)))
      window.disable = () => {
        window.oldSurface = document.querySelector('[data-dsb-canvas]').shadowRoot
        root.render(null)
        release.forEach(fn => fn())
        return entries.size
      }
      return [registration.id, side.options.label, ...plugin.inject]
    }
  `, resolveDir: process.cwd() },
  bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"development"' },
})
const temp = await dataRoot()
const server = await startDevServer({ port: 0, dataRoot: temp, local: [], configFile: join(temp, 'config.local.json') })
let browser
try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome', headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.href === server.url + '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
      '<style>body{display:flex;flex-direction:column;margin:0;height:100vh}main{display:flex;min-height:0;flex:1}</style>' +
      '<header>设计模式<button>关闭</button></header><main></main>' })
    if (url.origin === server.url && /^\/api\/design-studio(?:$|\/(?:local-status|settings|draft-read|draft-save|project))$/.test(url.pathname))
      return route.continue()
    errors.push('unexpected request ' + url.pathname)
    return route.abort()
  })
  await page.goto(server.url)
  await page.addScriptTag({ content: shell.outputFiles[0].text })
  await page.addScriptTag({ content: entry })
  const button = name => page.getByRole('button', { name, exact: true })
  const project = page.locator('.project-select')
  let next
  for (const width of [1160, 390, 820]) {
    await page.setViewportSize({ width, height: 760 })
    assert.deepEqual(await page.evaluate(() => window.enable()), ['dsb-canvas', '设计模式', 'slots'])
    await project.waitFor().catch(async error => {
      console.error(errors, await page.locator('[data-dsb-canvas]').allInnerTexts())
      throw error
    })
    assert.equal(await page.locator('.studio').count(), 1)
    assert.equal(await page.locator('[data-dsb-caption],[data-dsb-frame]').count(), 0)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    if (!next) {
      const old = await project.innerText()
      await project.click()
      await button('新建空白项目').click()
      await page.waitForFunction(old => document.querySelector('[data-dsb-canvas]').shadowRoot
        .querySelector('.project-select')?.innerText !== old, old)
      next = await project.innerText()
      await button('生成设置').click()
      await page.locator('.settings-panel').waitFor()
      assert.equal(await page.locator('.host-cli').count(), 0)
      await button('关闭设置').click()
    } else assert.equal(await project.innerText(), next)
    await button('工作流').click()
    await button('画布').click()
    assert.equal(await page.evaluate(() => window.disable()), 0)
    await page.waitForFunction(() => !oldSurface.childElementCount && !oldSurface.adoptedStyleSheets.length)
  }
  assert.deepEqual(errors, [])
  console.log('PASS DSH client fixture:', upstream ? 'upstream module loader' : 'local module table',
    'late slots, shared React, 3 mounts, project switching, settings, no DS Bot calls')
} finally {
  await browser?.close()
  await server.close()
  await rm(temp, { recursive: true, force: true })
}
