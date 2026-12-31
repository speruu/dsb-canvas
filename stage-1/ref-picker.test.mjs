import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { dataRoot, fixtureChannel } from './fixtures.mjs'
import { startDevServer } from './dev.mjs'

const root = await dataRoot()
const configFile = join(root, 'config.local.json')
const credentialEnv = 'DSB_CANVAS_TEST_' + randomUUID().replaceAll('-', '').toUpperCase()
await writeFile(configFile, JSON.stringify({ ...fixtureChannel, credentialEnv, channelName: '工作室' }))
const local = [{ id: 'studio', name: 'Studio', maxRefs: 5, status: async () => ({ available: true }), generate: () => assert.fail() }]
const server = await startDevServer({ port: 0, dataRoot: root, configFile, local })
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1150, height: 750 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(6000)
  // A slow settings request must never expose the placeholder variable as this channel's key.
  await page.route('**/settings',async route=>{
    await new Promise(done=>setTimeout(done,180))
    await route.continue()
  })
  await page.goto(server.url)
  const sources = page.getByLabel('图片来源')
  await sources.selectOption('channel')
  assert.match(await sources.locator('option:checked').innerText(), /工作室.*密钥未加载/)
  await page.locator('.create-now').click()
  await page.locator('.key-help').waitFor()
  assert.ok((await page.locator('.key-help').innerText()).includes(credentialEnv))
  await page.getByLabel('关闭设置').click()
  await page.evaluate(async () => {
    for (const [width, height, name] of [[1200, 90, 'wide'], [90, 1200, 'tall'.repeat(32)], [100, 100, 'square']]) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = width > height ? '#578b8e' : '#8067bd'
      ctx.fillRect(0, 0, width, height)
      const body = await new Promise(resolve => canvas.toBlob(resolve))
      const result = await fetch('/api/design-studio/upload?name=' + name + '.png', {
        method: 'POST', body, headers: { 'content-type': 'application/octet-stream' },
      })
      if (!result.ok) throw Error('Upload failed')
    }
  })
  process.env[credentialEnv] = randomUUID()
  await page.reload()
  await sources.selectOption('channel')
  await page.getByLabel('快捷模型').waitFor()
  assert.doesNotMatch(await sources.locator('option:checked').innerText(), /未加载/)
  await page.getByRole('button', { name: '添加参考图', exact: true }).click()
  const picker = page.locator('.rp')
  const tiles = picker.locator('.rp-tile')
  await tiles.nth(2).waitFor()
  const positions = () => tiles.evaluateAll(nodes => nodes.map(node => {
    const { x, y, width, height } = node.getBoundingClientRect()
    return [x, y, width, height]
  }))
  const before = await positions()
  const panel = await picker.boundingBox()
  const toolbar = await page.locator('.topbar').boundingBox()
  assert.ok(panel.y >= toolbar.y + toolbar.height && panel.y + panel.height <= 750)
  for (const index of [1, 2, 0, 2, 1]) {
    const [x, y, width] = before[index]
    await page.mouse.move(x + width / 2, y + 4)
    await picker.locator('.rp-peek img').evaluate(async img => {
      await img.decode()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    assert.deepEqual(await positions(), before)
    assert.equal(await picker.locator('.rp-peek img').getAttribute('src'), await tiles.nth(index).locator('img').getAttribute('src'))
  }
  if (process.env.PICKER_PREVIEW) await picker.screenshot({ path: process.env.PICKER_PREVIEW })
  await page.setViewportSize({ width: 420, height: 670 })
  await picker.locator('.rp-peek').waitFor({ state: 'hidden' })
  assert.ok(await picker.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  assert.deepEqual(errors, [])
  console.log('PASS 渠道密钥缺失与恢复、横竖图悬停位置稳定、窄屏选图')
} finally {
  delete process.env[credentialEnv]
  await browser?.close()
  await server.close()
}
