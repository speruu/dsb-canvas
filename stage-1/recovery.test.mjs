import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright-core'
import {dataRoot,fixtureChannel,sampleImage} from './fixtures.mjs'
import {startDevServer} from './dev.mjs'
import {createProvider} from './provider.mjs'
import {parseChannel} from './channel.mjs'
import {imageField} from './capabilities.mjs'
import {readCatalog} from './catalog.mjs'
import {restore} from './draft.mjs'
import {createStudioRoutes} from './http.mjs'

const root=await dataRoot(), file=join(root,'config.local.json'), bytes=await sampleImage()
const first={mediaType:'image/png',bytes}
const other={...first,bytes:Buffer.concat([bytes,Buffer.of(1)])}
const name='fixture-picture'
const unknown={...fixtureChannel,imageFormat:'standard',models:{image:[{id:name,cnyPerUnit:1,endpoint:imageField}]}}
assert.equal(parseChannel(unknown).models.image[0].endpoint,undefined)
const found=await readCatalog(unknown.baseUrl,randomUUID(),name,async()=>Response.json({model:name,data:[
  {method:'POST',endpoint:'/v1/images/generations'}]}),{id:name,outputs:['image'],imageInput:true})
assert.equal(found[0].native,undefined)
const channel=parseChannel({...unknown,models:{image:[{id:name,cnyPerUnit:1,endpoint:'images/generations'}]}})
const calls=[]
// A synthetic verified host profile exercises the wire codec independently from vendor IDs.
for(const base of ['https://one.example.test/v1','https://two.example.test/edge/v1']){
  const adapter=createProvider({channel:{...channel,baseUrl:base,models:{...channel.models,image:unknown.models.image}},
    readCredential:()=>randomUUID(),fetchImpl:async(url,init)=>{
      assert.equal(url.href,base+'/images/generations')
      assert.equal(init.redirect,'error')
      const body=JSON.parse(init.body)
      calls.push(body)
      assert.equal(body.response_format,'b64_json')
      assert.equal(body.watermark,false)
      for(const k of ['n','input_references','contents','referenceMode','mask'])assert.ok(!(k in body))
      return Response.json({data:[{b64_json:bytes.toString('base64')}]})
    }})
  const input={model:name,prompt:'fixture',size:'2K',avoidMarks:true}
  const start=calls.length
  for(const references of [[],[first],[other,first],Array(14).fill(first)]){
    const res=await adapter.submitImage({...input,references})
    assert.deepEqual(res.media[0],first)
  }
  const uri=r=>'data:image/png;base64,'+r.bytes.toString('base64')
  assert.ok(!('image' in calls[start]))
  assert.equal(calls[start+1].image,uri(first))
  assert.deepEqual(calls[start+2].image,[uri(other),uri(first)])
  for(const extra of [{count:2},{size:'1024x1024'},{references:Array(15).fill(first)}])
    await assert.rejects(adapter.submitImage({...input,...extra}))
  assert.equal(calls.length,start+4)
}
console.log('PASS two channel origins, ordered image field, limits, isolated protocols')
const routes=await createStudioRoutes({dataRoot:root,configFile:file,local:[]})
async function call(suffix,body){
  const path='/api/design-studio'+suffix, route=routes.find(r=>r.path===path)
  const res=await route.fetch(new Request('https://fixture.test'+path,{method:body?'POST':'GET',
    headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
  assert.equal(res.status,200)
  return res.json()
}
const doc=await call(''), data={id:doc.project.id,key:doc.projectKey,stamp:1,schema:1,seq:0,
  prompts:{image:'a',video:'b'},tools:{line:'voice',choice:'local:missing',videoMode:'pair'},flow:false}
assert.equal((await call('/draft-save',data)).saved,true)
await call('/draft-save',{...data,stamp:3})
assert.equal((await call('/draft-save',{...data,stamp:2})).saved,false)
const recovered=restore(doc,{...data,confirmed:true,approval:{},operationId:randomUUID()})
assert.equal(recovered.tools.line,'voice')
assert.equal(recovered.tools.choice,'local:missing')
assert.ok(!('confirmed' in recovered||'approval' in recovered||'operationId' in recovered))
assert.equal(restore({...doc,projectKey:randomUUID()},data),null)
await writeFile(join(root,'studio-draft.json'),'{')
assert.equal((await call('/draft-read')).draft.stamp,1)
console.log('PASS project identity, older write rejected, backup recovery, stripped approval')
const credentialEnv='DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase()
process.env[credentialEnv]=randomUUID()
await writeFile(file,JSON.stringify({...fixtureChannel,credentialEnv,models:{...fixtureChannel.models,speech:[{id:'fixture-voice',endpoint:'audio/speech',cnyPerUnit:1}]}}))
const browser=await chromium.launch({channel:'chrome',headless:true})
const server=await startDevServer({port:0,dataRoot:root,configFile:file,local:[]})
try{
  const page=await browser.newPage()
  page.setDefaultTimeout(6000)
  const unexpected=[]
  page.on('pageerror',e=>unexpected.push(e.message))
  page.on('request',r=>{if(/\/(confirm|action|speech|local-image)$/.test(new URL(r.url()).pathname))unexpected.push('submit')})
  await page.goto(server.url)
  const prompt=page.getByLabel('创意描述')
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const source=page.getByLabel('图片来源')
  await source.waitFor()
  assert.equal(await source.inputValue(),'local:missing')
  assert.equal(await page.getByRole('button',{name:'添加参考图'}).count(),0)
  await source.selectOption('channel')
  await page.getByRole('button',{name:'添加参考图'}).waitFor()
  await click('语音合成')
  await page.getByLabel('配音文案').fill('voice A')
  await click('关闭设置')
  await prompt.fill('project A')
  await page.getByLabel('选择多张参考图').setInputFiles({name:'one.png',mimeType:'image/png',buffer:bytes})
  await page.locator('.q-refs img').waitFor()
  await click('视频')
  await prompt.fill('video A')
  await page.reload()
  await prompt.waitFor()
  assert.equal(await prompt.inputValue(),'video A')
  await click('语音合成')
  assert.equal(await page.getByLabel('配音文案').inputValue(),'voice A')
  await click('关闭设置')
  await click('图片')
  assert.equal(await prompt.inputValue(),'project A')
  await page.locator('.q-refs img').waitFor()
  await click('工作流')
  await click('商品场景图')
  await page.locator('.react-flow__node').nth(2).waitFor()
  await page.waitForTimeout(550)
  const saved=JSON.parse(await readFile(join(root,'studio-draft.json'),'utf8'))
  assert.equal(saved.graph.nodes.length,3)
  assert.ok(!JSON.stringify(saved).includes('base64,'))
  const clean=await browser.newPage()
  clean.setDefaultTimeout(6000)
  await clean.goto(server.url)
  await clean.locator('.react-flow__node').nth(2).waitFor()
  await clean.close()
  await click('画布')
  await click('新建项目')
  await page.locator('.notice').filter({hasText:'已新建空白项目'}).waitFor()
  assert.equal(await prompt.inputValue(),'')
  assert.equal(await page.locator('.q-refs img').count(),0)
  assert.deepEqual(unexpected,[])
  console.log('PASS reload, clean storage, unsaved graph, image IDs, separate prompts and projects, no submit')
}finally{await browser.close();await server.close();delete process.env[credentialEnv]}
