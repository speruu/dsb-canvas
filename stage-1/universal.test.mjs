import assert from 'node:assert/strict'
import {test} from 'node:test'
import {parseChannel} from './channel.mjs'
import {clean} from './profiles.mjs'
import {cleanVisualPrompt,visualPolicy} from './output-policy.mjs'
import {imageRequest,videoRequest} from './media-wire.mjs'
import {funding} from './budget.mjs'
import {fixtureChannel} from './fixtures.mjs'

test('a creator can request a signature in their own language',()=>{
  const prompt='Draw a signed poster.  署名も入れてください。'
  assert.equal(cleanVisualPrompt(prompt,visualPolicy()),prompt)
  const custom=cleanVisualPrompt(prompt,{extra:'Ink lines'})
  assert.equal(custom,prompt+'\nInk lines')
  assert.match(cleanVisualPrompt(prompt,{preserve:true}),/商标/)
  for(const [request,type] of [[imageRequest,'inline'],[videoRequest,'frames']]){
    const {body}=request({type},{model:'demo',prompt,size:'1024x1024'})
    assert.equal(body.watermark,undefined)
    assert.equal(body.prompt??body.content[0].text,prompt)
    assert.equal(request({type},{model:'demo',prompt,size:'1024x1024',avoidMarks:true}).body.watermark,false)
  }
})

test('custom roots and unknown costs require explicit choices and respect known subtotals',()=>{
  const channel=parseChannel({...fixtureChannel,baseUrl:'https://gateway.example.test/service',customBase:true,allowUnknown:true})
  assert.equal(parseChannel(clean(channel)).allowUnknown,true)
  const embedded=new URL(channel.baseUrl)
  embedded.username='invalid'
  assert.equal(parseChannel({...clean(channel),baseUrl:embedded.href}).state,'config_invalid')
  const models={image:[{id:'art',cnyPerUnit:null},{id:'other',cnyPerUnit:2}]}
  const graph={nodes:models.image.map(({id})=>({id,kind:'image',params:{modelId:id,size:'1024x1024',count:1}})),edges:[]}
  const config={available:true,models,concurrency:1,maxRunCny:3}
  assert.ok(funding(graph,{...config,acceptUnknown:true}).issue)
  assert.ok(funding(graph,{...config,allowUnknown:true}).issue)
  const agreed={...config,allowUnknown:true,acceptUnknown:true}
  assert.ok(funding(graph,{...agreed,maxRunCny:1}).issue)
  assert.ok(funding(graph,{...agreed,maxRunCny:0}).issue)
  const {budget,issue}=funding(graph,agreed)
  assert.equal(issue,null)
  assert.equal(budget.totalCents,200)
  assert.equal(budget.unknownCount,1)
})
