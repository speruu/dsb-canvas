import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { createStudioRoutes } from './http.mjs'
import { dataRoot, fixtureChannel, sampleImage } from './fixtures.mjs'
import { enabledModels, endpointKinds } from './capabilities.mjs'
import { readCatalog } from './catalog.mjs'
import { parseChannel } from './channel.mjs'
import { subscriptionSources } from './subscriptions.mjs'
import { createProvider } from './provider.mjs'

test('only direct output routes count, including when the ID looks like an image model',()=>{
  const denied=[{id:'image-renderer',input_modalities:['image'],endpoints:['chat/completions','responses']},
    {method:'GET',path:'/v1/images/generations'},'/v1/audio/transcriptions','images/edits','video/generations/status']
  for(const row of denied)assert.deepEqual(endpointKinds(row),[])
  assert.deepEqual(endpointKinds({endpoints:[{method:'POST',path:'/v1/images/generations'},'audio/speech']}),['image','speech'])
  assert.deepEqual(endpointKinds({paths:{'/v1/video/generations':{post:{}}}}),['video'])
  const legacy=parseChannel({...fixtureChannel,models:{image:[{id:'image',cnyPerUnit:1},{id:'clip',endpoint:'video/generations'}]}})
  assert.equal(legacy.models.image.length,2)
  assert.deepEqual(enabledModels(legacy).image,[])
})
test('detail requests bind the exact model and reject redirects and ambiguous identifiers',async()=>{
  const read=async(id,response)=>readCatalog(fixtureChannel.baseUrl,randomUUID(),id,async(url,opts)=>{
    assert.equal(url,fixtureChannel.baseUrl+'/models/endpoints?model=series%2Fdraw')
    assert.equal(opts.method,'GET')
    assert.equal(opts.redirect,'error')
    assert.ok(!opts.body)
    return Response.json(response)
  })
  assert.deepEqual(await read('series/draw',{data:{model:'series/draw',endpoints:['images/generations']}}),[{id:'series/draw',kinds:['image']}])
  await assert.rejects(read('series/draw',{id:'other',endpoints:['images/generations']}),{status:409})
  await assert.rejects(read('../draw',{}),{status:400})
})
test('sparse edit discovery, explicit restrictions and multipart limits survive reload',async()=>{
  const id='fixture-draw'
  const generate={method:'POST',endpoint:'/v1/images/generations'}
  const edit={method:'POST',endpoint:'/v1/images/edits',wire_endpoint:'fixture.images_edits'}
  const probe=async(e,listed={id})=>(await readCatalog(fixtureChannel.baseUrl,'',id,
    async()=>Response.json({model:id,data:[generate,e]}),listed))[0].edit
  assert.equal((await probe(edit)).maxRefs,1)
  assert.equal(await probe({...edit,method:'GET'}),undefined)
  assert.equal(await probe(edit,{id,noImages:true}),undefined)
  assert.equal(await probe({...edit,request_schema:{properties:{prompt:{}}}}),undefined)
  const properties={prompt:{},model:{},size:{},'image[]':{type:'array',items:{format:'binary'},maxItems:16}}
  const proof=await probe({...edit,content_type:'multipart/form-data',request_schema:{properties}})
  assert.equal(proof.maxRefs,16)
  const channel=parseChannel({...fixtureChannel,imageFormat:'standard',models:{
    image:[{id,endpoint:'images/generations',edit:proof}]}})
  const bytes=await sampleImage(),ref={mediaType:'image/png',bytes},calls=[]
  const adapter=createProvider({channel,readCredential:()=>randomUUID(),fetchImpl:async(url,init)=>{
    assert.equal(url.pathname,edit.endpoint)
    calls.push(init.body.getAll('image[]').length)
    return Response.json({data:[{b64_json:bytes.toString('base64')}]})
  }})
  const run=n=>adapter.submitImage({model:id,size:'1024x1024',prompt:'demo',references:Array(n).fill(ref)})
  await run(1)
  await run(16)
  await assert.rejects(run(17),{status:400})
  assert.deepEqual(calls,[1,16])
})

