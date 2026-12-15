import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createStore } from './store.mjs'
import { createGeneration } from './generation.mjs'
import { createProvider } from './provider.mjs'
import { parseChannel } from './channel.mjs'
import { createStudioRoutes } from './http.mjs'
import { dataRoot, fakeGateway, fixtureChannel, sampleGraph } from './fixtures.mjs'

async function project(kind='image') {
  const folder=await dataRoot()
  const store=createStore(folder)
  const {graph,generation}=sampleGraph(kind,{count:2})
  const doc=await store.save({draftSeq:0,graph})
  return {folder,store,revision:doc.graph.headRevisionId,node:generation.id}
}

test('mixed delivery persists one result and resumes the missing index only',async()=>{
  const {folder,store,revision,node}=await project()
  const {adapter,observations}=fakeGateway()
  const calls=[],take=adapter.content
  adapter.content=async(id,kind,index)=>{
    calls.push(index)
    if(calls.length===1)throw Error()
    return take(id,kind,index)
  }
  const op=randomUUID()
  const result=await createGeneration(store,adapter).confirm(revision,op)
  const step=result.document.nodeRuns.find(s=>s.nodeId===node)
  assert.equal(step.execution.phase,'download_error')
  assert.equal(step.outputs.images.length,1)
  const after=await createGeneration(createStore(folder),adapter).act(op,step.id,'collect')
  assert.equal(after.document.assetVersions.length,2)
  assert.equal(after.document.runs[0].status,'completed')
  assert.deepEqual(calls,[0,1,0])
  assert.equal(observations.image,1)
  assert.ok(JSON.parse(await readFile(join(folder,'document.previous.json'),'utf8')).graph)
})

test('same endpoint but changed account cannot query, submit or retrieve',async()=>{
  const {store,revision,node}=await project('video')
  const {adapter}=fakeGateway()
  const op=randomUUID()
  const old=await createGeneration(store,adapter).confirm(revision,op)
  const step=old.document.nodeRuns.find(s=>s.nodeId===node)
  let requests=0
  const other=createProvider({channel:parseChannel(fixtureChannel),readCredential:()=>randomUUID(),fetchImpl:()=>{requests++}})
  const engine=createGeneration(store,other)
  assert.equal(engine.view(await store.read()).runs[0].canResume,false)
  for(const action of ['query','continue','collect'])await assert.rejects(engine.act(op,step.id,action),{status:409})
  assert.equal(requests,0)
})

test('studio will not create simulated output on outage',async()=>{
  const {store,revision}=await project()
  const {adapter}=fakeGateway({offline:true})
  await assert.rejects(createGeneration(store,adapter).confirm(revision,randomUUID(),null,false),{status:409})
  assert.equal((await store.read()).assetVersions.length,0)
})

test('settings, price limits and idempotent speech import use isolated test transport',async t=>{
  const root=await dataRoot(),configFile=join(root,'config.local.json')
  const routes=await createStudioRoutes({dataRoot:root,configFile})
  assert.equal(new Set(routes.map(route=>route.path)).size,routes.length,'DS Bot requires unique paths across all methods')
  async function req(path,data){
    const method=data?'POST':'GET'
    const route=routes.find(r=>r.path.endsWith(path)&&r.methods.includes(method))
    return route.fetch(new Request('https://fixture.test'+route.path,{method,headers:{'content-type':'application/json'},body:JSON.stringify(data)}))
  }
  const env='DSB_CANVAS_FIXTURE_'+randomUUID().replaceAll('-','').toUpperCase()
  const original=globalThis.fetch
  process.env[env]=randomUUID()
  t.after(()=>{delete process.env[env];globalThis.fetch=original})
  let calls=0
  globalThis.fetch=async(url,opts)=>{
    if(opts.method==='GET')return Response.json({data:[{id:'fixture-voice',endpoints:['/v1/audio/speech']}]})
    calls++
    return new Response(Buffer.from('ID3'+'x'.repeat(64)))
  }
  const config={...fixtureChannel,credentialEnv:env,maxRunCny:1,models:{speech:[{id:'fixture-voice',cnyPerUnit:1}]}}
  const {revision}=await (await req('/settings')).json()
  for(const change of [{credentialEnv:'OTHER'},{maxRunCny:null},{baseUrl:'http://fixture.test/v1'}]){
    assert.equal((await req('/save-settings',{revision,config:{...config,...change}})).status,400)
  }
  const first=await (await req('/save-settings',{revision,config:{...config,models:{}}})).json()
  assert.equal((await req('/model-catalog',{revision:first.revision})).status,200)
  const saved=await (await req('/save-settings',{revision:first.revision,config})).json()
  assert.equal(saved.ready,true)
  assert.ok(!(await readFile(configFile,'utf8')).includes(process.env[env]))
  assert.equal((await req('/save-settings',{revision,config})).status,409)
  const input={confirmed:true,operationId:randomUUID(),text:'sample',model:'fixture-voice',voice:'demo',revision:saved.revision}
  assert.equal((await req('/speech',{...input,text:'a'.repeat(1500)})).status,409)
  assert.equal(calls,0)
  const result=await (await req('/speech',input)).json()
  assert.equal(result.document.assetVersions[0].kind,'audio')
  assert.equal((await req('/speech',input)).status,409)
  assert.equal(calls,1)
})
