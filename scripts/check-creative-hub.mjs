#!/usr/bin/env node
// 画布 1.1.0「创作起点 / 查找节点」离线端到端验收。
// 用法：node scripts/check-creative-hub.mjs
// 只用临时项目目录与真实界面交互：不起真实客户端、不联网、不触发真实生成或付费。
//
// 依赖的界面契约（1.1.0 现状）：
//   · /?home=1 → standalone 首页，覆盖层 .dsb-hub（is-standalone）
//   · 侧栏入口按钮 aria-label「创作起点」「查找节点」
//   · .dsb-hub：简报 textarea、风格 chips、分类筛选、模板卡 [data-kit]、
//     提交按钮 .dsb-hub__foot .is-primary（文案「开始创作」）
//   · .dsb-finder：输入框 aria-label「关键词」、结果 .dsb-finder-row、
//     tab「节点 / 上游来源」、页脚计数
//   · 画布节点：.react-flow__node[data-id]，选中态 .selected
// 付费/执行端点：/api/design-studio 下 /run、/confirm、/action —— 全流程必须 0 次。

import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { startDevServer } from '../stage-1/dev.mjs'
import { dataRoot } from '../stage-1/fixtures.mjs'

const ROOT = '/api/design-studio'
const PAID = new Set(['/run', '/confirm', '/action'])
const VIEWPORTS = [{ width: 1160, height: 800, label: '桌面' }, { width: 390, height: 780, label: '390px' }]

const temp = await dataRoot()
const server = await startDevServer({ port: 0, dataRoot: temp, local: [], configFile: join(temp, 'config.local.json') })
const origin = server.url
let browser
const paidHits = []
const offOrigin = []
const pageErrors = []

const canvasState = page => page.evaluate(() => {
  const root = document.querySelector('#design-studio-app')?.shadowRoot ?? document
  const nodes = [...root.querySelectorAll('.react-flow__node')]
  return {
    count: nodes.length,
    ids: nodes.map(node => node.dataset.id),
    selected: nodes.filter(node => node.classList.contains('selected')).map(node => node.dataset.id),
  }
})

const overlayBox = (page, selector) => page.evaluate(sel => {
  const scope = document.querySelector('#design-studio-app')?.shadowRoot ?? document
  const element = scope.querySelector(sel)
  if (!element) return null
  const rect = element.getBoundingClientRect()
  return {
    visible: rect.width > 0 && rect.height > 0,
    left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
    viewportWidth: document.documentElement.clientWidth,
    viewportHeight: document.documentElement.clientHeight,
    scrollWidth: document.documentElement.scrollWidth,
  }
}, selector)

const entry = (page, name) => page.getByRole('button', { name, exact: true }).first()
const hubSubmit = page => page.locator('.dsb-hub__foot .is-primary').first()

async function openHub(page) {
  await page.locator('.dsb-hub').waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
  if (!(await page.locator('.dsb-hub').count())) await entry(page, '创作起点').click()
  await page.locator('.dsb-hub').waitFor({ state: 'visible', timeout: 6000 })
}

async function openFinder(page) {
  if (!(await page.locator('.dsb-finder').count())) await entry(page, '查找节点').click()
  await page.locator('.dsb-finder').waitFor({ state: 'visible', timeout: 6000 })
}