test('host rejects client-supplied capabilities, wrong media and models absent from this account',async t=>{
  const root=await dataRoot(),configFile=join(root,'config.local.json')
  const credentialEnv='DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase()
  const original=globalThis.fetch,credential=process.env[credentialEnv]=randomUUID()
  t.after(()=>{delete process.env[credentialEnv];globalThis.fetch=original})
  const config={...fixtureChannel,credentialEnv,maxRunCny:3,models:{}}
  await writeFile(configFile,JSON.stringify(config))
  const routes=await createStudioRoutes({dataRoot:root,configFile,local:[]})
  const request=async(path,body)=>{
    const route=routes.find(r=>r.path.endsWith(path))
    return route.fetch(new Request('https://fixture.test'+route.path,{method:body?'POST':'GET',
      headers:{'content-type':'application/json'},body:JSON.stringify(body)}))
  }
  const {revision}=await (await request('/settings')).json()
  const row={id:'clip',endpoint:'images/generations',cnyPerUnit:1}
  const save=models=>request('/save-settings',{revision,config:{...config,models}})
  let requests=0
  globalThis.fetch=async(url,options)=>{
    requests++
    assert.equal(options.method,'GET')
    return Response.json({data:[{id:'clip',routes:['video/generations']},{id:'chat',routes:['responses']}]})
  }
  assert.equal((await save({image:[row]})).status,409)
  assert.equal((await request('/model-catalog',{revision,id:'elsewhere'})).status,409)
  assert.equal((await save({image:[row]})).status,409)
  assert.equal((await save({image:[{...row,id:'chat'}]})).status,409)
  assert.equal((await save({video:[row],speech:[row]})).status,400)
  const saved=await (await save({video:[row]})).json()
  assert.equal(saved.config.models.video[0].endpoint,'video/generations')
  assert.equal((await request('/speech',{revision:saved.revision,operationId:randomUUID(),confirmed:true,text:'demo',voice:'test',model:'clip'})).status,409)
  assert.equal(requests,1)
  assert.ok(!(await readFile(configFile,'utf8')).includes(credential))
})
test('cross-kind submit never reaches the network',async()=>{
  let calls=0
  const provider=createProvider({channel:parseChannel(fixtureChannel),fetchImpl:async()=>{calls++}})
  await assert.rejects(provider.submitImage({model:'fixture-video'}),{status:409})
  await assert.rejects(provider.submitVideo({model:'fixture-image'}),{status:409})
  assert.equal(calls,0)
})
test('local image bridge requires explicit opt-in, image capability and a single PNG',async()=>{
  const credential=randomUUID(), bytes=await sampleImage()
  const env={DSB_IMAGE_BRIDGE_ART:'8787/draw',DSB_BRIDGE_AUTH_ART:credential,DSB_CODEX_HOME_STUDIO:await dataRoot()}
  let endpoint='audio/speech',posts=0
  const providers=subscriptionSources(env,async(url,opts)=>{
    assert.equal(new URL(url).hostname,'localhost')
    assert.equal(opts.redirect,'error')
    if(opts.method==='GET')return Response.json({data:[{id:'draw',endpoints:[endpoint]}]})
    posts++
    assert.equal(JSON.parse(opts.body).model,'draw')
    return Response.json({data:[{b64_json:bytes.toString('base64')}]})
  })
  assert.equal(new Set(providers.map(p=>p.id)).size,3)
  const bridge=providers.find(p=>p.bridge)
  assert.equal((await bridge.status()).available,false)
  endpoint='images/generations'
  assert.equal((await bridge.status()).available,true)
  await assert.rejects(bridge.generate({references:[bytes]}))
  assert.deepEqual((await bridge.generate({ratio:'1:1',prompt:'demo',references:[]})).bytes,bytes)
  assert.equal(posts,1)
  assert.ok(!JSON.stringify(providers).includes(credential))
  assert.equal((await subscriptionSources({DSB_IMAGE_BRIDGE_BAD:'bad/draw'})[1].status()).available,false)
})
