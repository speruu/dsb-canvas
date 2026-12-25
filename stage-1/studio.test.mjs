import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'

const scratch = fileURLToPath(new URL('.test-data/', import.meta.url))
await mkdir(scratch,{recursive:true})
const root = await mkdtemp(join(scratch,'studio-'))
let jobs = 0, picked = 0
const jobGate = Promise.withResolvers()
const local = {
  status:async()=>({available:true}),
  async generate({references,prompt,ratio}) {
    jobs++
    picked=references.length
    assert.equal(ratio,'3:2')
    assert.equal(prompt,'A linen swatch')
    await jobGate.promise
    return references[0]
  },
}
const instance=await startDevServer({port:0,dataRoot:root,configFile:join(root,'config.local.json'),local})
let browser
try{
  browser=await chromium.launch({channel:'chrome',headless:true})
  const page=await browser.newPage({viewport:{width:1280,height:820}})
  const errors=[]
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
  page.setDefaultTimeout(7000)
  await page.goto(instance.url)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await page.getByText('想创作什么？').waitFor()
  await page.getByLabel('图片来源').waitFor()
  assert.equal(await page.getByLabel('图片来源').inputValue(),'local:codex')
  await page.screenshot({path:join(scratch,'studio.png')})
  for(const width of [390,768,1280]){
    await page.setViewportSize({width,height:width===390?740:820})
    assert.ok(await page.locator('.studio').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if(width===390)await page.screenshot({path:join(scratch,'narrow.png')})
  }
  await click('使用商品摄影提示词')
  assert.ok((await page.getByLabel('创意描述').inputValue()).includes('商品'))
  const data = await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=96;canvas.height=64
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='#8575e1';ctx.fillRect(0,0,96,64)
    return canvas.toDataURL().split(',')[1]
  })
  await click('添加参考图')
  await page.getByLabel('选择多张参考图').setInputFiles(['a.png','b.png'].map(name=>({name,mimeType:'image/png',buffer:Buffer.from(data,'base64')})))
  await page.getByText('2 / 5 张参考图').waitFor()
  await click('视频')
  assert.equal(await page.locator('.q-refs').count(),0)
  await click('图片')
  await page.getByText('2 / 5 张参考图').waitFor()
  await page.getByLabel('目标画幅').selectOption('3:2')
  await page.getByLabel('创意描述').fill('A linen swatch')
  await click('生成图片')
  await click('取消')
  assert.equal(jobs,0)
  await click('生成图片')
  await click('确认生成')
  await page.getByText('本地订阅作图中',{exact:false}).waitFor()
  assert.equal(await page.getByLabel('创意描述').inputValue(),'')
  assert.equal(await page.locator('.q-refs img').count(),0)
  await page.locator('.media-node [role=progressbar]').waitFor()
  await page.reload()
  await page.getByText('本地订阅作图中',{exact:false}).waitFor()
  jobGate.resolve()
  await page.getByLabel('预览与导出',{exact:true}).waitFor()
  await page.getByText('96 × 64').waitFor()
  assert.equal(jobs,1);assert.equal(picked,2)
  await page.getByLabel('导出尺寸').selectOption('2000')
  const [download]=await Promise.all([page.waitForEvent('download'),click('下载素材')])
  const exported=await readFile(await download.path())
  assert.equal(exported.readUInt32BE(16),2000)
  assert.equal(exported.readUInt32BE(20),1333)
  await page.getByLabel('导出尺寸').selectOption('4096')
  await click('保存到本机')
  const savedPath=page.getByLabel('保存路径')
  await savedPath.waitFor()
  const file=await savedPath.inputValue()
  assert.ok(file.startsWith(join(root,'exports')))
  const png=await readFile(file)
  assert.equal(png.readUInt32BE(16),4096)
  assert.equal(png.readUInt32BE(20),2731)
  await page.getByLabel('导出尺寸').selectOption('0')
  await click('保存到本机')
  await savedPath.waitFor()
  assert.equal((await readFile(await savedPath.inputValue())).readUInt32BE(16),96)
  const original=await readFile(await savedPath.inputValue())
  assert.deepEqual(original,Buffer.from(data,'base64'))
  const [plain]=await Promise.all([page.waitForEvent('download'),click('下载素材')])
  assert.deepEqual(await readFile(await plain.path()),original)
  const tar=await page.evaluate(async()=> (await fetch('/api/design-studio/backup-project',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).json())
  assert.equal((await readFile(tar.path)).length,tar.size)
  await click('关闭预览')
  await page.locator('.reuse-image').first().click()
  assert.equal(await page.getByLabel('创意描述').inputValue(),'A linen swatch')
  assert.equal(await page.locator('.q-refs img').count(),2)
  assert.equal(jobs,1)
  const refsBefore=await page.locator('.q-refs img').evaluateAll(items=>items.map(i=>i.src))
  await click('清空文案和参考图')
  assert.equal(await page.getByLabel('创意描述').inputValue(),'')
  assert.equal(await page.locator('.q-refs img').count(),0)
  assert.equal(await page.locator('.reuse-image').count(),1)
  await click('撤销清空')
  assert.equal(await page.getByLabel('创意描述').inputValue(),'A linen swatch')
  assert.deepEqual(await page.locator('.q-refs img').evaluateAll(items=>items.map(i=>i.src)),refsBefore)
  await click('生成设置')
  await page.screenshot({path:join(scratch,'connect.png')})
  const doc=JSON.parse(await readFile(join(root,'document.json'),'utf8'))
  assert.equal(doc.nodeRuns[0].status,'completed')
  const orig=doc.runs[0]
  const repeat=await page.evaluate(async r=>(await fetch('/api/design-studio/local-image',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({confirmed:true,providerId:'codex',ratio:'3:2',operationId:r.id,nodeId:r.targetNodeId,revisionId:r.revisionId})})).status,orig)
  assert.equal(repeat,409);assert.equal(jobs,1)
  assert.deepEqual(errors,[])
  console.log('PASS studio startup, responsive UI, multi-reference, cancel, reload, download, duplicate prevention')
}finally{await browser?.close();await instance.close()}

