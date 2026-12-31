import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { fixtureChannel, dataRoot } from './fixtures.mjs'

const root=await dataRoot(), configFile=join(root,'config.local.json')
const credentialEnv='DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase()
const credential=process.env[credentialEnv]=randomUUID()
const initial={...fixtureChannel,credentialEnv,maxRunCny:6,models:{image:[{id:'studio-photo',cnyPerUnit:1}]}}
await writeFile(configFile,JSON.stringify(initial))
const browser=await chromium.launch({channel:'chrome',headless:true})
const original=globalThis.fetch, errors=[], calls=[]
globalThis.fetch=async(url,init)=>{
  calls.push([url,init.method])
  assert.equal(init.method,'GET')
  if(url===new URL(initial.baseUrl).origin+'/api/pricing'){
    assert.equal(init.headers.authorization,undefined)
    return Response.json({data:['render-pro','studio-photo'].map(id=>({id,price:2,unit:'image',currency:'CNY'}))})
  }
  assert.equal(init.headers.authorization,'Bearer '+credential)
  if(url===initial.baseUrl+'/models/reasoning/endpoints')return Response.json({endpoints:['/v1/responses']})
  if(url===initial.baseUrl+'/models/studio-photo/endpoints')
    return Response.json({model:'studio-photo',endpoints:['/v1/images/generations',{
      method:'POST',endpoint:'/v1/images/edits',content_type:'multipart/form-data',
      request_schema:{properties:{prompt:{},model:{},size:{},image:{type:'array',items:{format:'binary'},maxItems:2},mask:{format:'binary'}}}
    }]})
  assert.equal(url,initial.baseUrl+'/models')
  return Response.json({data:[
    {id:'studio-photo'},{id:'render-pro',endpoints:[{path:'/v1/images/generations',method:'POST'}]},
    {id:'film-studio',endpoints:['video/generations']},{id:'narrator',routes:['audio/speech']},
    {id:'reasoning',endpoints:['/v1/responses']},{id:'photo-vision',input_modalities:['image']},
    {id:'render-fast',endpoints:['images/generations']},
  ]})
}
const local=['Studio','Personal'].map(id=>({id:id.toLowerCase(),name:id,maxRefs:5,status:async()=>({available:true}),generate:async()=>assert.fail()}))
const server=await startDevServer({port:0,dataRoot:root,configFile,local})
try{
  const page=await browser.newPage({viewport:{width:1180,height:800},deviceScaleFactor:1.5})
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(5000)
  const button=name=>page.getByRole('button',{name,exact:true})
  const panel=page.locator('.settings-panel')
  const tabs=page.locator('.kind-switch button')
  const choices=()=>panel.locator('.choices button span').allTextContents()
  // Exercise the desktop-only catalog against a synthetic host on loopback.
  const desktop=await build({stdin:{contents:`import {mountStudio} from './mount.jsx'
      mountStudio(document.getElementById('design-studio-app'),{desktop:true})`,resolveDir:import.meta.dirname},
    bundle:true,write:false,format:'esm',jsx:'automatic',loader:{'.css':'text'},minify:true})
  await page.route('**/board.mjs',route=>route.fulfill({contentType:'text/javascript',body:desktop.outputFiles[0].text}))
  const hostReads=[]
  await page.route('**/api/bot',route=>{
    hostReads.push(route.request().postDataJSON())
    return route.fulfill({json:{ok:true,value:{detected:[{name:'StudioCLI',signedIn:true,route:'local-studio',path:'private-data'}]}}})
  })
  await page.goto(server.url)
  await button('生成设置').click()
  await button('待核验 · 检查接口').waitFor()
  assert.equal(await panel.locator('.account-line').count(),2)
  await panel.locator('.host-cli summary').click()
  await panel.getByText('StudioCLI · 已登录 · 生图待核验').waitFor()
  assert.ok(!(await panel.innerText()).includes('private-data'))
  await panel.locator('.host-cli summary').click()
  await button('生成偏好').click()
  await button('商品保护预设').click()
  await panel.locator('.preference-preview').getByText(/商标/).waitFor()
  await button('使用原文').click()
  assert.equal(await panel.locator('.preference-preview p').innerText(),'你的原始提示词')
  await button('服务连接').click()
  assert.equal(await page.getByLabel('接口基址').inputValue(),initial.baseUrl)
  await button('模型管理').click()
  await button('读取模型目录').click()
  await button('添加 render-pro').waitFor()
  assert.deepEqual(await choices(),['render-pro','render-fast'])
  await page.getByLabel('查找模型').fill('reason')
  await panel.getByText(/按关键词核验/).click()
  await panel.getByText(/已识别 .*媒体模型/).waitFor()
  assert.deepEqual(await choices(),[])
  await tabs.nth(1).click()
  assert.deepEqual(await choices(),['film-studio'])
  await tabs.nth(2).click()
  assert.deepEqual(await choices(),['narrator'])
  await tabs.first().click()
  await button('待核验 · 检查接口').click()
  await panel.locator('.is-default').waitFor()
  await button('添加 render-pro').click()
  assert.equal(await button('保存模型').isDisabled(),false)
  await button('同步价格').click()
  await panel.getByRole('button',{name:/应用价格和规格/}).click()
  assert.equal(await page.getByLabel('render-pro 单价').inputValue(),'2')
  assert.equal(await page.getByLabel('studio-photo 单价').inputValue(),'1')
  await panel.getByLabel('筛选已添加模型').fill('render')
  assert.equal(await panel.locator('.model-block').count(),1)
  await panel.getByLabel('筛选已添加模型').fill('')
  await button('设为默认').click()
  await button('读取模型目录').click()
  await panel.getByText(/已识别 .*媒体模型/).waitFor()
  for(const width of [390,650,1180]){
    await page.setViewportSize({width,height:800})
    assert.equal(await panel.evaluate(el=>[el,...el.querySelectorAll('.config-body,.config-foot,.config-layout')].every(e=>e.scrollWidth<=e.clientWidth+1)),true,'dialog overflow '+width)
  }
  if(process.env.CANVAS_PREVIEW)await panel.screenshot({path:process.env.CANVAS_PREVIEW})
  await button('保存模型').click()
  await panel.getByText(/已保存。/).waitFor()
  assert.equal(await panel.evaluate(el=>el.innerText.includes('reasoning')),false)
  await button('关闭设置').click()
  await panel.waitFor({state:'detached'})
  const saved=await readFile(configFile,'utf8')
  assert.ok(!saved.includes(credential))
  assert.ok(!saved.includes('StudioCLI'))
  const spec=JSON.parse(saved).models.image[1].edit
  assert.equal(spec.mask,true)
  assert.equal(spec.maxRefs,2)
  assert.equal(spec.wire,'multipart')
  assert.deepEqual(JSON.parse(saved).models.image.map(m=>[m.id,m.cnyPerUnit]),[['render-pro',2],['studio-photo',1]])
  await page.getByLabel('图片来源').selectOption('channel')
  const models=page.getByLabel('快捷模型')
  await models.waitFor()
  assert.deepEqual(await models.locator('option').evaluateAll(items=>items.map(i=>i.value)),['render-pro','studio-photo'])
  await models.selectOption('studio-photo')
  await button('视频').click()
  assert.equal(await models.count(),0)
  await button('生成设置').click()
  await button('＋ 添加渠道').click()
  const extraEnv='DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase()
  process.env[extraEnv]=randomUUID()
  try{
    await panel.getByLabel('渠道名称').fill('Second')
    await panel.getByLabel('接口基址').fill('https://other.example.test/v1')
    await panel.getByText('使用已有变量名').click()
    await panel.getByLabel('系统中的名称').fill(extraEnv)
    await panel.getByLabel('单次预算（元）').fill('7')
    await button('保存连接').click()
    await panel.getByText(/当前仍使用/).waitFor()
    await button('切换到此渠道').click()
    await button('确认切换').click()
    await panel.getByText(/已启用 Second/).waitFor()
    await panel.getByLabel('管理渠道').selectOption('primary')
    await button('切换到此渠道').click()
    await button('确认切换').click()
    await panel.getByText(/已启用 自定义渠道/).waitFor()
    assert.equal(await readFile(configFile,'utf8'),saved)
  }finally{delete process.env[extraEnv]}
  assert.equal(calls.length,5)
  assert.ok(hostReads.length>=2)
  for(const data of hostReads)assert.deepEqual(data,{endpoint:'local-agents',payload:{}})
  assert.deepEqual(errors,[])
  console.log('PASS model setup, legacy verification, filtered pickers and responsive layout')
}finally{
  globalThis.fetch=original
  delete process.env[credentialEnv]
  await browser.close()
  await server.close()
}
