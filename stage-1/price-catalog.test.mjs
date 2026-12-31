import test from 'node:test'
import assert from 'node:assert/strict'
import { priceOffers } from './price-catalog.mjs'

const image = { id: 'Art/x-1', kind: 'image' }
const video = { id: 'film', kind: 'video' }
const speech = { id: 'voice', kind: 'speech' }
const models = [image, video, speech]
const row = { id: image.id, price: '0.25', unit: '张', currency: 'CNY' }
const expected = { ...image, rate: 0.25, currency: 'CNY', unit: 'image' }

test('exact IDs only, stable output order, no passthrough fields', () => {
  const data = [
    { model_id: speech.id, pricing: { amount: 2, currency: 'rmb', unit: 'per 1000 chars' } },
    { model: video.id, price_per_second: '0.10', currency: 'CNY' },
    { ...row, secret: 'fixture', description: 'ignore' },
    ...['art/x-1', 'Art/x-10', 'x-1', ' Art/x-1'].map(id => ({ ...row, id, price: 9 }))
  ]
  const payload = { data: { models: data } }
  const snapshot = structuredClone(payload)
  assert.deepEqual(priceOffers(payload, [{ ...image, recipe: { charge: 'call' } }, ...models]), [
    expected, { ...video, rate: 0.1, currency: 'CNY', unit: 'second' },
    { ...speech, rate: 2, currency: 'CNY', unit: '1k_chars' }
  ])
  assert.deepEqual(payload, snapshot)
})

test('OpenRouter image and New API per-call reference rates', () => {
  assert.deepEqual(priceOffers({ data: [
    { id: image.id, pricing: { image: '0.04', prompt: '0', completion: '0', request: '0' } },
    { model_name: video.id, quota_type: 1, model_price: '1.5', model_ratio: 7, enable_groups: ['demo'] }
  ], group_ratio: { demo: 0.5 } }, models), [
    { ...image, rate: 0.04, currency: 'USD', unit: 'image' },
    { ...video, rate: 1.5, currency: 'USD', unit: 'call' }
  ])
})

test('explicit currency and billing units in arrays and keyed catalogs', () => {
  assert.deepEqual(priceOffers({ pricing: { film: { cny_per_minute: 3 } } }, models),
    [{ ...video, rate: 3, currency: 'CNY', unit: 'minute' }])
  assert.deepEqual(priceOffers({ currency: 'CNY', models: [
    { id: video.id, price: { amount: 2, unit: '秒' } },
    { id: image.id, rate: 1, billing_unit: '次' }
  ] }, models), [
    { ...image, rate: 1, currency: 'CNY', unit: 'call' },
    { ...video, rate: 2, currency: 'CNY', unit: 'second' }
  ])
  assert.deepEqual(priceOffers({ pricing: [row, row] }, models), [expected])
})

test('reject invalid amounts, ambiguous fields and unsupported units', () => {
  for (const price of [null, false, '', ' ', [], {}, -1, 0, '0.1-0.2', '3.2 / image', '1e4', Infinity, NaN, '1'.repeat(50)])
    assert.deepEqual(priceOffers([{ ...row, price }], models), [])
  for (const fields of [
    { model_ratio: 2 }, { model_price: 3 }, { quota_type: 0, model_price: 1 },
    { pricing: { prompt: '1', completion: '2' } }, { pricing: { image: 1, request: 2 } },
    { ...row, unit: 'per_token' }, { ...row, unit: 'second' }, { ...row, currency: 'EUR' },
    { ...row, tiers: [1, 2] }, { ...row, model_id: 'other' }, { ...row, amount: 1 },
    { ...row, pricing: { currency: 'USD' } }, { ...row, quota_type: 1, model_price: 0.25 },
    { price: 2, currency: 'USD' }, { price: 2, unit: 'image' }
  ]) assert.deepEqual(priceOffers([{ id: image.id, ...fields }], models), [])
})

test('conflicts veto even if followed by a matching row', () => {
  for (const patch of [{ currency: 'USD' }, { unit: 'call' }, { price: 1 }, { price: null }])
    assert.deepEqual(priceOffers({ data: [row], models: [{ ...row, ...patch }, row] }, models), [])
  assert.deepEqual(priceOffers({ currency: 'USD', data: [row] }, models), [])
})

test('bounded input, no arbitrary traversal', () => {
  for (const payload of [null, 'bad', { debug: [row] }, Array(10001).fill(row)])
    assert.deepEqual(priceOffers(payload, models), [])
  const id = 'x'.repeat(201)
  assert.deepEqual(priceOffers([{ ...row, id }], [{ ...image, id }]), [])
})

test('mixed charges and variable pricing cannot be presented as fixed', () => {
  for (const extra of [{ prompt: '0.001' }, { completion: 1 }, { request: '1' }, { price_type: 'tiered' }]) {
    const mixed = { id: image.id, pricing: { image: '0.05', ...extra } }
    assert.deepEqual(priceOffers([mixed], models), [])
  }
})

import {readPrices} from './price-source.mjs'
import {parseChannel} from './channel.mjs'
import {submissionQuote,funding} from './budget.mjs'
import {enabledModels,controlsFor,videoProblem} from './capabilities.mjs'
import {videoRequest} from './media-wire.mjs'