// 先探契约，缺项一次性列全，避免用超时掩盖整组缺失。
async function contractGaps(page) {
  await page.goto(`${origin}/?home=1`)
  await page.locator('.dsb-hub, #design-studio-app').first().waitFor({ timeout: 8000 })
  const gaps = []
  const has = (selector, min = 1) => page.locator(selector).count().then(n => n >= min)
  if (!(await has('.dsb-hub'))) gaps.push('.dsb-hub 未随 /?home=1 自动打开')
  if (!(await has('.dsb-hub__field textarea'))) gaps.push('.dsb-hub 缺少简报输入框')
  if (!(await has('.dsb-hub__chip'))) gaps.push('.dsb-hub 缺少风格 chips')
  if (!(await has('.dsb-hub [data-kit]'))) gaps.push('.dsb-hub 缺少模板卡 [data-kit]')
  if (!(await has('.dsb-hub__foot .is-primary'))) gaps.push('.dsb-hub 缺少「开始创作」提交按钮')
  if (!(await has('.dsb-hub__filters button'))) gaps.push('.dsb-hub 缺少分类筛选')
  if (!(await has('.dsb-hub__close'))) gaps.push('.dsb-hub 缺少关闭按钮')
  if (!(await page.getByRole('button', { name: '创作起点', exact: true }).count())) gaps.push('侧栏入口「创作起点」缺失')
  if (!(await page.getByRole('button', { name: '查找节点', exact: true }).count())) gaps.push('侧栏入口「查找节点」缺失')

  // 关闭按钮可能被高层级元素压住（下面会单独断言遮挡）；先用 Escape 兜底，避免超时掩盖问题。
  await page.locator('.dsb-hub__close').first().click({ timeout: 2000 }).catch(() => page.keyboard.press('Escape'))
  await page.locator('.dsb-hub').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
  if (!(await page.getByRole('button', { name: '查找节点', exact: true }).count())) return gaps
  await openFinder(page)
  if (!(await has('.dsb-finder'))) gaps.push('.dsb-finder 无法打开')
  if (!(await has('.dsb-finder input[aria-label="关键词"]'))) gaps.push('.dsb-finder 缺少关键词输入框')
  if (!(await has('.dsb-finder-tabs button[role="tab"]', 2))) gaps.push('.dsb-finder 缺少「节点 / 上游来源」两个 tab')
  if (!(await has('.dsb-finder-foot'))) gaps.push('.dsb-finder 缺少页脚计数')
  // 覆盖层必须能真正点到：命中测试不能被顶部导航之类的高层级元素抢走。
  const occluded = await page.evaluate(() => {
    const root = document.querySelector('#design-studio-app')?.shadowRoot ?? document
    const close = root.querySelector('.dsb-hub__close')
    if (!close) return null
    const rect = close.getBoundingClientRect()
    const hit = root.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    if (!hit || close.contains(hit)) return null
    const hub = root.querySelector('.dsb-hub')
    return {
      hit: String(hit.className || hit.tagName).slice(0, 40),
      hubZ: getComputedStyle(hub).zIndex,
      hitZ: getComputedStyle(hit.closest('.topbar') ?? hit).zIndex,
    }
  })
  if (occluded) gaps.push(`首页覆盖层关闭按钮被 ${occluded.hit} 遮挡（.dsb-hub z=${occluded.hubZ} < 遮挡层 z=${occluded.hitZ}）`)
  // 探针不留下打开的覆盖层，否则会挡住后续真实点击。
  if (await page.locator('.dsb-finder').count()) {
    await page.locator('.dsb-finder-close').first().click().catch(() => {})
    await page.locator('.dsb-finder').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
  }
  return gaps
}

async function createFromHub(page, { brief, style, kit } = {}) {
  await openHub(page)
  if (brief) await page.locator('.dsb-hub__field textarea').first().fill(brief)
  if (style) await page.locator('.dsb-hub__chip', { hasText: style }).first().click()
  if (kit) {
    await page.locator('.dsb-hub__filters button', { hasText: kit.filter }).first().click()
    await page.locator('.dsb-hub__grid [data-kit]').first().click()
  }
  const before = await canvasState(page)
  const submit = hubSubmit(page)
  await submit.waitFor({ state: 'visible', timeout: 4000 })
  assert.equal(await submit.isEnabled(), true, '简报已填写但「开始创作」仍不可用')
  await submit.click()
  // 提交后要么覆盖层关闭，要么界面给出明确报错；不要用超时掩盖产品错误。
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (!(await page.locator('.dsb-hub').count())) break
    const alert = await page.evaluate(() => [...document.querySelectorAll('[role="alert"]')]
      .map(element => element.textContent.trim()).filter(Boolean).join(' | '))
    if (alert) assert.fail('「开始创作」提交后覆盖层未关闭，界面报错：' + alert)
    await page.waitForTimeout(150)
  }
  assert.equal(await page.locator('.dsb-hub').count(), 0, '「开始创作」提交后 .dsb-hub 未关闭且无任何报错')
  await page.waitForFunction(count => {
    const root = document.querySelector('#design-studio-app')?.shadowRoot ?? document
    return root.querySelectorAll('.react-flow__node').length > count
  }, before.count, { timeout: 8000 })
  const after = await canvasState(page)
  for (const id of before.ids) assert.ok(after.ids.includes(id), `创建后旧节点 ${id} 丢失（发生覆盖）`)
  return { before, after }
}

async function finderFlow(page) {
  const before = await canvasState(page)
  assert.ok(before.count > 0, '查找前画布应有节点')
  await openFinder(page)
  const search = page.locator('.dsb-finder input[aria-label="关键词"]').first()
  await search.fill('成品')
  const rows = page.locator('.dsb-finder-row')
  await rows.first().waitFor({ state: 'visible', timeout: 4000 })
  const label = (await rows.first().innerText()).replace(/\s+/g, ' ').trim()
  assert.ok(label.length > 0, '查找结果为空白行')
  await rows.first().click()
  await page.locator('.dsb-finder').waitFor({ state: 'detached', timeout: 6000 })
  const located = await canvasState(page)
  assert.equal(located.selected.length, 1, '定位后应恰好选中 1 个节点，实际 ' + located.selected.length)

  // 选中输出节点后回溯上游来源
  await openFinder(page)
  await page.locator('.dsb-finder-tabs button[role="tab"]', { hasText: '上游来源' }).first().click()
  const upstreamRows = page.locator('.dsb-finder-row')
  const footer = await page.locator('.dsb-finder-foot').first().innerText()
  const upstreamCount = await upstreamRows.count()
  assert.ok(upstreamCount > 0, '选中成品后「上游来源」为空（页脚：' + footer.replace(/\s+/g, ' ') + '）')
  assert.match(footer, /个上游节点/, '页脚未给出上游计数')
  await page.locator('.dsb-finder-close').first().click()
  await page.locator('.dsb-finder').waitFor({ state: 'detached', timeout: 6000 })
  return { upstreamCount }
}

