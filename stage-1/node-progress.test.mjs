import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'
import {join} from 'node:path'
import {dataRoot,fakeGateway,sampleImage} from './fixtures.mjs'
import {startDevServer} from './dev.mjs'

// 目标行为：A 的生成被挂起时，刷新后仍可提交 B（渠道本来就允许 2 并发），
// B 立即执行并完成；未提交草稿 C 不被清除；两单各自复用参考、互不重复提交。
const root=await dataRoot()
const hold=Promise.withResolvers()
let held=0
const {adapter,observations}=fakeGateway({beforeSubmit:async()=>{
  held+=1
  if(held===1)await hold.promise
}})
const server=await startDevServer({port:0,dataRoot:root,configFile:join(root,'config.local.json'),adapter,local:[]})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1350,height:860}})
  const errors=[]
  page.on('pageerror',err=>errors.push(err.message))
  page.setDefaultTimeout(9000)
  await page.goto(server.url)
  const prompt=page.getByLabel('创意描述')
  const refs=page.locator('.q-refs img')
  const submit=page.locator('.quickdock .create-now')
  const modal=page.getByRole('dialog',{name:'确认渠道生成'})
  const jobs=page.locator('.node-job')
  const reuse=page.locator('.reuse-image')
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  // 不做定时等待：直接等输入框内容变成目标值（穿透 shadow DOM）。
  const waitValue=value=>prompt.evaluate((el,target)=>new Promise(resolve=>{
    const check=()=>el.value===target?resolve():setTimeout(check,40)
    check()
  }),value)
  const upload=async name=>{
    await page.getByRole('button',{name:'添加参考图'}).waitFor()
    await page.getByLabel('选择多张参考图').setInputFiles({name,mimeType:'image/png',buffer:await sampleImage()})
    await refs.first().waitFor()
    return refs.first().getAttribute('src')
  }

  // 取消提交：文案与参考保留，不产生请求
  await prompt.fill('fixture A')
  const first=await upload('a.png')
  await submit.click()
  await click('取消')
  assert.equal(await prompt.inputValue(),'fixture A')
  assert.equal(await refs.first().getAttribute('src'),first)
  assert.equal(observations.image,0)
  assert.equal(await page.locator('.media-node').count(),0)

  // 提交 A：网关挂起首次图片调用，A 停在生成中
  await submit.click()
  const acceptedA=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/confirm'))
  await click('确认提交')
  await modal.waitFor({state:'detached'})
  assert.equal((await acceptedA).status(),202)
  await jobs.first().locator('[role=progressbar]').waitFor()
  assert.equal(await prompt.inputValue(),'')
  assert.equal(await refs.count(),0)
  assert.equal(observations.image,1)

  // A 未返回时刷新，再提交 B（第二个并发槽）
  await page.reload()
  await jobs.first().locator('[role=progressbar]').waitFor()
  await prompt.fill('fixture B')
  const second=await upload('b.png')
  assert.notEqual(first,second)
  assert.equal(await submit.isDisabled(),false,'A 未完成时应允许提交 B')
  await submit.click()
  const acceptedB=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/confirm'))
  await click('确认提交')
  assert.equal((await acceptedB).status(),202)
  await modal.waitFor({state:'detached'})
  // 先等页面受理并清空输入，再写未提交草稿 C
  await jobs.nth(1).waitFor()
  await waitValue('')
  await prompt.fill('未提交草稿 C')

  // B 立即执行并完成：出现第一张可复用结果，此时 A 仍在生成，image 应为 2
  await reuse.first().waitFor()
  assert.equal(observations.image,2,'B 与 A 应同时执行')
  assert.ok(await jobs.locator('[role=progressbar]').count()>=1,'A 应仍在生成')
  assert.equal(await prompt.inputValue(),'未提交草稿 C','B 完成不应清除草稿 C')

  // 释放 A，等待两单都完成
  hold.resolve()
  await reuse.nth(1).waitFor()
  assert.equal(await prompt.inputValue(),'未提交草稿 C','A 完成也不应清除草稿 C')

  // 复用配对：按内容匹配，不依赖 DOM 顺序
  await prompt.fill('')
  const count=await reuse.count()
  assert.ok(count>=2,'应有两个可复用结果')
  const pairs=[]
  for(let i=0;i<count;i+=1){
    await reuse.nth(i).click()
    pairs.push([await prompt.inputValue(),await refs.first().getAttribute('src')])
    assert.equal(await modal.count(),0)
  }
  assert.ok(pairs.some(([title,src])=>title==='fixture A'&&src===first),'A 应复用自身参考')
  assert.ok(pairs.some(([title,src])=>title==='fixture B'&&src===second),'B 应复用自身参考')
  assert.equal(new Set(pairs.map(([title])=>title)).size,2,'两单快照应相互独立')

  // 防重复：两单各只调用一次生成，复用不触发新请求
  assert.equal(observations.image,2)
  assert.equal(observations.imageReferences.length,2,'只应有两次生成请求')
  assert.deepEqual(observations.imageReferences,[1,1],'每次生成只带自己的参考图')
  assert.deepEqual(errors,[])
  console.log('PASS 2 concurrent slots, refresh resume, draft kept, independent reuse, no duplicates')
}finally{hold.resolve();await browser.close();await server.close()}
