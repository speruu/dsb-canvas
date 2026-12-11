import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { connect } from '../stage-1/fixtures.mjs'
import { newNode } from '../stage-1/model.mjs'
import { createStore } from '../stage-1/store.mjs'

export async function seedBenchmark(dataRoot) {
  const store = createStore(dataRoot)
  const graph = { nodes: [], edges: [] }
  const kinds = ['text', 'image', 'video']
  const videos = []
  let text
  for (let i = 0; i < 100; i += 1) {
    const kind = kinds[i % kinds.length]
    const node = newNode(kind, { x: 34 + i % 5 * 195, y: 36 + Math.floor(i / 5) * 135 })
    node.title = `${node.title} ${i + 1}`
    graph.nodes.push(node)
    if (kind === 'text') {
      node.params.text = `性能夹具 · 文本 ${i + 1}`
      text = node
    } else {
      graph.edges.push(...connect({ nodes: [], edges: [] }, text, 'text', node, 'prompt').edges)
      if (kind === 'video') videos.push(node)
    }
  }
  const saved = await store.save({ draftSeq: 0, graph })
  const bytes = await readFile(new URL('../stage-1/fixtures/synthetic-clip.mp4', import.meta.url))
  await store.transact(async (document, writeOutput) => {
    const now = new Date().toISOString()
    const run = { id: randomUUID(), projectId: document.project.id, graphId: document.graph.id,
      revisionId: saved.graph.headRevisionId, mode: 'live', status: 'completed', archived: true, createdAt: now, finishedAt: now }
    const steps = videos.map(node => ({ id: randomUUID(), projectId: run.projectId, runId: run.id, nodeId: node.id,
      status: 'completed', inputs: {}, outputs: {}, execution: { phase: 'completed', kind: 'video', model: 'fixture-video' } }))
    const version = await writeOutput('video', '压测共用视频', steps[0].id, { bytes, mediaType: 'video/mp4' })
    for (const step of steps) step.outputs.video = { kind: 'video', assetVersionId: version.id }
    document.runs.push(run)
    document.nodeRuns.push(...steps)
  })
  return { nodes: graph.nodes.length, edges: graph.edges.length, videos: videos.length, clipBytes: bytes.length,
    dragId: graph.nodes[0].id, videoId: videos[0].id }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2
}
const round = value => Math.round(value * 10) / 10
const mib = bytes => round(bytes / 1024 ** 2)

