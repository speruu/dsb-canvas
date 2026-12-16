import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { dataRoot, fixtureChannel, sampleImage } from './fixtures.mjs'
import { startDevServer } from './dev.mjs'
import { parseChannel } from './channel.mjs'
import { readCatalog } from './catalog.mjs'
import { createProvider } from './provider.mjs'
import { controlsFor, native, fitParams, videoProblem, imageProblem } from './capabilities.mjs'
import { resizeCrop, preset, transformEdit, snapPositions } from './geometry.mjs'
import { funding } from './budget.mjs'
import { newNode, withEdge } from './model.mjs'

const endpoint={method:'POST',endpoint:'/v1/video/generations',request_schema:{properties:{
  duration:{enum:[3,6,10,18]},resolution:{enum:['720p','unknown']},aspect_ratio:{enum:['9:16']}
}}}
const lookup=async()=>Response.json({data:[{id:'clip',endpoints:[endpoint]}]})
const [info]=await readCatalog(fixtureChannel.baseUrl,'',null,lookup)
assert.deepEqual(info.limits,{duration:[6,10],resolution:['720p'],aspectRatio:['9:16']})
const movie={id:info.id,limits:info.limits,endpoint:'video/generations',cnyPerUnit:1}
const image={id:'picture',endpoint:native.image,cnyPerUnit:1}
const channel=parseChannel({...fixtureChannel,models:{image:[image],video:[movie]}})
const bytes=await sampleImage(),calls=[]
const adapter=createProvider({channel,readCredential:()=>String(17),fetchImpl:async(url,init)=>{
  const body=JSON.parse(init.body)
  calls.push(body)
  return Response.json({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:bytes.toString('base64')}}]}}]})
}})
assert.equal(controlsFor('image',adapter.models.image[0]).size.length,10)
assert.ok(imageProblem({}, {size:'4:5'},0))
assert.ok(videoProblem(movie,{duration:5,resolution:'720p',aspectRatio:'9:16'},0))
const valid=fitParams('video',movie,{duration:5,resolution:'480p',aspectRatio:'1:1'})
assert.deepEqual(valid,{duration:6,resolution:'720p',aspectRatio:'9:16'})
await assert.rejects(adapter.submitVideo({...valid,model:'clip',duration:15}),{status:400})
assert.equal(calls.length,0)
await adapter.submitImage({model:'picture',prompt:'demo',size:'4:5'})
assert.equal(calls[0].generationConfig.imageConfig.aspectRatio,'4:5')
const v=newNode('video',{x:0,y:0}),a=newNode('import',{x:0,y:0})
v.params=valid
const graph=withEdge({nodes:[v,a],edges:[]},{nodeId:a.id,portId:'media'},{nodeId:v.id,portId:'reference'})
const budget={available:true,concurrency:1,maxRunCny:null}
assert.ok(funding(graph,{...budget,models:adapter.models}).issue)
assert.equal(funding(graph,{...budget,models:{video:[{...movie,native:true}]}}).budget.totalCents,600)

const bounds={w:120,h:80}
const box=preset(bounds,'1:1')
assert.deepEqual(box,{x:20,y:0,w:80,h:80})
assert.deepEqual(resizeCrop(box,{x:20,y:0},{x:40,y:20},'nw',bounds,'1:1'),{x:40,y:20,w:60,h:60})
const source={width:120,height:80}
const initial={box,turns:0,flipX:false,flipY:false,ratio:'1:1'}
assert.deepEqual(['x','right','y','left'].reduce((e,op)=>transformEdit(e,op,source),initial),initial)
const nodes=[{id:1,x:0,y:0,width:100,height:50},{id:2,x:105,y:43,width:100,height:50}]
const positions=new Map([[1,{x:8,y:45}]])
const screen={x:0,y:0,width:500,height:300}
const snap=zoom=>snapPositions(nodes,positions,{zoom,x:0,y:0},screen)
assert.deepEqual(snap(1).positions.get(1),{x:5,y:43})
assert.equal(snap(3),null)
console.log('PASS model-specific schemas, aspect ratio transport, workflow first frame, crop and zoom-aware guides')

