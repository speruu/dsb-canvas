// 1.2.0 图片流程 UI 回归：智能扩图（默认 15%）与洗图（手绘保护区）各自提交→确认→对比并保存；
// 配方保存、参考图选择器筛选与确认。隔离临时项目 + 假渠道 + 合成 PNG + 无头 Chrome，只访问本地服务。
// 运行：node stage-1/photo-flow.test.mjs（截图默认写临时目录，可用 PHOTO_EVIDENCE_DIR 指定）
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { emptyGraph, newNode } from './model.mjs'
import { dataRoot, fakeGateway, fixtureChannel, sampleImage } from './fixtures.mjs'

const API = '/api/design-studio'
const root = await dataRoot()
const shots = process.env.PHOTO_EVIDENCE_DIR || join(root, 'shots')
const { adapter, observations } = fakeGateway({ config: { ...fixtureChannel, imageFormat: 'task-content', models: { ...fixtureChannel.models, image: [{ id: 'fixture-image', endpoint: 'images/generations', cnyPerUnit: 1 / 4 }] } } })
const server = await startDevServer({ port: 0, dataRoot: root, adapter })
let browser
const failures = []
const check = (label, ok, detail = '') => {
  if (ok) console.log('  ✓ ' + label + (detail ? ' · ' + detail : ''))
  else { failures.push(label + (detail ? ' · ' + detail : '')); console.error('  ✗ ' + label + (detail ? ' · ' + detail : '')) }
}
const flat = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const pngSize = bytes => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) })

