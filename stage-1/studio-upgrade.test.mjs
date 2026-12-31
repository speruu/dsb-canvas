import assert from 'node:assert/strict'
import { writeFile,readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright-core'
import { startDevServer } from './dev.mjs'
import { dataRoot,fixtureChannel,sampleImage } from './fixtures.mjs'
import { createProvider } from './provider.mjs'
import { parseChannel } from './channel.mjs'
import { native } from './capabilities.mjs'
import { readCatalog } from './catalog.mjs'
import { createProjectCatalog } from './store.mjs'

const root=await dataRoot(), file=join(root,'config.local.json')
const catalog=createProjectCatalog(root)
await assert.rejects(catalog.change({action:'trash',projectKey:'default'}),{status:409})
const created=await catalog.change({action:'new'})
const projectKey=created.project.key
await catalog.change({action:'rename',projectKey,name:'测试场景'})
const before=await readFile(join(created.project.folder,'document.json'))
const moved=await catalog.change({action:'trash',projectKey})
assert.equal(moved.project.key,'default')
await assert.rejects(catalog.open(projectKey),{status:409})
const restored=await createProjectCatalog(root).change({action:'restore',projectKey})
assert.equal(restored.project.projects[1].name,'测试场景')
assert.deepEqual(before,await readFile(join(created.project.folder,'document.json')))
const lookup=async(outputs,method='POST')=>readCatalog(fixtureChannel.baseUrl,randomUUID(),'picture',async()=>Response.json({
  model:'picture',data:[{method,endpoint:'/v1beta/models/{model}:generateContent'}]}),{id:'picture',outputs})
assert.equal((await lookup(['image']))[0].native,native.image)
assert.deepEqual((await lookup(['text']))[0].kinds,[])
assert.deepEqual((await lookup(['image'],'GET'))[0].kinds,[])
const channel={...fixtureChannel,credentialEnv:'DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase(),imageFormat:'standard',models:{
  image:[{id:'picture',endpoint:native.image,cnyPerUnit:1}],
  video:[{id:'movie',endpoint:native.video,cnyPerUnit:1}]}}
