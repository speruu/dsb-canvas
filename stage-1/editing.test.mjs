import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { join } from 'node:path'
import { dataRoot, fixtureChannel, sampleImage } from './fixtures.mjs'
import { startDevServer } from './dev.mjs'
import { parseChannel } from './channel.mjs'
import { readCatalog } from './catalog.mjs'
import { createProvider } from './provider.mjs'
import { controlsFor, native, fitParams, videoProblem, imageProblem } from './capabilities.mjs'
import { layoutRoots, arrangeBoxes, resizeCrop, preset, transformEdit, snapPositions } from './geometry.mjs'
import { funding } from './budget.mjs'
import { newNode, withEdge } from './model.mjs'
import { build } from 'esbuild'

const endpoint={method:'POST',endpoint:'/v1/video/generations',request_schema:{properties:{
  duration:{enum:[3,6,10,18]},resolution:{enum:['720p','unknown']},aspect_ratio:{enum:['9:16']}
}}}
const lookup=async()=>Response.json({data:[{id:'clip',endpoints:[endpoint]}]})
const [info]=await readCatalog(fixtureChannel.baseUrl,'',null,lookup)
assert.deepEqual(info.limits,{duration:[3,6,10,18],resolution:['720p'],aspectRatio:['9:16']})
const movie={id:info.id,limits:info.limits,endpoint:'video/generations',cnyPerUnit:1}
const image={id:'picture',endpoint:native.image,cnyPerUnit:1}
const channel=parseChannel({...fixtureChannel,models:{image:[image],video:[movie]}})
const bytes=await sampleImage(),calls=[]
const adapter=createProvider({channel,readCredential:()=>String(17),fetchImpl:async(url,init)=>{
  const body=JSON.parse(init.body)
  calls.push(body)
  return Response.json({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:bytes.toString('base64')}}]}}]})
}})
const ratios=controlsFor('image',adapter.models.image[0]).size
assert.equal(ratios[0],'auto')
assert.equal(ratios.slice(1).length,10)
assert.ok(imageProblem({}, {size:'4:5'},0))
assert.ok(videoProblem(movie,{duration:5,resolution:'720p',aspectRatio:'9:16'},0))
const valid=fitParams('video',movie,{duration:5,resolution:'480p',aspectRatio:'1:1'})
assert.deepEqual(valid,{duration:6,resolution:'720p',aspectRatio:'9:16'})
await assert.rejects(adapter.submitVideo({...valid,model:'clip',duration:15}),{status:400})
assert.equal(calls.length,0)
await adapter.submitImage({model:'picture',prompt:'demo',size:'4:5'})
assert.equal(calls[0].generationConfig.imageConfig.aspectRatio,'4:5')
await adapter.submitImage({model:'picture',prompt:'demo',size:'auto',references:[{mediaType:'image/png',bytes}]})
assert.equal(calls.pop().generationConfig.imageConfig,undefined)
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