async function layoutFlow(page, label) {
  for (const selector of ['.dsb-hub', '.dsb-finder']) {
    if (!(await page.locator(selector).count())) continue
    const box = await overlayBox(page, selector)
    assert.ok(box?.visible, `${label}：${selector} 不可见`)
    const slack = 1
    assert.ok(box.left >= -slack && box.right <= box.viewportWidth + slack,
      `${label}：${selector} 横向超出视口（${box.left.toFixed(1)}–${box.right.toFixed(1)} / ${box.viewportWidth}）`)
    assert.ok(box.top >= -slack && box.bottom <= box.viewportHeight + slack,
      `${label}：${selector} 纵向超出视口（${box.bottom.toFixed(1)} / ${box.viewportHeight}）`)
    assert.equal(box.scrollWidth, box.viewportWidth,
      `${label}：${selector} 造成整页横向滚动（${box.scrollWidth} > ${box.viewportWidth}）`)
  }
}

try {
  browser = await chromium.launch({ channel: process.env.TEST_BROWSER || 'chrome', headless: true })
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin !== new URL(origin).origin) { offOrigin.push(url.href); return }
    if (request.method() === 'POST' && url.pathname.startsWith(ROOT + '/') && PAID.has(url.pathname.slice(ROOT.length)))
      paidHits.push(url.pathname)
  })

  const gaps = await contractGaps(page)
  if (gaps.length) {
    console.error('待联调：1.1.0 前端契约未就绪，%d 项缺失：', gaps.length)
    for (const gap of gaps) console.error('  - ' + gap)
    console.error('脚本已就位，前端补齐后原样重跑；未跳过任何断言。')
    process.exitCode = 2
  } else {
    // 1) 三路创建：仅简报 / 简报+风格 / 选商品模板
    const brief = await createFromHub(page, { brief: '夏季通勤托特包，米白色，白底棚拍，突出容量' })
    const styled = await createFromHub(page, { brief: '同一款包做成海报主图', style: '极简留白' })
    const product = await createFromHub(page, { kit: { filter: '电商' } })
    assert.ok(product.after.count > styled.after.count && styled.after.count > brief.after.count,
      '三路创建后节点数未递增')
    // 2) 查找定位 + 上游溯源
    const { upstreamCount } = await finderFlow(page)
    // 3) 再次添加不覆盖：再建一次，旧节点全部保留
    const again = await createFromHub(page, { brief: '再来一版，不要覆盖已有内容' })
    // 4) 撤销：数量回退，旧节点仍在
    const beforeUndo = await canvasState(page)
    const undo = page.locator('button[aria-label="撤销操作"], button[aria-label="撤销"]').first()
    await undo.waitFor({ state: 'visible', timeout: 6000 })
    assert.equal(await undo.isEnabled(), true, '刚创建完「撤销」不可用')
    await undo.click()
    await page.waitForFunction(count => {
      const root = document.querySelector('#design-studio-app')?.shadowRoot ?? document
      return root.querySelectorAll('.react-flow__node').length < count
    }, beforeUndo.count, { timeout: 6000 })
    const undone = await canvasState(page)
    assert.equal(undone.count, again.before.count, '撤销后节点数未回到添加前（' + undone.count + ' ≠ ' + again.before.count + '）')
    // 5) 重开：刷新后数量稳定、ID 不重复
    await page.reload()
    await page.waitForFunction(() => {
      const root = document.querySelector('#design-studio-app')?.shadowRoot ?? document
      return root.querySelectorAll('.react-flow__node').length > 0
    }, undefined, { timeout: 8000 })
    const reopened = await canvasState(page)
    assert.equal(reopened.ids.length, new Set(reopened.ids).size, '重开后出现重复节点 ID')
    assert.ok(reopened.count >= again.before.count, '重开后节点少于最后一次添加前（' + reopened.count + ' < ' + again.before.count + '）')
    // 6) 桌面与 390px 覆盖层不遮挡、不横向溢出
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await page.goto(`${origin}/?home=1`)
      await page.locator('.dsb-hub').waitFor({ state: 'visible', timeout: 8000 })
      await layoutFlow(page, viewport.label)
      await page.locator('.dsb-hub__close').first().click()
      await openFinder(page)
      await layoutFlow(page, viewport.label)
      await page.locator('.dsb-finder-close').first().click()
    }

    assert.deepEqual(paidHits, [], '出现付费/执行端点调用：' + paidHits.join(','))
    assert.deepEqual(offOrigin, [], '出现跨来源请求：' + offOrigin.join(','))
    assert.deepEqual(pageErrors, [], '页面报错：' + pageErrors.join(' / '))
    console.log('PASS creative hub: /?home=1 自动首页、简报/风格/商品三路创建、零付费提交、查找定位、上游溯源 %d 个、重复添加不覆盖、撤销与重开、桌面与 390px 无遮挡', upstreamCount)
  }
} finally {
  await browser?.close()
  await server.close()
  await rm(temp, { recursive: true, force: true })
}
