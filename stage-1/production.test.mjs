import assert from 'node:assert/strict'
import { readFile,readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { dataRoot,fixtureChannel,sampleImage } from './fixtures.mjs'
import { startDevServer } from './dev.mjs'
import { createStudioRoutes } from './http.mjs'
import { parseChannel } from './channel.mjs'
import { createProvider } from './provider.mjs'
import { readCatalog } from './catalog.mjs'
import { ability,editEvidence,imageProblem } from './capabilities.mjs'
import { hostAgents } from './host-agents.mjs'
import { validSheets,newSheet } from './sheets.mjs'
import { validateMask } from './mask.mjs'

const listing=await hostAgents(async (path,init)=>{
  assert.equal(path,'/api/bot')
  assert.deepEqual(JSON.parse(init.body),{endpoint:'local-agents',payload:{}})
  return Response.json({ok:true,value:{
    detected:[{name:'Codex',route:'local-codex-cli',signedIn:true,path:'private',quota:'private'}],
    profiles:[{baseRoute:'local-codex-cli',signedIn:false,name:'private',configDir:'private'}],
    custom:[{command:'private',env:'private'}]}})
})
assert.equal(listing.items.length,2)
assert.ok(!JSON.stringify(listing).includes('private'))
assert.equal(listing.items[1].state,'未登录')
await assert.rejects(hostAgents(async()=>Response.json({ok:false})))
assert.equal(ability('image',{available:false,maxRefs:5}).maxRefs,0)
assert.equal(ability('image',{bridge:true,available:true,maxRefs:0}).billing,'桥接服务计费')
assert.equal(validSheets([{...newSheet(),width:-2}],[]),false)
assert.equal(validSheets([{...newSheet(),unknown:'extra'}],[]),false)
const imageUrl={type:'object',properties:{image_url:{type:'string'}}}
const properties={model:{},prompt:{},size:{enum:['1024x1024']},mask:imageUrl,images:{type:'array',items:imageUrl,maxItems:3}}
const route={method:'POST',endpoint:'/v1/images/edits',requestBody:{content:{'application/json':{schema:{properties}}}}}
const records=[{method:'POST',endpoint:'/v1/images/generations'},route]
const [verified]=await readCatalog(fixtureChannel.baseUrl,'','art',async()=>Response.json({model:'art',data:records}),{id:'art'})
assert.equal(verified.edit.mask,true)
assert.equal(verified.edit.maxRefs,3)
assert.equal(editEvidence([{...route,method:'GET'}],'art'),undefined)
assert.equal(editEvidence([{...route,model:'another'}],'art'),undefined)
assert.ok(imageProblem(verified,{size:'1024x1024'},4))
assert.ok(imageProblem(verified,{size:'1024x1024',count:2},1))
assert.ok(imageProblem({},{size:'1024x1024'},1,true))
const cfg=edit=>parseChannel({...fixtureChannel,imageFormat:'standard',models:{image:[{id:'art',endpoint:'images/generations',edit,cnyPerUnit:1}]}})
const root=await dataRoot(),calls=[],bytes=await sampleImage()
const adapter=createProvider({channel:cfg(verified.edit),readCredential:()=>String(42),fetchImpl:async(url,init)=>{
  if(init.method==='GET'){assert.equal(url.pathname,'/v1/models');return Response.json({data:[]})}
  calls.push({path:url.pathname,body:JSON.parse(init.body)})
  return Response.json({data:[{b64_json:bytes.toString('base64')}]})
}})
const server=await startDevServer({port:0,dataRoot:root,configFile:join(root,'config.local.json'),adapter,local:[]})
const browser=await chromium.launch({channel:'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1300,height:860}})
page.setDefaultTimeout(7000)
const button=name=>page.getByRole('button',{name,exact:true})
const field=name=>page.getByLabel(name,{exact:true})
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
try{
  await page.goto(server.url)
  const raw=await page.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=256;c.height=256
    const ctx=c.getContext('2d')
    ctx.fillStyle='#ea5533';ctx.fillRect(0,0,256,256)
    return c.toDataURL().split(',')[1]
  })
  const photo=name=>({name:name+'.png',mimeType:'image/png',buffer:Buffer.from(raw,'base64')})
  await field('选择素材文件').setInputFiles(photo('sample'))
  await page.locator('.media-node header').first().click()
  await button('画板排版').click()
  const sheet=page.locator('.sheet-editor')
  await sheet.waitFor()
  await sheet.locator('.sheet-stack button').first().click()
  await button('锁定').click()
  assert.ok(await button('移除').isDisabled())
  await button('＋ 文字').click()
  await field('文字内容').fill('新品')
  await field('文字对齐').selectOption('left')
  await field('字号').fill('80')
  await field('字号').blur()
  await button('复制画板').click()
  await field('画板名称').fill('场景图')
  await field('画板预设').selectOption('1')
  await button('复制画板').click()
  await field('画板名称').fill('详情页')
  await field('画板预设').selectOption('2')
  await button('保存画板').click()
  await sheet.getByText('画板与项目已保存').waitFor()
  await button('关闭').click()
  await page.reload()
  await button('画板排版').click()
  assert.equal(await field('切换画板').locator('option').count(),3)
  assert.match(await sheet.locator('.sheet-stack').innerText(),/锁定/)
  await button('批量导出 (3)').click()
  await sheet.getByText('已导出并校验 3 张 PNG').waitFor({timeout:16000})
  const files=(await readdir(join(root,'exports'))).sort()
  assert.equal(files.length,3)
  for(const [i,file] of files.entries()){
    const png=await readFile(join(root,'exports',file))
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[[2000,2000],[2000,1500],[1464,2400]][i])
    if(i===0){
      const verifier=await browser.newPage()
      const pixel=await verifier.evaluate(async b=>{
        const img=new Image();img.src='data:image/png;base64,'+b;await img.decode()
        const c=document.createElement('canvas'),ctx=c.getContext('2d')
        ctx.drawImage(img,900,900,1,1,0,0,1,1)
        return [...ctx.getImageData(0,0,1,1).data]
      },png.toString('base64'))
      await verifier.close()
      assert.deepEqual(pixel,[234,85,51,255])
    }
  }
  console.log('PASS three compositions, style, layer lock, reload, batch PNG dimensions and source pixels')
  await button('关闭').click()
  await field('选择多张参考图').setInputFiles([photo('first'),photo('second')])
  await field('创意描述').fill('把选区变成蓝色')
  assert.equal(await field('快捷张数').locator('option').count(),1)
  assert.equal(await field('快捷尺寸').locator('option').count(),1)
  await button('局部重绘').click()
  const maskCanvas=field('蒙版画笔')
  await maskCanvas.waitFor()
  await page.locator('.mask-stage img').evaluate(img=>img.decode())
  await button('使用蒙版').click()
  await page.getByText('请涂出要重绘的局部，保留部分原图').waitFor()
  await maskCanvas.click()
  await button('使用蒙版').click()
  await button('移除蒙版').waitFor()
  await page.locator('.create-now').click()
  assert.equal(await page.locator('.review-inputs img').count(),3)
  assert.equal(calls.length,0)
  await button('确认提交').click()
  await page.locator('.reuse-image img').waitFor({timeout:10000})
  assert.equal(calls.length,1)
  const [{path,body}]=calls
  assert.equal(path,'/v1/images/edits')
  assert.equal(body.images.length,2)
  const mask=Buffer.from(body.mask.image_url.split(',')[1],'base64')
  const reference={bytes:photo('first').buffer,mediaType:'image/png'}
  validateMask(reference.bytes,mask)
  assert.throws(()=>validateMask(bytes,mask))
  assert.throws(()=>validateMask(reference.bytes,reference.bytes))
  assert.throws(()=>validateMask(reference.bytes,mask.subarray(0,-9)))
  const multi=createProvider({channel:cfg({...verified.edit,wire:'multipart'}),readCredential:()=>String(42),fetchImpl:async(url,init)=>{
    assert.equal(init.body.getAll('image[]').length,2)
    assert.equal(init.body.get('mask').type,'image/png')
    assert.equal(init.headers['content-type'],undefined)
    return Response.json({data:[{b64_json:bytes.toString('base64')}]})
  }})
  await multi.submitImage({model:'art',prompt:'sample',size:'1024x1024',references:[reference,reference],mask})
  assert.deepEqual(errors,[])
  console.log('PASS read-only CLI, schema gating, brush, two references, mask payload and single confirmed mock call')
  const archive=await page.request.get(new URL('/api/design-studio/export-project',server.url).href)
  assert.equal(archive.status(),200)
  const routes=await createStudioRoutes({dataRoot:await dataRoot(),local:[]})
  const route=routes.find(r=>r.path.endsWith('/import-project'))
  const result=await route.fetch(new Request('http://localhost'+route.path,{method:'POST',headers:{'content-type':'application/x-tar'},body:await archive.body()}))
  const doc=await result.json()
  assert.equal(result.status,201,doc.error)
  assert.equal(doc.graph.draft.sheets.length,3)
  assert.ok(doc.graph.draft.nodes.some(n=>n.creation?.maskId))
  console.log('PASS project archive with saved sheets and pinned mask')
}catch(e){
  console.log('UI',errors,(await page.locator('dialog[open],.notice').allInnerTexts()).map(t=>t.slice(-280)))
  throw e
}finally{await browser.close();await server.close()}
