import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'

const scratch = fileURLToPath(new URL('.test-data/', import.meta.url))
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(join(scratch, 'browser-'))
const server = await startDevServer({ port: 0, dataRoot: root })
const getDocument = async () => (await fetch(server.url + '/api/design-studio')).json()
let browser
let page
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  const state = await fetch(server.url + '/api/design-studio')
  assert.equal(state.status, 200)
  assert.equal((await fetch(server.url + '/api/design-studio/save', { method: 'POST',
    headers: { origin: 'https://untrusted.test', 'content-type': 'application/json' }, body: '{}' })).status, 403)
  await page.goto(server.url)
  await button('＋ 文本').click()
  const prompt = page.getByRole('textbox', { name: '文本' })
  await prompt.fill('产品侧面，柔光')
  await prompt.press('Tab')
  await button('＋ 生图（模拟）').click()
  const cards = page.locator('.react-flow__node-media')
  assert.equal(await cards.count(), 2)
  assert.equal(await page.locator('.port-missing').count(), 1)

  const move = async (node, dx, dy) => {
    const box = await node.locator('header').boundingBox()
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 9 })
    await page.mouse.up()
  }
  await move(cards.nth(1), 280, 60)
  const dragEdge = async (from, to) => {
    const begin = await from.boundingBox()
    const end = await to.boundingBox()
    await page.mouse.move(begin.x + begin.width / 2, begin.y + begin.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 })
    await page.mouse.up()
  }
  await dragEdge(cards.nth(0).locator('[data-handleid="text"]'), cards.nth(1).locator('[data-handleid="reference"]'))
  assert.equal(await page.locator('.react-flow__edge').count(), 0)
  await dragEdge(cards.nth(0).locator('[data-handleid="text"]'), cards.nth(1).locator('[data-handleid="prompt"]'))
  await page.locator('.react-flow__edge').waitFor()
  assert.equal(await page.locator('.port-missing').count(), 0)
  await button('撤销').click()
  await page.locator('.react-flow__edge').waitFor({ state: 'detached' })
  await button('重做').click()
  await page.locator('.react-flow__edge').waitFor({ state: 'visible' })

  await cards.nth(0).locator('header').click()
  await cards.nth(1).locator('header').click({ modifiers: ['Shift'] })
  await button('编组').click()
  await page.locator('.group-box').waitFor({ state: 'visible' })
  await button('解组').click()
  await page.locator('.group-box').waitFor({ state: 'detached' })
  await button('模拟运行').click()
  await page.getByRole('status').filter({ hasText: '模拟运行完成' }).waitFor()
  let saved = await getDocument()
  assert.equal(saved.runs.length, 1)
  assert.equal(saved.graph.draft.edges.length, 1)
  assert.equal(saved.assetVersions.filter(version => version.source.kind === 'mock').length, 1)
  await button('撤销').click()
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 2' }).waitFor()
  await page.reload()
  await page.getByText('运行记录 · 1', { exact: true }).waitFor()
  assert.equal(await cards.count(), 2)
  saved = await getDocument()
  assert.equal(saved.runs.length, 1)
  assert.equal(saved.graph.draftSeq, 2)

  const viewport = page.locator('.react-flow__viewport')
  const originalTransform = await viewport.evaluate(element => getComputedStyle(element).transform)
  await page.locator('.react-flow__controls-zoomin').click()
  await page.waitForFunction(original => getComputedStyle(document.querySelector('#design-studio-app').shadowRoot
    .querySelector('.react-flow__viewport')).transform !== original, originalTransform)
  const zoomed = await viewport.evaluate(element => getComputedStyle(element).transform)
  const pane = await page.locator('.react-flow__pane').boundingBox()
  await page.mouse.move(pane.x + 160, pane.y + pane.height - 90)
  await page.mouse.down()
  await page.mouse.move(pane.x + 215, pane.y + pane.height - 105, { steps: 6 })
  await page.mouse.up()
  assert.notEqual(await viewport.evaluate(element => getComputedStyle(element).transform), zoomed)
  await button('＋ 导入素材').click()
  await page.getByLabel('从文件导入').setInputFiles({
    name: 'fixture.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=', 'base64'),
  })
  await page.getByRole('status').filter({ hasText: '素材已写入本地' }).waitFor()
  await button('fixture.png · v1 · 图片').click()
  await page.waitForFunction(() => document.querySelector('#design-studio-app').shadowRoot
    .querySelector('img[alt="本地素材预览"]')?.naturalWidth > 0)
  await button('fixture.png · v1 · 图片').click()
  await button('删除选中').click()
  assert.equal(await cards.count(), 2)
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 2' }).waitFor()
  assert.equal((await getDocument()).assetVersions.filter(version => version.source.kind === 'import').length, 1)
  assert.deepEqual(errors, [])
  await page.screenshot({ path: fileURLToPath(new URL('../evidence/stage-1-browser.png', import.meta.url)) })
  console.log('PASS Chromium: create, edit, zoom/pan, drag, valid and invalid connections, undo/redo, group/ungroup, import/preview, delete, mock run, save/reload; run history retained')
} catch (error) {
  await page?.screenshot({ path: join(root, 'failure.png') }).catch(() => {})
  console.error(`Browser fixture evidence: ${root}`)
  throw error
} finally {
  await browser?.close()
  await server.close()
}
