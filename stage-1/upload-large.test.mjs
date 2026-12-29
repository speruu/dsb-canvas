// 1.2.1 大图上传回归：参考图 >7 MiB 自动副本，画布原图可到 64 MiB，>20 MiB 参考仍只传副本。
// 需要 Chrome：node stage-1/upload-large.test.mjs
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {deflateSync} from 'node:zlib'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {startDevServer} from './dev.mjs'
import {dataRoot} from './fixtures.mjs'

const LIMIT = 7 * 1024 * 1024

let table = null
function crc32(buffer) {
  if (!table) {
    table = []
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[n] = c >>> 0
    }
  }
  let value = 0xffffffff
  for (const byte of buffer) value = table[(value ^ byte) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}
// 随机像素 + 存储压缩，得到接近原始体积的大 PNG。
function noisePng(width, height) {
  const stride = width * 4 + 1
  const raw = Buffer.alloc(stride * height)
  const noise = randomBytes(width * height * 4)
  for (let y = 0; y < height; y += 1) noise.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))])
}

const root = await dataRoot()
// 本地订阅模拟：明确给足参考上限，避免默认 max=1 把测试卡在校验上。
const local = {
  status: async () => ({ available: true, maxRefs: 4 }),
  async generate({ references }) { return references?.[0] },
}
const server = await startDevServer({ port: 0, dataRoot: root, configFile: join(root, 'config.local.json'), local })
const API = '/api/design-studio'
const readDoc = async () => fetch(server.url + API, { headers: { origin: server.url } }).then(response => response.json())
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  await page.getByText('想创作什么？').waitFor()
  const source = page.getByLabel('图片来源')
  if (await source.count()) {
    const options = await source.locator('option').allTextContents()
    const pick = options.find(text => /本地订阅|桥接/.test(text))
    if (pick) await source.selectOption({ label: pick })
  }
  const quad = page.getByLabel('选择多张参考图')
  const refs = page.locator('.q-refs img')
  await page.getByRole('button', { name: '添加参考图' }).waitFor()

  // 10 MiB 参考：≤20 MiB 原图可留素材，引用必须 ≤7 MiB
  const medium = noisePng(1800, 1400)
  assert.ok(medium.length > LIMIT && medium.length <= 20 * 1024 * 1024, `medium=${medium.length}`)
  await quad.setInputFiles({ name: 'big-medium.png', mimeType: 'image/png', buffer: medium })
  await refs.first().waitFor()
  const afterMedium = await readDoc()
  assert.ok(afterMedium.assetVersions.some(version => version.byteLength <= LIMIT), '应存在 ≤7 MiB 副本')
  assert.ok(afterMedium.assetVersions.some(version => version.byteLength === medium.length), '≤20 MiB 原图应保留')

  // 25 MiB 参考：仍直接本地转 7 MiB 内，不先发超限原图
  const huge = noisePng(2600, 2400)
  assert.ok(huge.length > 20 * 1024 * 1024, `huge=${huge.length}`)
  await quad.setInputFiles({ name: 'big-huge.png', mimeType: 'image/png', buffer: huge })
  await page.waitForFunction(() => document.querySelector('#design-studio-app').shadowRoot.querySelectorAll('.q-refs img').length >= 2)
  const afterHuge = await readDoc()
  assert.equal(afterHuge.assetVersions.some(version => version.byteLength > 20 * 1024 * 1024), false, '参考路径不得上传 >20 MiB 原图')
  assert.ok(afterHuge.assetVersions.filter(version => version.byteLength <= LIMIT).length >= 2, '两张参考都应有 ≤7 MiB 副本')
  const shown = await refs.evaluateAll(items => items.map(item => item.getAttribute('src')))
  assert.equal(shown.length, 2, '多图数量保留')

  // 画布导入 25 MiB：原图优先（≤64 MiB），不转副本
  const before = await page.locator('.media-node').count()
  await page.getByLabel('选择素材文件').setInputFiles({ name: 'canvas-huge.png', mimeType: 'image/png', buffer: huge })
  await page.waitForFunction(count => document.querySelector('#design-studio-app').shadowRoot.querySelectorAll('.media-node').length > count, before)
  await page.getByRole('button', { name: '保存画布', exact: true }).click()
  await page.getByRole('status').filter({ hasText: '已保存 · 版本' }).waitFor()
  const imported = await readDoc()
  const original = imported.assetVersions.find(version => version.byteLength === huge.length)
  assert.ok(original, '画布应保留 25 MiB 原图（≤64 MiB）')
  assert.ok(imported.graph.draft.nodes.some(node => node.kind === 'import' && node.params.assetVersionId === original.id), '导入节点应引用原图')

  // 解码失败：提示清楚，不新增参考
  const count = await refs.count()
  await quad.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.alloc(LIMIT + 1) })
  await page.getByText(/图片解码失败/).waitFor()
  assert.equal(await refs.count(), count, '解码失败不应加入参考')
  assert.deepEqual(errors, [])
  console.log('PASS large upload: 参考 7 MiB 副本、>20 只传副本、画布原图 64 MiB 保留')
} finally {
  await browser.close()
  await server.close()
}
