import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { newNode } from './model.mjs'
import { connect, dataRoot, fakeGateway, fixtureChannel, sampleGraph, sampleImage } from './fixtures.mjs'

const root = await dataRoot()
const release = Promise.withResolvers()
const { adapter, observations } = fakeGateway({
  config: { ...fixtureChannel, models: { ...fixtureChannel.models, speech: [{ id: 'fixture-speech', endpoint: 'audio/speech' }] } },
  beforeSubmit: () => release.promise,
})
const { graph: initial, generation, output } = sampleGraph('video')
let graph = initial
for (const [index, kind] of ['image', 'image', 'speech'].entries()) {
  const branch = newNode(kind, { x: 285, y: 250 + index * 130 })
  graph.nodes.push(branch)
  graph = connect(graph, graph.nodes[0], 'text', branch, kind === 'speech' ? 'text' : 'prompt')
}
const api = '/api/design-studio'
let server = await startDevServer({ port: 0, dataRoot: root, adapter })
let browser
try {
  const upload = await fetch(server.url + api + '/upload?name=input.png', {
    method:'POST',headers:{origin:server.url,'content-type':'application/octet-stream'},body:await sampleImage()
  })
  assert.equal(upload.status,201)
  const input=newNode('import',{x:40,y:235})
  input.params.assetVersionId=(await upload.json()).versionId
  graph=connect({...graph,nodes:[...graph.nodes,input]},input,'media',graph.nodes.find(n=>n.kind==='image'),'reference')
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
  await page.addInitScript(() => localStorage.setItem('canvas.view','flow'))
  await page.goto(server.url)
  if(await button('项目详情').getAttribute('aria-expanded')==='false')await button('项目详情').click()
  await button('运行记录').click()
  await button('确认生成').click()
  const dialog = page.getByRole('dialog', { name: '确认渠道生成' })
  await dialog.getByText(/未开启渠道配音/).waitFor()
  await dialog.getByText(/并发上限 2.*整次点击估算上界/).waitFor()
  assert.equal(observations.video, 0)
  const accepted=page.waitForResponse(r=>r.url().includes('/confirm'))
  await button('确认提交').click()
  assert.equal((await accepted).status(),202)
  try {
    await page.locator('[data-step-phase="submitting"]').nth(1).waitFor()
    await page.locator('[data-step-phase="queued"]').waitFor()
    await page.locator('[data-step-phase="waiting"]').waitFor()
    assert.equal(observations.video + observations.image, 2)
    assert.equal(await page.locator('.react-flow__attribution').count(),0)
    assert.equal(await button('确认生成').isDisabled(),true)
    await button('添加节点').click()
    await button('＋ 文本').click()
    const saved=page.waitForResponse(r=>r.url().includes('/save'))
    await button('保存').click()
    assert.equal((await saved).status(),200)
    assert.equal(await button('确认生成').isDisabled(),true)
    assert.equal(observations.download,0)
  } finally {
    release.resolve()
  }
  if(await button('项目详情').getAttribute('aria-expanded')==='false')await button('项目详情').click()
  await button('运行记录').click()
  await page.getByText(/等待远端成片/).waitFor()
  await page.getByText('本次运行已记录。在运行记录中查看各分支、查询进度或手动取件。').waitFor()
  assert.equal(observations.image, 2)
  assert.deepEqual(observations.imageReferences.sort(),[0,1])
  assert.equal(observations.video, 1)
  assert.equal(observations.query, 0)
  assert.equal(observations.download, 2)

  await server.close()
  server = await startDevServer({ port: 0, dataRoot: root, adapter })
  await page.goto(server.url)
  if(await button('项目详情').getAttribute('aria-expanded')==='false')await button('项目详情').click()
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
  assert.equal(observations.download, 3)
  assert.deepEqual(errors, [])
  if (process.env.DSB_TEST_EVIDENCE_DIR) {
    await mkdir(process.env.DSB_TEST_EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: join(process.env.DSB_TEST_EVIDENCE_DIR, 'stage-2-offline-playback.png') })
  }
  console.log('PASS Chromium with injected gateway: live branch rows (queued, submitting, waiting), two image results, simulated speech, restart → video query 401 → manual collection → canvas playback; zero real upstream calls')
} finally {
  release.resolve()
  await browser?.close()
  await server.close()
}
