import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {join} from 'node:path'
import {dataRoot,fakeGateway,sampleImage} from './fixtures.mjs'
import {startDevServer} from './dev.mjs'

const root=await dataRoot()
const hold=Promise.withResolvers()
const {adapter,observations}=fakeGateway({beforeSubmit:()=>hold.promise})
const server=await startDevServer({port:0,dataRoot:root,configFile:join(root,'config.local.json'),adapter,local:[]})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1350,height:860}})
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(7500)
  await page.goto(server.url)
  const prompt=page.getByLabel('创意描述')
  const refs=page.locator('.q-refs img')
  const submit=page.locator('.quickdock .create-now')
  const modal=page.getByRole('dialog',{name:'确认渠道生成'})
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const upload=async name=>{
    await page.getByRole('button',{name:'添加参考图'}).waitFor()
    await page.getByLabel('选择多张参考图').setInputFiles({name,mimeType:'image/png',buffer:await sampleImage()})
    await refs.waitFor()
    return refs.getAttribute('src')
  }
  await prompt.fill('fixture A')
  const first=await upload('a.png')
  await submit.click()
  await click('取消')
  assert.equal(await prompt.inputValue(),'fixture A')
  assert.equal(await refs.getAttribute('src'),first)
  assert.equal(observations.image,0)
  assert.equal(await page.locator('.media-node').count(),0)
  await submit.click()
  const accepted=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/confirm'))
  await click('确认提交')
  await modal.waitFor({state:'detached'})
  assert.equal((await accepted).status(),202)
  await page.locator('.node-job[data-phase=submitting] [role=progressbar]').waitFor()
  assert.equal(await prompt.inputValue(),'')
  assert.equal(await refs.count(),0)
  assert.equal(observations.image,1)
  await page.reload()
  await page.locator('.node-job [role=progressbar]').waitFor()
  await prompt.fill('fixture B')
  assert.equal(await submit.isDisabled(),true)
  hold.resolve()
  await page.locator('.reuse-image').first().waitFor()
  assert.equal(await prompt.inputValue(),'fixture B')
  const second=await upload('b.png')
  assert.notEqual(first,second)
  await submit.click()
  await click('确认提交')
  await page.locator('.reuse-image').nth(1).waitFor()
  assert.equal(await prompt.inputValue(),'')
  assert.equal(await refs.count(),0)
  for(const [i,body,ref] of [[0,'fixture A',first],[1,'fixture B',second],[0,'fixture A',first]]){
    await page.locator('.reuse-image').nth(i).click()
    assert.equal(await prompt.inputValue(),body)
    assert.equal(await refs.getAttribute('src'),ref)
    assert.equal(await modal.count(),0)
  }
  assert.equal(observations.image,2)
  assert.deepEqual(errors,[])
  console.log('PASS delayed acceptance, cancel, progress, reload, clear, A/B reuse, no duplicate calls')
}finally{hold.resolve();await browser.close();await server.close()}