/* ============ 第二部分（新增）：同画布本地订阅连续两单 ============
   独立临时 dataRoot + 独立服务，避免上一段测试的数据与队列互相干扰；
   两单各用自己的闸门，先确认「两单都挂起、后单排队」，再依真实状态放行。 */
const queueRoot = await mkdtemp(join(scratch,'queue-'))
const orders = []
const gates = []
const queueLocal = {
  status: async () => ({ available: true }),
  async generate({ references, prompt, ratio }) {
    const index = orders.length
    orders.push({ prompt, ratio, references: references.length })
    assert.equal(ratio, '3:2')
    const gate = Promise.withResolvers()
    gates[index] = gate
    await gate.promise
    return references[0]
  },
}
const queueInstance = await startDevServer({ port: 0, dataRoot: queueRoot, configFile: join(queueRoot, 'config.local.json'), local: queueLocal })
let queueBrowser
try {
  queueBrowser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await queueBrowser.newPage({ viewport: { width: 1280, height: 840 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(8000)
  const readDoc = async () => JSON.parse(await readFile(join(queueRoot, 'document.json'), 'utf8'))
  // 等待真实磁盘状态（不经页面 eval，避免 CSP 限制；不用固定时长的 sleep 代替断言）。
  const waitDoc = async (predicate, label, timeout = 15000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const snapshot = await readDoc().catch(() => null)
      if (snapshot && predicate(snapshot)) return snapshot
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('等待状态超时：' + label)
  }

  await page.goto(queueInstance.url)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await page.getByText('想创作什么？').waitFor()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 96; canvas.height = 64
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#6355ed'; ctx.fillRect(0, 0, 96, 64)
    return canvas.toDataURL().split(',')[1]
  })
  const addRefs = (names) => page.getByLabel('选择多张参考图').setInputFiles(names.map(name => ({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })))
  await page.getByLabel('目标画幅').selectOption('3:2')

  // 第一单：两张参考
  await click('添加参考图')
  await addRefs(['a.png', 'b.png'])
  await page.getByText('2 / 5 张参考图').waitFor()
  await page.getByLabel('创意描述').fill('A linen swatch')
  await click('生成图片')
  await click('确认生成')
  await page.getByText('本地订阅作图中', { exact: false }).waitFor()
  await waitDoc(d => d.runs.length === 1 && d.nodeRuns.some(s => s.status === 'active' || s.status === 'submitting'), '第一单已受理并在跑')
  // 受理后输入被清空——第二单必须重新明确添加参考
  assert.equal(await page.getByLabel('创意描述').inputValue(), '')
  assert.equal(await page.locator('.q-refs img').count(), 0)

  // 第二单：另一份提示词与一张参考
  await click('添加参考图')
  await addRefs(['c.png'])
  await page.getByText('1 / 5 张参考图').waitFor()
  await page.getByLabel('创意描述').fill('B cotton weave')
  await click('生成图片')
  await click('确认生成')
  // 两单都在，第二单排队等第一单的闸门
  await waitDoc(d => d.runs.length === 2, '第二单已受理')
  const queued = await readDoc()
  assert.equal(queued.runs.length, 2)
  assert.equal(orders.length, 1, '第一单未放行前不应开始第二单的上游调用')
  assert.equal(queued.runs.filter(run => ['preflight', 'running'].includes(run.status)).length, 2, '两单都应处于未完成状态')
  const nodesFirst = queued.nodeRuns.filter(step => step.runId === queued.runs[0].id)
  const nodesSecond = queued.nodeRuns.filter(step => step.runId === queued.runs[1].id)
  assert.ok(nodesFirst.length && nodesSecond.length, '两单各自都要有节点记录')
  assert.notEqual(queued.runs[0].targetNodeId, queued.runs[1].targetNodeId, '同画布连续两单应落在不同生图节点')
  assert.notEqual(queued.runs[0].revisionId, queued.runs[1].revisionId, '两单应各自绑定自己的版本')

  // 第一单的草稿/输入：提示词 A + 2 张参考
  const firstInputs = nodesFirst[0].inputs
  assert.equal(firstInputs.prompt.text, 'A linen swatch')
  assert.equal(firstInputs.images.length, 2, '第一单应带 2 张参考')
  // 第二单的输入：提示词 B + 1 张参考（必须重新添加过）
  const secondInputs = nodesSecond[0].inputs
  assert.equal(secondInputs.prompt.text, 'B cotton weave')
  assert.equal(secondInputs.images.length, 1, '第二单只应带重新添加的 1 张参考')

  // 放行第一单，第二单应自动接上
  gates[0].resolve()
  await waitDoc(d => d.runs.some(r => r.status === 'completed'), '第一单完成')
  await waitDoc(() => orders.length === 2, '第二单开始调用上游')
  gates[1].resolve()
  await waitDoc(d => d.runs.filter(r => r.status === 'completed').length === 2, '第二单完成')
  assert.equal(orders.length, 2, '两单应各调用一次上游')
  assert.deepEqual(orders.map(order => order.references), [2, 1])
  assert.deepEqual(orders.map(order => order.prompt), ['A linen swatch', 'B cotton weave'])
  await page.getByText('本地订阅作图中', { exact: false }).waitFor({ state: 'detached' }).catch(() => {})

  // UI 专有标记只在界面，不写进磁盘 graph
  const disk = await readDoc()
  const graphText = JSON.stringify(disk.graph)
  assert.equal(graphText.includes('本地订阅作图中'), false, 'UI 状态文字不应写入磁盘 graph')
  assert.equal(graphText.toLowerCase().includes('submitting'), false, 'UI 阶段标记不应写入磁盘 graph')
  for (const run of disk.runs) {
    const steps = disk.nodeRuns.filter(step => step.runId === run.id)
    assert.ok(steps.every(step => !('phase' in (step.execution ?? {})) || typeof step.execution.phase === 'string'), '节点执行信息应保持结构化')
  }
  assert.equal(disk.graph.draft.nodes.filter(node => node.kind === 'image').length, 2, '画布上应保留两张生成节点')
  assert.deepEqual(errors, [])
  console.log('PASS local subscription: same-canvas two orders queue, per-run draft and references, second re-adds references, UI-only markers not persisted')
} finally {
  for (const gate of gates) gate?.resolve?.()
  await queueBrowser?.close()
  await queueInstance.close()
}
