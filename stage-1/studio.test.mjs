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