test('public model tiers, compatible video options and budget use the same resolution',async()=>{
  const baseUrl='https://api.example.test/v1'
  const tiers=['720P','2K','2K','4K'].map((label,i)=>[0,{
    label_en:[0,label],unit_en:[0,'s'],bucket:[0,'video_seconds'],price:[0,String(i+1)]
  }])
  const props={modelId:[0,video.id],initialDetail:[0,{pricing:[0,{currency:[0,'USD']}],price_tiers:[1,tiers]}]}
  const [offer]=await readPrices({baseUrl},'unused',[video],true,async(url,options)=>{
    assert.equal(url,'https://example.test/zh/models/film')
    assert.equal(options.headers.authorization,undefined)
    assert.equal(options.redirect,'error')
    return new Response('<div props="'+JSON.stringify(props).replaceAll('"','&quot;')+'"></div>')
  })
  assert.deepEqual(offer.tiers,{'720p':1,'2K':3,'4K':4})
  const spec={id:video.id,endpoint:'video/generations',recipe:{type:'frames'},extraResolutions:offer.resolutions,
    priceUnit:offer.unit,cnyPerUnit:offer.rate,rateTiers:offer.tiers}
  const channel=parseChannel({baseUrl,credentialEnv:'DSB_CANVAS_TEST',protocol:'compatible-v1',models:{video:[spec]}})
  const models=enabledModels(channel)
  const model=models.video[0]
  const params={modelId:video.id,duration:5,resolution:'2K',aspectRatio:'16:9',prompt:'test'}
  assert.ok(controlsFor('video',model).resolution.includes('4K'))
  assert.equal(videoProblem(model,params,0),null)
  assert.equal(videoRequest(model.recipe,{...params,model:video.id}).body.resolution,'2K')
  assert.equal(submissionQuote('video',params,model),1500)
  assert.equal(submissionQuote('video',params,{...model,priceUnit:'call',rateTiers:null}),400)
  const graph={nodes:[{kind:'video',id:'clip',params}],edges:[]}
  assert.equal(funding(graph,{models,available:true,concurrency:1,maxRunCny:null}).budget.totalCents,1500)
})

import {parsePriceTable,validPublicPath} from './price-catalog.mjs'

test('pasted JSON and quoted CSV share exact matching and conflict checks',()=>{
  assert.deepEqual(parsePriceTable(JSON.stringify({data:[row]}),models),[expected])
  const header='id,rate,currency,unit,note\r\n'
  const line='"Art/x-1",0.25,CNY,image,"a,b""c\ntext"'
  assert.deepEqual(parsePriceTable('\uFEFF'+header+line,models),[expected])
  assert.deepEqual(parsePriceTable(header+line+'\nArt/x-1,,CNY,image,x',models),[])
  for(const bad of ['','{',header+line+'"',header+'a,b','id,rate,rate\nx,1,2',header+'a,b,c,d,e,'])
    assert.throws(()=>parsePriceTable(bad,models))
})

test('same ID can have distinct kinds without applying another kind’s price',()=>{
  const clip={...image,kind:'video'}
  const other={...clip,rate:3,currency:'CNY',unit:'call'}
  assert.deepEqual(priceOffers([other],models),[])
  assert.deepEqual(priceOffers([other,{...row,kind:'image'}],[image,clip]),[expected,other])
  assert.deepEqual(priceOffers([{...row,price:{id:'wrong',amount:1}}],models),[])
  assert.deepEqual(priceOffers([{id:12,model_name:image.id,quota_type:1,model_price:1}],models),
    [{...image,unit:'call',currency:'USD',rate:1}])
})

const channel={baseUrl:'https://relay.example.test/v1'}
test('invalid paths and conflicting modes fail closed before transport',async()=>{
  let sent=0
  const send=async()=>{sent++;return new Response('[]')}
  for(const path of [null,1,[],{},'', 'prices','//other.test/x','https://other.test/x','/../a','/a/./b',
    '/a//b','/a\\b','/a?x','/a#x','/%2e%2e/x','/a%2fb','/a\n','/'+ 'a'.repeat(200)]){
    assert.equal(validPublicPath(path),false)
    assert.deepEqual(await readPrices(channel,'unused',models,false,send,path),[])
  }
  assert.deepEqual(await readPrices(channel,'unused',models,true,send,'/prices'),[])
  assert.equal(sent,0)
})

test('custom public path is anonymous and isolated even on failure',async()=>{
  const calls=[]
  for(const body of [JSON.stringify([row]),'model,price,unit,currency\nArt/x-1,0.25,image,CNY','bad',null]){
    const offers=await readPrices(channel,'unused',models,false,async(url,options)=>{
      calls.push({url,options})
      return body===null?new Response(null,{status:302}):new Response(body)
    },'/public/price-list.csv')
    assert.deepEqual(offers,body&&body!=='bad'?[expected]:[])
  }
  assert.equal(calls.length,4)
  for(const {url,options} of calls){
    assert.equal(url,'https://relay.example.test/public/price-list.csv')
    assert.equal(options.method,'GET')
    assert.equal(options.redirect,'error')
    assert.equal(options.credentials,'omit')
    assert.deepEqual(Object.keys(options.headers),['accept'])
  }
})

test('default lookup stays on configured origin and fills missing pairs only',async()=>{
  const clip={...image,kind:'video'}
  const other={...clip,rate:2,unit:'second',currency:'CNY'}
  const urls=[]
  const result=await readPrices(channel,'unused',[image,clip],false,async url=>{
    urls.push(url)
    return Response.json(urls.length===1?[row]:[other])
  })
  assert.deepEqual(urls,['https://relay.example.test/api/pricing',channel.baseUrl+'/models'])
  assert.deepEqual(result,[expected,other])
})
