import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { newNode } from './model.mjs'

const scratch = fileURLToPath(new URL('.test-data/', import.meta.url))
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(join(scratch, 'browser-'))
const server = await startDevServer({ port: 0, dataRoot: root, configFile: join(root, 'config.local.json') })
const getDocument = async (key = '') =>
  (await fetch(server.url + '/api/design-studio' + (key ? `?project=${encodeURIComponent(key)}` : ''))).json()
let browser
let page
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  let projectImports = 0
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/import-project')) projectImports += 1
  })
  const button = name => page.getByRole('button', { name, exact: true })
  const state = await fetch(server.url + '/api/design-studio')
  assert.equal(state.status, 200)
  assert.equal((await fetch(server.url + '/api/design-studio/save', { method: 'POST',
    headers: { origin: 'https://untrusted.test', 'content-type': 'application/json' }, body: '{}' })).status, 403)
  await page.goto(server.url)
  await page.getByText('还没配置渠道 · 仅模拟', { exact: true }).waitFor()
  const details = button('项目详情')
  const drawer = page.getByRole('complementary', { name: '项目详情' })
  const setInspector = async open => {
    if ((await details.getAttribute('aria-expanded') === 'true') !== open) await details.click()
    await drawer.waitFor({ state: open ? 'visible' : 'hidden' })
  }
  const creator = page.getByRole('region', { name: '创作输入条', exact: true })
  const create = creator.getByRole('button', { name: /创作 ·/ })
  assert.equal(await creator.locator('.creator-action').getAttribute('title'), '先写明画面描述')
  const selectionWarning = '请只选中一个图片或视频节点；清除选区后可新建。'
  await creator.getByLabel('创作提示词').fill('保留的创作草稿')
  assert.equal(await create.isEnabled(), true)
  await button('＋ 文本').click()
  const textNotice = creator.getByText('选中的是「文本」，改动请到右侧「节点参数」；点画布空白可继续新建。', { exact: false })
  await textNotice.waitFor()
  assert.equal(await textNotice.evaluate(node => node.matches('small:not(.warn)')), true)
  assert.equal(await create.isDisabled(), true)
  await setInspector(true)
  const prompt = page.getByRole('textbox', { name: '文本' })
  await prompt.fill('产品侧面，柔光')
  await prompt.press('Tab')
  await setInspector(false)
  await button('＋ 生图（模拟）').click()
  const cards = page.locator('.react-flow__node-media')
  assert.equal(await cards.count(), 2)
  assert.equal(await page.locator('.port-missing').count(), 1)
  for (const handle of await page.locator('.react-flow__node-media .react-flow__handle').all()) {
    const box = await handle.boundingBox()
    assert.ok(box && box.width >= 16 && box.height >= 16)
  }
  await setInspector(true)
  await page.getByText('高级属性 · 参数镜像', { exact: true }).waitFor()
  assert.equal(await page.getByLabel('属性分辨率').isVisible(), false)
  await setInspector(false)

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
  const dragEdge = async (from, to, useOuterHitArea = false) => {
    const begin = await from.boundingBox()
    const end = await to.boundingBox()
    const x = box => box.x + (useOuterHitArea ? 2 : box.width / 2)
    await page.mouse.move(x(begin), begin.y + begin.height / 2)
    await page.mouse.down()
    await page.mouse.move(x(end), end.y + end.height / 2, { steps: 12 })
    await page.mouse.up()
  }
  await dragEdge(cards.nth(0).locator('[data-handleid="text"]'), cards.nth(1).locator('[data-handleid="reference"]'))
  assert.equal(await page.locator('.react-flow__edge').count(), 0)
  await dragEdge(cards.nth(0).locator('[data-handleid="text"]'), cards.nth(1).locator('[data-handleid="prompt"]'), true)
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
  await setInspector(true)
  await button('运行记录').click()
  await page.getByText('运行记录 · 1', { exact: true }).waitFor()
  assert.equal(await cards.count(), 2)
  saved = await getDocument()
  assert.equal(saved.runs.length, 1)
  assert.equal(saved.graph.draftSeq, 2)
  await setInspector(false)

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
  const importButton = button('＋ 导入素材')
  const chooserFor = async trigger => {
    const opening = page.waitForEvent('filechooser')
    await trigger.click()
    return opening
  }
  const cancelled = await chooserFor(importButton)
  await cancelled.setFiles([])
  assert.equal(await cards.count(), 2)
  assert.equal((await getDocument()).assetVersions.filter(version => version.source.kind === 'import').length, 0)
  const photo = {
    name: 'fixture.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=', 'base64'),
  }
  const chosen = await chooserFor(importButton)
  await chosen.setFiles(photo)
  await page.getByRole('status').filter({ hasText: '素材已写入本地' }).waitFor()
  assert.equal(await cards.count(), 3)
  const newImport = cards.filter({ hasText: 'fixture.png' })
  await newImport.getByText('fixture.png', { exact: true }).waitFor()
  await newImport.getByRole('img', { name: '素材缩略图' }).waitFor()
  assert.equal(await page.locator('.react-flow__node.selected').count(), 0)
  const creationPrompt = creator.getByLabel('创作提示词')
  assert.equal(await creationPrompt.isEnabled(), true)
  await creationPrompt.fill('@')
  const nodePicker = creator.getByLabel('节点搜索', { exact: true })
  await nodePicker.getByRole('button', { name: /^导入素材 ·/ }).waitFor()
  await creationPrompt.press('Escape')
  await page.waitForFunction(() => {
    const shadow = document.querySelector('#design-studio-app').shadowRoot
    const thumbnail = shadow.querySelector('img[alt="素材缩略图"]')
    if (!thumbnail?.naturalWidth) return false
    const preview = thumbnail.getBoundingClientRect()
    const canvas = shadow.querySelector('.canvas').getBoundingClientRect()
    return preview.top >= canvas.top && preview.bottom <= canvas.bottom
  })
  await newImport.locator('header').click()
  await creator.getByText('选中的是「导入素材」，改动请到右侧「节点参数」；点画布空白可继续新建。', { exact: false }).waitFor()
  await creator.getByText('当前选区暂不能用 @ 引用。', { exact: false }).waitFor()
  assert.equal(await creationPrompt.isDisabled(), true)
  assert.equal(await creationPrompt.getAttribute('aria-describedby'), 'creator-selection-reason')
  await page.locator('.react-flow__pane').click({ position: { x: 12, y: 12 } })
  assert.equal(await creationPrompt.isEnabled(), true)
  await creationPrompt.fill('')
  await creationPrompt.fill('@')
  await nodePicker.getByRole('button', { name: /^导入素材 ·/ }).waitFor()
  await creationPrompt.press('Escape')
  await setInspector(true)
  await button('项目').click()
  const projectFile = page.getByLabel('导入项目', { exact: true })
  await projectFile.setInputFiles(photo)
  await page.getByRole('status').filter({ hasText: '这不是项目包（需要 .tar）' }).waitFor()
  const exported = await fetch(server.url + '/api/design-studio/export-project')
  assert.equal(exported.status, 200)
  await projectFile.setInputFiles({ name: 'project.TAR', mimeType: 'application/octet-stream',
    buffer: Buffer.from(await exported.arrayBuffer()) })
  await page.getByRole('status').filter({ hasText: '画布有未保存的修改，请在空白工作台导入' }).waitFor()
  await projectFile.setInputFiles({ ...photo, name: 'renamed.tar', mimeType: 'application/x-tar' })
  await page.getByRole('status').filter({ hasText: '这不是项目包（需要 .tar）' }).waitFor()
  assert.equal(projectImports, 0)
  await button('素材库').click()
  await button('fixture.png · v1 · 图片').click()
  await page.waitForFunction(() => document.querySelector('#design-studio-app').shadowRoot
    .querySelector('img[alt="本地素材预览"]')?.naturalWidth > 0)
  await button('fixture.png · v1 · 图片').click()
  await newImport.locator('header').click()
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
  const speechNotice = creator.getByText('选中的是「语音（模拟）」，改动请到右侧「节点参数」；点画布空白可继续新建。', { exact: false })
  await speechNotice.waitFor()
  assert.equal(await speechNotice.evaluate(node => node.matches('small:not(.warn)')), true)
  assert.equal(await create.isDisabled(), true)

  const current = await getDocument()
  const legacyNode = newNode('import', { x: 32, y: 44 })
  const legacyDraft = { ...current.graph.draft, nodes: [...current.graph.draft.nodes, legacyNode] }
  const legacySaved = await fetch(server.url + '/api/design-studio/save', {
    method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ draftSeq: current.graph.draftSeq, graph: legacyDraft }),
  })
  assert.equal(legacySaved.status, 200)
  await page.reload()
  const emptyNode = page.locator(`.react-flow__node[data-id="${legacyNode.id}"]`)
  const disabledOutput = emptyNode.locator('[data-handleid="media"]')
  assert.equal(await disabledOutput.getAttribute('title'), '先选择文件')
  assert.equal(await disabledOutput.getAttribute('aria-disabled'), 'true')
  assert.equal(await disabledOutput.evaluate(handle => handle.classList.contains('connectable')), false)
  const placeholderPicker = await chooserFor(emptyNode.getByRole('button', { name: '未选择文件 · 点击选择' }))
  await placeholderPicker.setFiles({ name: 'fixture.mp4', mimeType: 'video/mp4',
    buffer: await readFile(new URL('./fixtures/synthetic-clip.mp4', import.meta.url)) })
  await page.getByRole('status').filter({ hasText: '素材已写入本地' }).waitFor()
  const preview = emptyNode.locator('video')
  await emptyNode.getByText('fixture.mp4', { exact: true }).waitFor()
  await page.waitForFunction(id => {
    const video = document.querySelector('#design-studio-app').shadowRoot.querySelector(`[data-id="${id}"] video`)
    return video?.videoWidth === 160 && video.readyState >= 2 && video.paused
  }, legacyNode.id)
  assert.equal(await preview.count(), 1)
  assert.equal(await disabledOutput.evaluate(handle => handle.classList.contains('connectable')), true)
  const wav = Buffer.alloc(48)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(40, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(4, 40)
  await emptyNode.locator('header').click()
  await setInspector(true)
  const firstSettings = page.locator('.inspector-body > div').first().locator('section').first()
  await firstSettings.getByText('节点参数', { exact: true }).waitFor()
  await firstSettings.getByLabel('素材版本').waitFor()
  await firstSettings.getByLabel('从文件导入').setInputFiles({ name: 'fixture.wav', mimeType: 'audio/wav', buffer: wav })
  await emptyNode.getByRole('img', { name: '音频素材' }).waitFor()
  await emptyNode.getByText('fixture.wav', { exact: true }).waitFor()
  await button('保存').click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本 5' }).waitFor()
  const final = await getDocument()
  const assigned = final.graph.draft.nodes.find(node => node.id === legacyNode.id).params.assetVersionId
  assert.equal(final.assetVersions.find(version => version.id === assigned).mediaType, 'audio/wav')

  await button('＋ 文本').click()
  await button('新建项目').click()
  await page.getByRole('status').filter({ hasText: '已新建空白项目' }).waitFor()
  const created = await getDocument()
  assert.notEqual(created.project.id, final.project.id)
  assert.equal(created.schemaVersion, 1)
  assert.deepEqual(created.graph.draft, { nodes: [], edges: [] })
  assert.deepEqual(created.assetVersions, [])
  assert.equal(await cards.count(), 0)
  const previousProject = await getDocument(final.projectKey)
  assert.equal(previousProject.graph.draft.nodes.length, final.graph.draft.nodes.length + 1)
  assert.deepEqual(previousProject.assetVersions, final.assetVersions)
  assert.deepEqual(previousProject.runs, final.runs)
  const previousMedia = '/api/design-studio/media?id=' + assigned
  assert.equal((await fetch(server.url + previousMedia)).status, 404)
  assert.equal((await fetch(server.url + previousMedia + '&project=' + final.projectKey)).status, 200)
  await page.reload()
  await setInspector(true)
  const currentProject = page.getByLabel('当前项目', { exact: true })
  assert.equal(await currentProject.inputValue(), created.projectKey)
  await currentProject.selectOption(final.projectKey)
  await page.getByRole('status').filter({ hasText: '已打开：本地设计项目' }).waitFor()
  assert.equal((await getDocument()).project.id, final.project.id)
  const clearDialog = page.getByRole('dialog', { name: '确认清空画布', exact: true })
  await button('清空画布').click()
  await clearDialog.waitFor()
  assert.deepEqual((await getDocument()).graph.draft, previousProject.graph.draft)
  await clearDialog.getByRole('button', { name: '取消', exact: true }).click()
  await clearDialog.waitFor({ state: 'hidden' })
  assert.deepEqual((await getDocument()).graph.draft, previousProject.graph.draft)
  await button('清空画布').click()
  await clearDialog.getByRole('button', { name: '确认清空', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '画布已清空' }).waitFor()
  const cleared = await getDocument()
  assert.deepEqual(cleared.graph.draft, { nodes: [], edges: [] })
  assert.equal(cleared.graph.id, previousProject.graph.id)
  assert.deepEqual(cleared.assetVersions, previousProject.assetVersions)
  assert.deepEqual(cleared.runs, previousProject.runs)
  assert.deepEqual(cleared.revisions.slice(0, -1), previousProject.revisions)
  assert.deepEqual((await getDocument(created.projectKey)).graph, created.graph)
  await button('＋ 生图（模拟）').click()
  const missingPrompt = creator.getByRole('button', { name: '缺：提示词', exact: true })
  assert.equal(await create.isDisabled(), true)
  const beforeLocate = await viewport.evaluate(element => element.style.transform)
  await missingPrompt.click()
  await page.waitForFunction(before => {
    const shadow = document.querySelector('#design-studio-app').shadowRoot
    const canvas = shadow.querySelector('.canvas').getBoundingClientRect()
    const card = shadow.querySelector('.react-flow__node.selected')?.getBoundingClientRect()
    return shadow.querySelector('.react-flow__viewport').style.transform !== before && card &&
      Math.abs(card.left + card.width / 2 - (canvas.left + canvas.width / 2)) < 20 &&
      Math.abs(card.top + card.height / 2 - (canvas.top + canvas.height / 2)) < 20
  }, beforeLocate)
  await creator.getByLabel('创作提示词').fill('修复缺失提示词')
  await missingPrompt.waitFor({ state: 'hidden' })
  assert.equal(await create.isEnabled(), true)
  assert.deepEqual(errors, [])
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.DSB_TEST_EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-1-browser.png') })
  }
  console.log('PASS Chromium: imported node stays unselected and appears in @ picker; manual selection explains the block; empty canvas restores @; media, projects and canvas checks pass')
} catch (error) {
  await page?.screenshot({ path: join(root, 'failure.png') }).catch(() => {})
  console.error(`Browser fixture evidence: ${root}`)
  throw error
} finally {
  await browser?.close()
  await server.close()
}