try {
  await mkdir(shots, { recursive: true })
  const image = await sampleImage()
  const original = pngSize(image)
  const upload = await fetch(server.url + API + '/upload?name=photo.png', {
    method: 'POST', headers: { origin: server.url, 'content-type': 'application/octet-stream' }, body: image,
  })
  assert.equal(upload.status, 201, '上传合成图失败')
  const versionId = (await upload.json()).versionId

  const imported = newNode('import', { x: 120, y: 120 })
  imported.params.assetVersionId = versionId
  imported.title = '导入图'
  const seeded = await fetch(server.url + API + '/save', {
    method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ draftSeq: 0, graph: { ...emptyGraph(), nodes: [imported] } }),
  })
  if (seeded.status !== 200) throw new Error('种子保存失败 ' + seeded.status + ' ' + flat((await seeded.text()).slice(0, 200)))

  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 900 } })
  page.setDefaultTimeout(12000)
  const errors = []
  let uploads = 0
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/upload')) uploads++
  })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  await page.locator('.react-flow__node').first().waitFor()

  const selectImport = async () => {
    const node = page.locator('.react-flow__node').first()
    const header = node.locator('header')
    if (await header.count()) await header.first().click()
    else await node.click()
    await page.waitForTimeout(150)
  }
  const nodeByTitle = title => page.locator('.react-flow__node').filter({ hasText: title })

  const awaitSubmitOutcome = async (dialog, beforeUploads, beforeCalls) => {
    const outcome = await Promise.race([
      page.getByRole('button', { name: /确认提交|确认生成/ }).first().waitFor({ timeout: 12000 }).then(() => 'confirm'),
      dialog.locator('.pt-error').first().waitFor({ timeout: 12000 }).then(() => 'error'),
    ]).catch(() => 'timeout')
    if (outcome === 'error') throw new Error('面板报错：' + flat(await dialog.locator('.pt-error').first().innerText()))
    if (outcome === 'timeout') throw new Error('提交后既无确认弹窗也无面板错误；面板文本：' + flat(await dialog.innerText()).slice(0, 200))
    assert.equal(uploads, beforeUploads, '确认前不应上传图片或蒙版')
    assert.equal(observations.image, beforeCalls, '确认前不应调用图片渠道')
    const approval = page.getByRole('dialog', { name: '确认渠道生成' })
    assert.match(await approval.innerText(), /整次点击估算上界/)
    await approval.getByRole('button', { name: '确认提交' }).click()
    await page.locator('.compare-photo').first().waitFor({ timeout: 20000 }).catch(async () => {
      const shown = await page.locator('.pt-error').first().innerText().catch(() => '')
      throw new Error('确认后未出现「对比并保存」结果' + (shown ? '；报错：' + flat(shown) : '；渠道调用 ' + observations.image + ' 次'))
    })
  }

  // 按节点标题点它自己的对比按钮；保存后从临时项目磁盘取最终 PNG 尺寸
  const saveCompare = async (title, screenshot) => {
    const target = nodeByTitle(title).last()
    await target.locator('.compare-photo').waitFor({ timeout: 20000 })
    const before = await page.locator('.react-flow__node').count()
    await target.locator('.compare-photo').click()
    const compare = page.getByRole('dialog', { name: '对比并保存' })
    await compare.waitFor()
    let heading = ''
    try { heading = await compare.locator('strong').first().innerText() } catch { heading = await compare.innerText() }
    await page.screenshot({ path: join(shots, screenshot) })
    await compare.getByRole('button', { name: /保存为新副本/ }).click()
    await compare.waitFor({ state: 'detached' })
    await page.waitForFunction(count => document.querySelector('#design-studio-app').shadowRoot.querySelectorAll('.react-flow__node').length > count, before)
    const doc = JSON.parse(await readFile(join(root, 'document.json'), 'utf8'))
    const bytes = await readFile(join(root, 'blobs', doc.assetVersions.at(-1).sha256))
    return { before, heading: flat(heading), composite: pngSize(bytes) }
  }

  await selectImport()
  await page.getByRole('button', { name: '智能扩图', exact: true }).waitFor()
  check('导入图为 64×64 合成图', original.width === 64 && original.height === 64, JSON.stringify(original))

  /* ---------- 智能扩图 ---------- */
  console.log('— 智能扩图')
  await page.getByRole('button', { name: '智能扩图', exact: true }).click()
  const expand = page.getByRole('dialog', { name: '扩图' })
  await expand.waitFor()
  const margins = await expand.locator('input[type="number"]').evaluateAll(list => list.map(input => Number(input.value)))
  check('四边扩幅默认 15%', margins.length === 4 && margins.every(value => value === 15), JSON.stringify(margins))
  await page.screenshot({ path: join(shots, 'photo-expand.png') })
  const callsBeforeExpand = observations.image
  const uploadsBeforeExpand = uploads
  await expand.getByRole('button', { name: /提交审批/ }).click()
  const approval = page.getByRole('dialog', { name: '确认渠道生成' })
  await approval.getByRole('button', { name: '取消' }).click()
  await approval.waitFor({ state: 'detached' })
  assert.equal(uploads, uploadsBeforeExpand)
  assert.equal(observations.image, callsBeforeExpand)
  assert.equal(await page.locator('.react-flow__node').count(), 1)
  await page.getByRole('button', { name: '智能扩图', exact: true }).click()
  await expand.getByRole('button', { name: /提交审批/ }).click()
  await awaitSubmitOutcome(expand, uploadsBeforeExpand, callsBeforeExpand)
  check('扩图渠道调用恰好 1 次', observations.image - callsBeforeExpand === 1, 'delta=' + (observations.image - callsBeforeExpand))
  const expandSaved = await saveCompare('智能扩图', 'photo-expand-compare.png')
  check('扩图对比框标题为智能扩图', expandSaved.heading.includes('智能扩图'), expandSaved.heading)
  check('扩图保存新增一个节点', (await page.locator('.react-flow__node').count()) === expandSaved.before + 1)
  const step = Math.round(Math.min(original.width, original.height) * 0.15)
  check('扩图尺寸＝原图各加 2×round(短边×0.15)',
    expandSaved.composite.width === original.width + step * 2 && expandSaved.composite.height === original.height + step * 2,
    `${original.width}x${original.height} +2x${step} → ${expandSaved.composite.width}x${expandSaved.composite.height}`)

  /* ---------- 智能洗图：手绘保护区 → 提交 → 对比保存；配方 ---------- */
  console.log('— 智能洗图')
  await selectImport()
  await page.getByRole('button', { name: '智能洗图', exact: true }).click()
  const wash = page.getByRole('dialog', { name: '洗图' })
  await wash.waitFor()
  const protect = wash.getByRole('button', { name: '保护', exact: true }).first()
  check('默认工具为「保护」', (await protect.getAttribute('aria-pressed')) === 'true')
  const mask = wash.locator('canvas.pt-mask').first()
  await mask.waitFor()
  const box = await mask.boundingBox()
  if (!box) throw new Error('手绘蒙版画布不可见')
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2
  await page.mouse.move(cx - box.width / 4, cy)
  await page.mouse.down()
  await page.mouse.move(cx + box.width / 4, cy, { steps: 8 })
  await page.mouse.up()
  const painted = await page.evaluate(() => {
    const canvas = document.querySelector('#design-studio-app').shadowRoot.querySelector('dialog.pt canvas.pt-mask')
    if (!canvas) return 0
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    let count = 0
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count += 1
    return count
  })
  check('手绘保护区已落笔', painted > 0, '涂红像素=' + painted)
  await page.screenshot({ path: join(shots, 'photo-wash-paint.png') })

  const details = wash.locator('details').filter({ hasText: '模型与配方' }).first()
  await details.waitFor()
  await details.locator('summary').click()
  const recipeField = wash.getByPlaceholder('配方名称（可选）')
  await recipeField.waitFor()
  await recipeField.fill('验收配方')
  const saveRecipe = wash.getByRole('button', { name: '保存', exact: true }).first()
  await saveRecipe.click()
  await page.waitForTimeout(250)
  check('配方保存后出现在列表', (await wash.getByText('验收配方').count()) > 0)
  await page.screenshot({ path: join(shots, 'photo-wash.png') })

  const callsBeforeWash = observations.image
  const uploadsBeforeWash = uploads
  await wash.getByRole('button', { name: /提交审批/ }).click()
  await awaitSubmitOutcome(wash, uploadsBeforeWash, callsBeforeWash)
  await nodeByTitle('智能洗图').last().waitFor({ timeout: 20000 })
  const washSaved = await saveCompare('智能洗图', 'photo-wash-compare.png')
  check('洗图渠道调用恰好 1 次', observations.image - callsBeforeWash === 1, 'delta=' + (observations.image - callsBeforeWash))
  check('洗图对比框标题为智能洗图', washSaved.heading.includes('智能洗图'), washSaved.heading)
  check('洗图保存新增一个节点', (await page.locator('.react-flow__node').count()) === washSaved.before + 1)
  check('洗图结果尺寸与原图一致（64×64）',
    washSaved.composite.width === original.width && washSaved.composite.height === original.height,
    `${washSaved.composite.width}x${washSaved.composite.height}`)

  /* ---------- 参考图选择器 ---------- */
  console.log('— 参考图选择器')
  await page.getByRole('button', { name: '添加参考图', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '选择参考图' })
  await picker.waitFor()
  const tiles = picker.locator('.rp-grid .rp-tile')
  const total = await tiles.count()
  check('素材栅格有可选图片', total > 0, 'tiles=' + total)
  const search = picker.locator('input[type="search"]')
  await search.fill('photo')
  await page.waitForTimeout(250)
  const filtered = await tiles.count()
  check('搜索按素材名筛选', filtered > 0 && filtered <= total, total + '→' + filtered)
  await tiles.first().click()
  const confirmAdd = picker.getByRole('button', { name: /确认添加/ })
  check('选中一张后「确认添加」可用', await confirmAdd.isEnabled())
  await page.screenshot({ path: join(shots, 'photo-ref-picker.png') })
  await confirmAdd.click()
  await picker.waitFor({ state: 'detached' })
  await page.waitForTimeout(300)
  check('确认后参考图入列', (await page.locator('.q-refs img').count()) >= 1, 'refs=' + (await page.locator('.q-refs img').count()))

  check('无页面异常', errors.length === 0, errors.slice(0, 2).join(' / '))
} catch (error) {
  failures.push('执行中断：' + (error?.message ?? error))
  console.error('执行中断：' + (error?.message ?? error))
} finally {
  await browser?.close()
  await server.close()
}

if (failures.length) {
  console.error('\n未通过 %d 项：', failures.length)
  for (const item of failures) console.error('  - ' + item)
  console.error('截图目录：' + shots)
  process.exit(1)
}
console.log('\nPASS 图片流程：扩图 15%→对比保存(84×84)；洗图手绘→对比保存(64×64)；配方与参考选择器')
