import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createStudioRoutes} from './http.mjs'
import {dataRoot,fixtureChannel} from './fixtures.mjs'

test('separate prices, verification, account choice and stale confirmations across restarts',async t=>{
  const root=await dataRoot(), configFile=join(root,'config.local.json')
  const key=()=> 'DSB_CANVAS_TEST_'+randomUUID().replaceAll('-','').toUpperCase()
  const first=key(),second=key()
  const row=fixtureChannel.models.image[0]
  const original=JSON.stringify({...fixtureChannel,credentialEnv:first,maxRunCny:4,models:{image:[row]}})
  await writeFile(configFile,original)
  const fetchBefore=globalThis.fetch
  process.env[first]=randomUUID()
  process.env[second]=randomUUID()
  t.after(()=>{delete process.env[first];delete process.env[second];globalThis.fetch=fetchBefore})
  const config={...fixtureChannel,baseUrl:'https://other.example.test/v1',credentialEnv:second,maxRunCny:8,models:{}}
  let calls=0
  globalThis.fetch=async(url,options)=>{
    calls++
    assert.equal(options.method,'GET')
    assert.equal(url,config.baseUrl+'/models')
    assert.equal(options.headers.authorization,'Bearer '+process.env[second])
    return Response.json({data:[{id:row.id,endpoints:['/v1/images/generations']}]})
  }
  const start=()=>createStudioRoutes({dataRoot:root,configFile})
  let routes=await start()
  async function request(path='',data,status=200){
    const url='https://host.test/api/design-studio'+path
    const r=routes.find(r=>r.path===new URL(url).pathname)
    const response=await r.fetch(new Request(url,{method:data?'POST':'GET',headers:{'content-type':'application/json'},body:JSON.stringify(data)}))
    const body=await response.json()
    assert.equal(response.status,status,body.error)
    return body
  }
  const get=id=>request('/settings?profile='+id)
  const save=({id,revision},extra,status)=>request('/save-settings',{id,revision,...extra},status)
  const before=(await request()).generation
  const draft=await get('new')
  assert.equal(draft.config,null)
  await save(draft,{name:'Second',config:{...config,credentialEnv:first}},400)
  const other=await save(draft,{name:'Second',config})
  assert.equal(other.active,'primary')
  assert.equal((await request()).generation.configurationId,before.configurationId)
  const priced={...config,models:{image:[{...row,cnyPerUnit:2}]}}
  await save(other,{config:priced},409)
  await request('/model-catalog',{profile:other.id,revision:other.revision})
  const saved=await save(other,{config:priced})
  await save(other,{action:'activate'},409)
  const current=await save(saved,{action:'activate'})
  assert.equal(current.active,other.id)
  await save(current,{action:'remove'},409)
  const check=async()=>{
    const gen=(await request()).generation
    assert.equal(gen.channelName,'Second')
    assert.equal(gen.models.image[0].cnyPerUnit,2)
    assert.equal(gen.maxRunCny,8)
    assert.notEqual(gen.configurationId,before.configurationId)
    await request('/confirm',{configurationId:before.configurationId},409)
  }
  await check()
  routes=await start()
  await check()
  const primary=await get('primary')
  assert.equal(primary.config.models.image[0].cnyPerUnit,row.cnyPerUnit)
  await save(primary,{action:'activate'})
  assert.equal((await request()).generation.configurationId,before.configurationId)
  assert.equal(await readFile(configFile,'utf8'),original)
  const extra=configFile+'.channels.json'
  assert.ok(!(await readFile(extra,'utf8')).includes(process.env[second]))
  await save(await get(other.id),{action:'remove'})
  assert.equal((await get('primary')).profiles.length,1)
  await writeFile(extra,'{')
  routes=await start()
  assert.equal((await request()).generation.state,'config_invalid')
  assert.equal((await request('/settings')).invalid,true)
  assert.equal(calls,1)
})
