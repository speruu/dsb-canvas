import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { dataRoot, fakeGateway, sampleGraph } from './fixtures.mjs'

const root = await dataRoot()
const { adapter, observations } = fakeGateway()
const { graph, generation, output } = sampleGraph('video')
const api = '/api/design-studio'
let server = await startDevServer({ port: 0, dataRoot: root, adapter })
let browser
try {
  const seed = await fetch(server.url + api + '/save', {
    method: 'POST', headers: { origin: server.url, 'content-type': 'application/json' },
    body: JSON.stringify({ draftSeq: 0, graph }),
  })
  assert.equal(seed.status, 200)
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1320, height: 860 } })
  page.setDefaultTimeout(10_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const button = name => page.getByRole('button', { name, exact: true })
  await page.goto(server.url)
  await button('确认生成').click()
  assert.equal(observations.video, 0)
  await button('确认提交').click()
  await button('项目详情').click()
  await button('运行记录').click()
  await page.getByText(/等待远端成片/).waitFor()
  assert.equal(observations.video, 1)
  assert.equal(observations.query, 0)
  assert.equal(observations.download, 0)

  await server.close()
  server = await startDevServer({ port: 0, dataRoot: root, adapter })
  await page.goto(server.url)
  await button('项目详情').click()
  await button('运行记录').click()
  await button('查询进度').click()
  await page.locator('[data-step-phase="progress_unavailable"]').waitFor()
  assert.equal(await page.getByRole('progressbar').count(), 0)
  assert.equal(observations.video, 1)
  await button('手动取件').click()
  await page.getByText(/真实运行完成/).waitFor()
  await button('预览视频 · v1').click()
  const player = page.locator('.react-flow__node video')
  await player.waitFor({ state: 'visible' })
  await player.evaluate(async video => {
    video.muted = true
    await video.play()
  })
  await page.waitForFunction(() => {
    const video = document.querySelector('#design-studio-app').shadowRoot.querySelector('.react-flow__node video')
    return video?.currentTime > 0.2 && video?.videoWidth === 160
  })
  const document = await (await fetch(server.url + api)).json()
  const outputs = document.nodeRuns.find(item => item.nodeId === generation.id).outputs
  assert.deepEqual(document.nodeRuns.find(item => item.nodeId === output.id).inputs.media, outputs.video)
  const ranged = await fetch(server.url + api + '/media?id=' + outputs.video.assetVersionId, { headers: { range: 'bytes=0-15' } })
  assert.equal(ranged.status, 206)
  assert.equal((await ranged.arrayBuffer()).byteLength, 16)
  assert.equal(observations.video, 1)
  assert.equal(observations.query, 1)
  assert.equal(observations.download, 1)
  assert.deepEqual(errors, [])
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.DSB_TEST_EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-2-offline-playback.png') })
  }
  console.log('PASS injected gateway: user confirmation → one submit → host restart → query 401 → manual collection → saved asset → video decoded and played on canvas; zero upstream calls')
} finally {
  await browser?.close()
  await server.close()
}