const shape=(id,x,y,width=100,height=60)=>({id,x,y,width,height})
const set=[shape('a',0,0),shape('b',135,20,50,80),shape('c',300,10,120,40)]
assert.deepEqual(arrangeBoxes(set,'spaceX').get('b'),{x:175,y:20})
for(const [action,x,y] of [['left',0,20],['right',370,20],['centerX',185,20],['top',135,0],['centerY',135,10],['bottom',135,20]]){
  assert.deepEqual(arrangeBoxes(set,action).get('b'),{x,y})
}
const grid=arrangeBoxes(set,'grid',{columns:2,gap:12})
assert.deepEqual([...grid.values()],[{x:0,y:0},{x:132,y:0},{x:0,y:92}])
assert.deepEqual(arrangeBoxes(set.map(n=>({...n,...grid.get(n.id)})),'grid',{columns:2,gap:12}),grid)
assert.equal(arrangeBoxes(set,'grid',{columns:0}),null)
assert.equal(arrangeBoxes(set.slice(0,2),'spaceX'),null)
const stack=[shape('a',0,0),shape('b',0,2),shape('c',0,16)]
assert.equal(arrangeBoxes(stack,'spaceY').get('c').y,168)
const groupNodes=[...set,{id:'inside',parentId:'a'}]
assert.deepEqual(layoutRoots(groupNodes,new Set(['a','inside','b'])),set.slice(0,2))
const spaced=[shape('a',0,0),shape('b',140,0),shape('c',280,0)]
for(const [id,x] of [['a',0],['b',140],['c',280]]){
  const result=snapPositions(spaced,new Map([[id,{x:x+2,y:1}]]),{x:10,y:10,zoom:2},screen)
  assert.deepEqual(result.positions.get(id),{x,y:0})
  assert.equal(result.guides.find(g=>g.axis==='x').gap,40)
}
const rotated=spaced.map(n=>shape(n.id,n.y,n.x,n.height,n.width))
const vertical=y=>snapPositions(rotated,new Map([['b',{x:12,y}]]),{x:0,y:0,zoom:1},{...screen,height:500})
assert.equal(vertical(137).positions.get('b').y,140)
assert.equal(vertical(147),null)
console.log('PASS alignment, layout order, equal margins, group boundaries and scaled snap distance')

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
  assert.deepEqual(await page.getByLabel('快捷秒数').locator('option').allTextContents(),['3','6','10','18'])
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
  const hint=page.locator('.snap-hint')
  await hint.waitFor()
  assert.match(await hint.textContent(),/按住 Alt 临时取消吸附/)
  assert.equal(await hint.evaluate(e=>getComputedStyle(e).pointerEvents),'none')
  await page.keyboard.down('Alt')
  await hint.waitFor({state:'detached'})
  assert.equal(await page.locator('.snap-guide').count(),0)
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)>1)
  await page.keyboard.up('Alt')
  await hint.waitFor()
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)<1)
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
  assert.equal(await cards.count(),3)
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)<1)
  assert.ok(Math.abs((await cards.last().boundingBox()).y-firstCard.y)>1)
  await button('撤销操作').click()
  assert.equal(await cards.count(),2)
  await page.mouse.move(sx+64,firstCard.y+18)
  await page.mouse.down()
  await page.mouse.move(sx+88,firstCard.y+43,{steps:6})
  await page.mouse.up()
  assert.ok(Math.abs((await cards.nth(1).boundingBox()).y-firstCard.y)>1)
  assert.equal(await hint.count(),0)
  const selectPair=async()=>{
    await cards.first().locator('header').click()
    await cards.nth(1).locator('header').click({modifiers:['Shift']})
    await button('排版').waitFor()
  }
  await selectPair()
  await button('排版').click()
  await button('顶对齐').click()
  const yDiff=async()=>Math.abs((await cards.nth(1).boundingBox()).y-(await cards.first().boundingBox()).y)
  assert.ok(await yDiff()<1)
  await button('撤销操作').click()
  assert.ok(await yDiff()>1)
  await selectPair()
  await button('一键整理').click()
  assert.ok(await yDiff()<1)
  await button('排版').click()
  await page.getByLabel('列数',{exact:true}).fill('1')
  await page.getByLabel('间距',{exact:true}).fill('36')
  await button('应用网格').click()
  const gridState=await cards.evaluateAll(elements=>{
    const [a,b]=elements.map(el=>el.getBoundingClientRect())
    const scale=a.width/elements[0].offsetWidth
    return [Math.abs(a.x-b.x), (b.top-a.bottom)/scale]
  })
  assert.ok(gridState[0]<1&&Math.abs(gridState[1]-36)<1,JSON.stringify(gridState))
  await page.setViewportSize({width:440,height:740})
  await button('排版').click()
  const panel=page.locator('.arrange-panel')
  const panelRect=await panel.boundingBox()
  assert.ok(panelRect.x>=0&&panelRect.x+panelRect.width<=440&&panelRect.y>=56,JSON.stringify(panelRect))
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
  await page.setViewportSize({width:1260,height:860})
  const viewportTransform=()=>page.locator('.react-flow__viewport').evaluate(el=>el.style.transform)
  await button('显示全部节点').click()
  const fitted=await viewportTransform()
  await button('聚焦选区').click()
  await button('编组').click()
  await page.locator('.group-box').waitFor()
  await button('解组').click()
  await page.locator('.group-box').waitFor({state:'detached'})
  assert.equal(await page.locator('.arrange-bar').count(),0)
  await button('显示全部节点').click()
  await cards.first().locator('header').click()
  await button('聚焦选区').focus()
  await page.keyboard.press('Shift+Digit2')
  assert.notEqual(await viewportTransform(),fitted)
  await page.keyboard.press('Shift+Digit1')
  // Group borders can shift the fitted frame by one CSS pixel across Chrome builds.
  const matrix=s=>s.match(/-?[\d.]+/g).map(Number)
  const actual=matrix(await viewportTransform()),expected=matrix(fitted)
  assert.equal(actual.length,3)
  assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<=(i===2?0.00001:1.01)))
  console.log('PASS Alt during stationary drag, selection layout, undo, grid and grouping')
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
    const grid=page.locator('.creator-picker .asset-browser')
    await grid.getByText('全部',{exact:true}).click()
    await grid.locator('.asset-thumb').nth(index-1).click()
    await grid.getByRole('button',{name:'用作参考图 · 1'}).click()
    // Reference preparation is async. Closing the picker commits the new chips.
    await grid.waitFor({state:'detached'})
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
  // Reuse one host shadow across mounts on a blank page: no app CSP, no app globals.
  const surfaceProbe=await build({stdin:{contents:`import {mountStudio} from './mount.jsx'
const host=document.createElement('div')
host.style.cssText='width:600px;height:400px'
document.body.append(host)
const shadow=host.attachShadow({mode:'open'})
const first=new CSSStyleSheet(),second=new CSSStyleSheet()
first.replaceSync('.host-first{color:red}');second.replaceSync('.host-second{color:blue}')
shadow.adoptedStyleSheets=[first,second]
const marks=()=>[...shadow.adoptedStyleSheets].map(item=>item===first?'first':item===second?'second':'canvas')
const state=()=>({boxes:shadow.children.length,marks:marks()})
const out={}
let release=mountStudio(host,{desktop:false})
out.mount1=state()
release()
out.unmount1=state()
release=mountStudio(host,{desktop:false})
out.mount2=state()
release()
out.unmount2=state()
window.__surfaceProbe=out
`,resolveDir:import.meta.dirname},bundle:true,write:false,format:'iife',jsx:'automatic',loader:{'.css':'text'},minify:true})
  const probePage=await browser.newPage()
  try{
    await probePage.evaluate(surfaceProbe.outputFiles[0].text)
    const surface=await probePage.evaluate(()=>window.__surfaceProbe)
    assert.deepEqual(surface.mount1,{boxes:1,marks:['first','second','canvas']})
    assert.deepEqual(surface.unmount1,{boxes:0,marks:['first','second']})
    assert.deepEqual(surface.mount2,{boxes:1,marks:['first','second','canvas']})
    assert.deepEqual(surface.unmount2,{boxes:0,marks:['first','second']})
  }finally{await probePage.close()}
  console.log('PASS host shadow styles preserved across remount and cleanup without stacking')
}finally{await browser.close();await server.close()}
