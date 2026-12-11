import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'

const scratch = fileURLToPath(new URL('.test-data/', import.meta.url))
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(join(scratch, 'browser-'))
const server = await startDevServer({ port: 0, dataRoot: root, configFile: join(root, 'config.local.json') })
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
  await page.getByText('还没配置渠道 · 仅模拟', { exact: true }).waitFor()
  const creator = page.getByRole('region', { name: '创作输入条', exact: true })
  const create = creator.getByRole('button', { name: /创作 ·/ })
  const selectionWarning = '请只选中一个图片或视频节点；清除选区后可新建。'
  await creator.getByLabel('创作提示词').fill('保留的创作草稿')
  assert.equal(await create.isEnabled(), true)
  await button('＋ 文本').click()
  const textNotice = creator.getByText('选中的是「文本」，请在右侧「节点参数」里编辑；清除选区后可新建。', { exact: true })
  await textNotice.waitFor()
  assert.equal(await textNotice.evaluate(node => node.matches('small:not(.warn)')), true)
  assert.equal(await create.isDisabled(), true)
  await button('项目详情').click()
  const prompt = page.getByRole('textbox', { name: '文本' })
  await prompt.fill('产品侧面，柔光')
  await prompt.press('Tab')
  await button('项目详情').click()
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
  await page.locator('.react-flow__edge-interaction').dispatchEvent('click')
  await creator.locator('small.warn').filter({ hasText: selectionWarning }).waitFor()
  assert.equal(await create.isDisabled(), true)
  await button('撤销').click()
  await page.locator('.react-flow__edge').waitFor({ state: 'detached' })
  await button('重做').click()
  await page.locator('.react-flow__edge').waitFor({ state: 'visible' })

  await cards.nth(0).locator('header').click()
  await cards.nth(1).locator('header').click({ modifiers: ['Shift'] })
  await creator.locator('small.warn').filter({ hasText: selectionWarning }).waitFor()
  await button('编组').click()
  await page.locator('.group-box').waitFor({ state: 'visible' })
  await button('解组').click()
  await page.locator('.group-box').waitFor({ state: 'detached' })
  await button('确认生成').click()
  await page.getByText(/最多提交 0 个付费节点/).waitFor()
  await button('确认提交').click()
  await page.getByRole('status').filter({ hasText: '还没配置渠道，只生成模拟结果' }).waitFor()
  let saved = await getDocument()
  assert.equal(saved.runs.length, 1)
  assert.equal(saved.runs[0].mode, 'mock')
  assert.equal(saved.runs[0].fallback, 'channel_missing')
  assert.equal(saved.graph.draft.edges.length, 1)
  assert.equal(saved.assetVersions.filter(version => version.source.kind === 'mock').length, 1)
  await button('撤销').click()
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 2' }).waitFor()
  await page.reload()
  await button('项目详情').click()
  await button('运行记录').click()
  await page.getByText('运行记录 · 1', { exact: true }).waitFor()
  assert.equal(await cards.count(), 2)
  saved = await getDocument()
  assert.equal(saved.runs.length, 1)
  assert.equal(saved.graph.draftSeq, 2)
  await button('项目详情').click()

  const viewport = page.locator('.react-flow__viewport')
  const originalTransform = await viewport.evaluate(element => getComputedStyle(element).transform)
  await page.locator('.react-flow__controls-zoomin').click()
  await page.waitForFunction(original => getComputedStyle(document.querySelector('#design-studio-app').shadowRoot
    .querySelector('.react-flow__viewport')).transform !== original, originalTransform)
  const zoomed = await viewport.evaluate(element => getComputedStyle(element).transform)
  const pane = await page.locator('.react-flow__pane').boundingBox()
  await page.mouse.move(pane.x + 28, pane.y + pane.height * 0.57)
  await page.mouse.down()
  await page.mouse.move(pane.x + 76, pane.y + pane.height * 0.57 - 15, { steps: 6 })
  await page.mouse.up()
  assert.notEqual(await viewport.evaluate(element => getComputedStyle(element).transform), zoomed)
  await button('＋ 导入素材').click()
  await button('项目详情').click()
  await button('项目').click()
  await page.getByLabel('从文件导入').setInputFiles({
    name: 'fixture.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=', 'base64'),
  })
  await page.getByRole('status').filter({ hasText: '素材已写入本地' }).waitFor()
  await button('素材库').click()
  await button('fixture.png · v1 · 图片').click()
  await page.waitForFunction(() => document.querySelector('#design-studio-app').shadowRoot
    .querySelector('img[alt="本地素材预览"]')?.naturalWidth > 0)
  await button('fixture.png · v1 · 图片').click()
  await button('删除选中').click()
  assert.equal(await cards.count(), 2)
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 2' }).waitFor()
  assert.equal((await getDocument()).assetVersions.filter(version => version.source.kind === 'import').length, 1)

  await button('折叠创作输入条').click()
  const zoom = await viewport.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)
  for (let index = 0; index < 5; index += 1) await button('＋ 语音（模拟）').click()
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 3' }).waitFor()
  const added = (await getDocument()).graph.draft.nodes.slice(-5)
  assert.ok(added.every(node => node.kind === 'speech'))
  for (let index = 1; index < added.length; index += 1) {
    const before = added[index - 1].position
    const after = added[index].position
    assert.ok(Math.abs((after.x - before.x) * zoom - 46) < 0.01)
    assert.ok(Math.abs((after.y - before.y) * zoom - 150) < 0.01)
  }
  await button('展开创作输入条').click()
  const speechNotice = creator.getByText('选中的是「语音（模拟）」，请在右侧「节点参数」里编辑；清除选区后可新建。', { exact: true })
  await speechNotice.waitFor()
  assert.equal(await speechNotice.evaluate(node => node.matches('small:not(.warn)')), true)
  assert.equal(await create.isDisabled(), true)
  assert.deepEqual(errors, [])
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.DSB_TEST_EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-1-browser.png') })
  }
  console.log('PASS Chromium: edit, drag, connect, undo/redo, group/ungroup, media preview, mock run, save/reload; five staggered nodes, neutral text/speech selection, warned edge and multi-selection')
} catch (error) {
  await page?.screenshot({ path: join(root, 'failure.png') }).catch(() => {})
  console.error(`Browser fixture evidence: ${root}`)
  throw error
} finally {
  await browser?.close()
  await server.close()
}