async function timedPaint(button, predicate) {
  await button.evaluate((element, mode) => {
    element.addEventListener('click', () => {
      const started = performance.now()
      const shadow = () => document.querySelector('[data-dsb-canvas]')?.shadowRoot
      const transform = () => shadow()?.querySelector('.react-flow__viewport')?.style.transform
      const before = transform()
      window.dsbBenchmarkPaint = null
      const tick = () => {
        const root = shadow()
        const first = root?.querySelector('.react-flow__node')
        const ready = mode === 'mount'
          ? root?.querySelectorAll('.react-flow__node').length === 100 && first?.getBoundingClientRect().width > 0 &&
            getComputedStyle(first).visibility === 'visible'
          : transform() && transform() !== before
        if (ready) requestAnimationFrame(() => { window.dsbBenchmarkPaint = performance.now() - started })
        else if (performance.now() - started < 5000) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, { capture: true, once: true })
  }, predicate)
  await button.click()
  await button.page().waitForFunction(() => Number.isFinite(window.dsbBenchmarkPaint))
  return button.page().evaluate(() => window.dsbBenchmarkPaint)
}

async function dragFrames(page, node, direction) {
  const box = await node.locator('header').boundingBox()
  assert.ok(box)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const before = await node.evaluate(element => element.style.transform)
  await page.mouse.move(x, y)
  await page.evaluate(() => {
    const frames = []
    const state = { frames, active: true }
    const tick = timestamp => {
      if (!state.active) return
      frames.push(timestamp)
      requestAnimationFrame(tick)
    }
    window.dsbBenchmarkFrames = state
    return new Promise(resolve => requestAnimationFrame(timestamp => { tick(timestamp); resolve() }))
  })
  await page.mouse.down()
  const start = performance.now()
  for (let i = 1; i <= 60; i += 1) {
    await page.mouse.move(x + direction * i * 1.6, y + Math.sin(i / 60 * Math.PI) * 16)
    await delay(Math.max(0, start + i * 20 - performance.now()))
  }
  await page.mouse.up()
  const frames = await page.evaluate(() => {
    window.dsbBenchmarkFrames.active = false
    return window.dsbBenchmarkFrames.frames
  })
  await node.page().waitForFunction(({ id, before }) =>
    document.querySelector('[data-dsb-canvas]').shadowRoot.querySelector(`[data-id="${id}"]`).style.transform !== before,
  { id: await node.getAttribute('data-id'), before })
  const intervals = frames.slice(1).map((timestamp, index) => timestamp - frames[index])
  assert.ok(intervals.length > 0)
  const sorted = [...intervals].sort((a, b) => a - b)
  return { fps: round(1000 * intervals.length / (frames.at(-1) - frames[0])),
    p95Ms: round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    dropped: intervals.reduce((sum, elapsed) => sum + Math.max(0, Math.round(elapsed / (1000 / 60)) - 1), 0) }
}

async function rendererWorkingSet(browser, page) {
  const session = await browser.newBrowserCDPSession()
  try {
    await session.send('Tracing.start', { categories: 'blink.user_timing', transferMode: 'ReturnAsStream' })
    await page.evaluate(() => performance.mark('dsb-canvas-renderer-memory'))
    const finished = new Promise(resolve => session.once('Tracing.tracingComplete', resolve))
    await session.send('Tracing.end')
    const { stream } = await finished
    let trace = ''
    try {
      while (true) {
        const part = await session.send('IO.read', { handle: stream })
        trace += part.data
        if (part.eof) break
      }
    } finally {
      await session.send('IO.close', { handle: stream })
    }
    const event = JSON.parse(trace).traceEvents.find(entry => entry.name === 'dsb-canvas-renderer-memory')
    const pid = event?.pid
    assert.ok(Number.isInteger(pid) && pid > 0, '未定位画布渲染进程')
    const output = process.platform === 'win32'
      ? execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64`], { encoding: 'utf8' })
      : execFileSync('ps', ['-p', String(pid), '-o', 'rss='], { encoding: 'utf8' })
    const rss = Number(output.trim()) * (process.platform === 'win32' ? 1 : 1024)
    assert.ok(Number.isFinite(rss) && rss > 0)
    return mib(rss)
  } finally {
    await session.detach()
  }
}

export async function runBenchmark(browser, page, fixture) {
  const button = name => page.getByRole('button', { name, exact: true })
  const firstPaint = []
  for (let i = 0; i < 6; i += 1) {
    firstPaint.push(await timedPaint(button('设计模式'), 'mount'))
    if (i < 5) await button('Close').click()
  }
  const videoNode = page.locator(`.react-flow__node[data-id="${fixture.videoId}"]`)
  await videoNode.getByRole('button', { name: /预览视频/ }).click()
  const video = videoNode.locator('video')
  await video.evaluate(async element => {
    element.loop = true
    element.muted = true
    await element.play()
  })
  await page.waitForFunction(() => {
    const video = document.querySelector('[data-dsb-canvas]').shadowRoot.querySelector('video')
    return video?.currentTime > 0.2 && video?.videoWidth === 160
  })
  const dragNode = page.locator(`.react-flow__node[data-id="${fixture.dragId}"]`)
  const drags = []
  for (const direction of [1, -1, 1, -1, 1]) drags.push(await dragFrames(page, dragNode, direction))
  const zoom = []
  for (let i = 0; i < 8; i += 1)
    zoom.push(await timedPaint(page.locator(`.react-flow__controls-zoom${i % 2 ? 'out' : 'in'}`), 'zoom'))
  assert.equal(await video.evaluate(element => element.paused), false)
  const session = await page.context().newCDPSession(page)
  const memory = await session.send('Runtime.getHeapUsage')
  await session.detach()
  const rendererMiB = await rendererWorkingSet(browser, page)
  const results = {
    viewport: '1320 × 860', browser: browser.version(),
    nodes: fixture.nodes, edges: fixture.edges, videos: fixture.videos, clipBytes: fixture.clipBytes,
    firstOpenMs: round(firstPaint[0]), reopenMedianMs: round(median(firstPaint.slice(1))), reopenMs: firstPaint.slice(1).map(round),
    dragMedianFps: median(drags.map(item => item.fps)), dragSamples: drags, zoomMedianMs: round(median(zoom)), zoomMs: zoom.map(round),
    jsHeapMiB: mib(memory.usedSize), rendererMiB,
  }
  console.log('BENCH ' + JSON.stringify(results))
  await button('Close').click()
  return results
}