// Synthetic field capabilities exercise the controls without a vendor catalog.
adapter.models.image.push({id:'single',field:{sizes:['2K','1K'],maxRefs:10,maxCount:1},cnyPerUnit:1})
const root=await dataRoot()
const server=await startDevServer({port:0,dataRoot:root,configFile:join(root,'config.local.json'),local:[],adapter})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1260,height:860}})
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(server.url)
  const button=name=>page.getByRole('button',{name,exact:true})
  const prompt=page.getByLabel('创意描述')
  const cards=page.locator('.media-node')
  await page.getByLabel('快捷比例').selectOption('4:5')
  assert.match(await page.getByLabel('图片来源').locator('option:checked').innerText(),/按张付费/)
  await page.getByLabel('快捷模型').selectOption('single')
  const limit=page.locator('.quickdock .output-limit')
  assert.match(await limit.innerText(),/最多参考 10 张/)
  const labelRect=await limit.boundingBox(),sizeRect=await page.getByLabel('快捷尺寸').boundingBox()
  assert.ok(Math.abs(labelRect.y+labelRect.height/2-sizeRect.y-sizeRect.height/2)<1)
  assert.equal(await page.getByLabel('快捷张数').count(),0)
  assert.equal(await page.getByLabel('快捷尺寸').inputValue(),'2K')
  await page.getByLabel('快捷模型').selectOption('picture')
  await button('视频').click()
  assert.deepEqual(await page.getByLabel('快捷秒数').locator('option').allTextContents(),['6','10'])
  await button('图片').click()
  const raw=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=120;c.height=80
    const ctx=c.getContext('2d')
    for(const [i,color] of ['#ff0000','#00ff00','#0000ff','#ffff00'].entries()){
      ctx.fillStyle=color;ctx.fillRect(i%2*60,Math.floor(i/2)*40,60,40)
    }
    return c.toDataURL().split(',')[1]
  })
  await page.getByLabel('选择素材文件').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:Buffer.from(raw,'base64')})
  await cards.first().locator('header').click()
  await button('编辑图片').click()
  await page.locator('.crop-photo').waitFor()
  await page.getByLabel('裁切比例').selectOption('1:1')
  await button('右转 90°').click()
  await button('水平翻转').click()
  await button('另存到画布').click()
  await cards.nth(1).waitFor()
  const pixels=await cards.nth(1).locator('img').evaluate(async img=>{
    await img.decode()
    const c=document.createElement('canvas')
    const ctx=c.getContext('2d')
    ctx.drawImage(img,0,0)
    return [img.naturalWidth,img.naturalHeight,...[[8,8],[70,8],[8,70],[70,70]].map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3))]
  })
  assert.deepEqual(pixels,[80,80,[255,0,0],[0,0,255],[0,255,0],[255,255,0]])
  assert.equal(await cards.first().locator('img').evaluate(img=>img.naturalWidth),120)
  await button('撤销操作').click()
  assert.equal(await cards.count(),1)
  await button('重做操作').click()
  await cards.nth(1).waitFor()
  const firstCard=await cards.first().boundingBox()
  const secondCard=await cards.nth(1).boundingBox()
  const sx=secondCard.x+40,sy=secondCard.y+18
  await page.mouse.move(sx,sy)
  await page.mouse.down()
  await page.mouse.move(sx+64,firstCard.y+21,{steps:8})
  await page.locator('.snap-guide.axis-y').waitFor()
  await page.mouse.up()
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)<1)
  assert.equal(await page.locator('.snap-guide').count(),0)
  await page.keyboard.down('Alt')
  await page.mouse.move(sx+64,firstCard.y+18)
  await page.mouse.down()
  await page.mouse.move(sx+88,firstCard.y+21,{steps:6})
  assert.equal(await page.locator('.snap-guide').count(),0)
  await page.mouse.up()
  await page.keyboard.up('Alt')
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)>1)
  await prompt.fill('保留这段文案')
  const field=await prompt.boundingBox()
  await page.mouse.move(680,285)
  await page.mouse.down()
  await page.mouse.move(field.x+76,field.y+40,{steps:12})
  assert.equal(await prompt.evaluate(e=>getComputedStyle(e).pointerEvents),'none')
  await page.mouse.up()
  assert.equal(await prompt.evaluate(e=>e.selectionEnd-e.selectionStart),0)
  assert.notEqual(await prompt.evaluate(e=>getComputedStyle(e).pointerEvents),'none')
  await prompt.selectText()
  assert.equal(await prompt.evaluate(e=>e.selectionEnd-e.selectionStart),6)
  await button('工作流').click()
  await page.locator('.react-flow__pane').click({position:{x:550,y:220}})
  await button('展开创作输入条').click()
  const choose=async index=>{
    await button('+ 参考').click()
    await page.locator('.creator-picker>button').nth(index).click()
  }
  await choose(1)
  await choose(2)
  assert.equal(await page.locator('.ref-chips .reference-chip').count(),2)
  await button('移除参考 1').click()
  assert.equal(await page.locator('.ref-chips .reference-chip').count(),1)
  await button('移除参考').click()
  await button('视频').click()
  assert.equal(await page.getByLabel('创作条秒数').inputValue(),'6')
  assert.deepEqual(errors,[])
  assert.equal(calls.length,1)
  console.log('PASS local image pixel output, preserved source, undo/redo, pointer isolation and native controls')
}finally{await browser.close();await server.close()}