const bytes=await sampleImage(),references=[{bytes,mediaType:'image/png'},{bytes,mediaType:'image/png'}]
const calls=[]
const adapter=createProvider({channel:parseChannel(channel),readCredential:()=>randomUUID(),fetchImpl:async(url,init)=>{
  const body=JSON.parse(init.body)
  calls.push({path:url.pathname,body})
  assert.equal(init.redirect,'error')
  return Response.json(body.contents?{candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:bytes.toString('base64')}}]}}]}:{id:'receipt'})
}})
const photo=await adapter.submitImage({model:'picture',prompt:'fixture',references,size:'1536x1024'})
assert.deepEqual(photo.media[0].bytes,bytes)
assert.equal(calls[0].path,'/v1beta/models/picture:generateContent')
assert.equal(calls[0].body.contents[0].parts.length,3)
assert.equal(calls[0].body.contents[0].parts[0].text,'fixture')
assert.ok(!('watermark' in calls[0].body))
assert.equal(calls[0].body.generationConfig.imageConfig.aspectRatio,'3:2')
const video={model:'movie',prompt:'fixture',avoidMarks:true,references,referenceMode:'pair',duration:5,aspectRatio:'16:9',resolution:'720p'}
await adapter.submitVideo(video)
assert.equal(calls[1].body.watermark,false)
assert.equal(calls[1].path,'/v1/content_generation/tasks')
assert.deepEqual(calls[1].body.content.slice(1).map(r=>r.role),['first_frame','last_frame'])
await adapter.submitVideo({...video,referenceMode:'multi'})
assert.deepEqual(calls[2].body.content.slice(1).map(r=>r.role),['reference_image','reference_image'])
await assert.rejects(adapter.submitVideo({...video,references:references.slice(1)}))
assert.equal(calls.length,3)
console.log('PASS recycle, restore, full data, native endpoint proofs and ordered payloads')
await writeFile(file,JSON.stringify(channel))
process.env[channel.credentialEnv]=randomUUID()
const browser=await chromium.launch({channel:'chrome',headless:true})
const server=await startDevServer({port:0,dataRoot:root,configFile:file,local:[]})
try{
  const page=await browser.newPage({viewport:{width:1250,height:850}})
  page.setDefaultTimeout(4500)
  const errors=[]
  page.on('pageerror',e=>{console.log(e.message);errors.push(e.message)})
  await page.goto(server.url)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  await page.locator('.quickdock').waitFor()
  for(const width of [390,650,1180]){
    await page.setViewportSize({width,height:810})
    await page.waitForTimeout(150)
    for(const selector of ['.quickdock','.topbar','.q-tabs']){
      assert.ok(await page.locator(selector).evaluate(e=>e.scrollWidth<=e.clientWidth+1),selector+' overflow '+width)
    }
  }
  assert.ok(await page.locator('.canvas').evaluate(e=>{const r=e.getBoundingClientRect()
    return e.getRootNode().elementFromPoint(r.x+34,r.bottom-60).closest('.react-flow')!==null}))
  const description=page.getByLabel('创意描述')
  assert.ok(await description.evaluate(e=>e.clientHeight>=6*parseFloat(getComputedStyle(e).lineHeight)))
  const initialHeight=(await description.boundingBox()).height
  const copy='段落内容\n'.repeat(12)
  await description.fill(copy)
  await click('展开文案')
  assert.ok((await description.boundingBox()).height>initialHeight)
  await description.press('Escape')
  assert.equal(await description.inputValue(),copy)
  await description.fill('')
  await click('收起创作栏')
  await click('展开创作栏')
  await click('提示词灵感')
  await page.getByText('无缝贴图',{exact:true}).click()
  assert.match(await page.getByLabel('创意描述').inputValue(),/四边/)
  await click('视频')
  assert.equal(await page.getByLabel('创意描述').inputValue(),'')
  await click('首尾帧')
  await page.getByLabel('选择多张参考图').setInputFiles(['start','end'].map(name=>({name:name+'.png',mimeType:'image/png',buffer:bytes})))
  await click('互换首尾')
  const ordered=await page.locator('.q-refs img').evaluateAll(items=>items.map(x=>x.src))
  assert.equal(ordered.length,2)
  await page.reload()
  await page.locator('.q-refs img').nth(1).waitFor()
  assert.deepEqual(await page.locator('.q-refs img').evaluateAll(items=>items.map(x=>x.src)),ordered)
  assert.equal(await page.getByRole('button',{name:'首尾帧',exact:true}).getAttribute('aria-pressed'),'true')
  await page.getByLabel('创意描述').fill('fixture')
  await page.locator('.quickdock .create-now').click()
  await page.getByText(/首尾帧 × 2/).waitFor()
  await click('取消')
  await page.locator('.project-select').click()
  await click('新建空白项目')
  await page.locator(".notice").filter({hasText:"已新建空白项目"}).waitFor()
  await page.locator('.project-select').click()
  await click('重命名 项目 3')
  await page.getByLabel('项目名称').fill('新样片')
  await page.locator('.project-line form button[type=submit]').click()
  await page.locator('.project-select').getByText('新样片').click()
  await click('移至回收站 新样片')
  await click('确认移入')
  await page.locator(".notice").filter({hasText:"已移至回收站"}).waitFor()
  await page.locator('.project-select').click()
  await click('回收站 1')
  await click('恢复')
  await page.locator('.notice').filter({hasText:'项目已恢复'}).waitFor()
  await page.locator('.project-select').click()
  await page.locator('.project-line').getByText('新样片',{exact:true}).click()
  await page.locator('.project-select').getByText('新样片',{exact:true}).waitFor()
  await page.getByText('想创作什么？').waitFor()
  await click('工作流')
  await page.locator('.quickdock').waitFor({state:'detached'})
  assert.equal(await page.getByRole('button',{name:'工作流',exact:true}).getAttribute('aria-pressed'),'true')
  await page.getByRole('button',{name:'商品场景图',exact:true}).waitFor()
  await click('商品场景图')
  await page.locator('.react-flow__edge').nth(1).waitFor({state:'attached'})
  assert.equal(await page.locator('.react-flow__node').count(),3)
  assert.deepEqual(errors,[])
  console.log('PASS interactive dock, frames, cancel, rename, bin, restore, template nodes and edges')
}finally{await browser.close();await server.close();delete process.env[channel.credentialEnv]}

{
  const id='movie-task'
  const mp4=await readFile(new URL('./fixtures/synthetic-clip.mp4',import.meta.url))
  let address='/result.mp4',pending=true,downloads=0
  const provider=createProvider({channel:parseChannel(channel),readCredential:()=>String(42),fetchImpl:async(url,init)=>{
    if(url.pathname.endsWith('/content_generation/tasks/'+id)){
      assert.ok(init.headers.authorization)
      return Response.json({id,status:pending?'running':'succeeded',content:{video_url:address}})
    }
    assert.equal(url.pathname,'/result.mp4')
    assert.equal(init.headers.authorization,undefined)
    downloads++
    return new Response(mp4,{headers:{'content-type':'video/mp4'}})
  }})
  assert.equal(await provider.status(id,true),'pending')
  await assert.rejects(provider.content(id,'video',0,true),{status:409})
  pending=false
  assert.equal(await provider.status(id,true),'ready')
  assert.deepEqual((await provider.content(id,'video',0,true)).bytes,mp4)
  address='https://external.example.test/video.mp4'
  await assert.rejects(provider.content(id,'video',0,true))
  assert.equal(downloads,1)
  console.log('PASS native video task route, progress and credential-free same-origin collection')
}
