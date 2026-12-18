import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {sampleImage,fixtureChannel,dataRoot,sampleGraph,connect} from './fixtures.mjs'
import {createGeneration} from './generation.mjs'
import {createStore} from './store.mjs'
import {newNode} from './model.mjs'
import {createProvider} from './provider.mjs'
import {parseChannel} from './channel.mjs'
import {endpoints,fitParams} from './capabilities.mjs'
import {templates,cleanRecipe} from './media-library.mjs'
import {readCatalog} from './catalog.mjs'
import {submissionQuote} from './budget.mjs'

const bytes=await sampleImage(),ref={bytes,mediaType:'image/png'},b64=bytes.toString('base64')
const audio=Buffer.from('ID3'+'x'.repeat(64))
const model='custom-draw',prompt='合成测试',auth=randomUUID()
function setup(type,options={}){
  const {kind}=templates[type]
  const row={id:model,cnyPerUnit:1,endpoint:endpoints[kind],recipe:{type,...options}}
  const channel=parseChannel({...fixtureChannel,imageFormat:'standard',models:{[kind]:[row]}})
  const calls=[]
  const fetchImpl=async(url,init)=>{
    assert.equal(url.origin,new URL(fixtureChannel.baseUrl).origin)
    assert.equal(init.redirect,'error')
    if(init.method==='GET'){
      if(url.pathname.endsWith('/models'))return Response.json({data:[]})
      assert.equal(url.pathname,'/v1/content_generation/tasks/abc')
      return Response.json({status:'succeeded',id:'abc',content:{image_url:'data:image/png;base64,'+b64}})
    }
    const body=init.body instanceof FormData?init.body:JSON.parse(init.body)
    calls.push({body,path:url.pathname,headers:init.headers})
    if(type==='pictureTask'||kind==='video')return Response.json({id:'abc'})
    if(type==='transcript')return Response.json({text:'合成文字'})
    if(kind==='speech')return ['music','hex'].includes(type)?Response.json({data:{audio:audio.toString('hex')}}):new Response(audio)
    if(type==='parts')return Response.json({candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:b64}}]}}]})
    if(type==='chat')return Response.json({choices:[{message:{images:[{image_url:{url:'data:image/png;base64,'+b64}}]}}]})
    if(type==='response')return Response.json({output:[{type:'image_generation_call',result:b64}]})
    return Response.json({data:[{b64_json:b64}]})
  }
  const adapter=createProvider({channel,readCredential:()=>auth,fetchImpl})
  const selected=adapter.models[kind][0]
  assert.equal(selected.recipe.type,type)
  return {adapter,calls,selected}
}
for(const [type,t] of Object.entries(templates))test('wire / '+type,async()=>{
  const {adapter,calls,selected}=setup(type)
  if(t.kind==='image'){
    const params=fitParams('image',selected,{model,prompt,size:'auto',count:1},true)
    const n=t.maxRefs
    const r=await adapter.submitImage({...params,references:Array(n).fill(ref)})
    if(type==='pictureTask')assert.equal(r.pending,true)
    else assert.deepEqual(r.media[0],ref)
    const {body,path}=calls[0]
    if(params.size==='auto')assert.doesNotMatch(JSON.stringify(body),/aspect_ratio|aspectRatio|imageSize|image_size|"size"|"resolution"/)
    if(type==='files')assert.equal(body.getAll('image[]').length,n)
    if(type==='objects')assert.equal(body.images.length,n)
    if(type==='parts')assert.equal(body.contents[0].parts.length,n+1)
    if(type==='chat')assert.equal(body.messages[0].content.length,n+1)
    if(type==='response')assert.equal(body.input[0].content.length,n+1)
    if(type==='unified')assert.equal(body.input_references.length,n)
    if(['inline','array','ratio','pictureTask'].includes(type))assert.equal(body.image.length,n)
    if(t.mask)assert.equal(path,'/v1/images/edits')
    await assert.rejects(adapter.submitImage({...params,references:Array(n+1).fill(ref)}),{status:400})
    await adapter.submitImage({...params,...(t.tiers?{size:'4:5',tier:'2K'}:{})})
    if(t.tiers)assert.match(JSON.stringify(calls[1].body),/4:5/)
    assert.equal(calls.length,2)
  }else if(t.kind==='video'){
    const p=fitParams('video',selected,{model,prompt,duration:5,resolution:'720p',aspectRatio:'16:9'})
    const n=Math.min(2,t.maxRefs)
    assert.equal(await adapter.submitVideo({...p,references:Array(n).fill(ref),referenceMode:n===2?'pair':n?'first':undefined}),'abc')
    const {body}=calls[0]
    if(type==='seconds')assert.equal(body.get('input_reference').type,'image/png')
    else if(type==='dimensions')assert.deepEqual([body.width,body.height],[1280,720])
    else if(type==='frames'||type==='framesV2')assert.equal(body.content[2].role,'last_frame')
    else if(n)assert.equal(body.frame_images[1].frame_type,'last_frame')
    if(t.mixed){
      await adapter.submitVideo({...p,sources:[{bytes:audio,kind:'audio',mediaType:'audio/mpeg'}],soundtrack:t.audio?'off':'default'})
      assert.match(JSON.stringify(calls[1].body),/audio_url/)
      assert.equal(calls[1].body.generate_audio,t.audio?false:undefined)
    }
    await assert.rejects(adapter.submitVideo({...p,duration:100}),{status:400})
  }else if(type==='transcript'){
    assert.equal(await adapter.transcribe({model,bytes:audio,mediaType:'audio/mpeg'}),'合成文字')
    assert.equal(calls[0].body.get('file').type,'audio/mpeg')
  }else{
    const result=await adapter.submitSpeech({model,speaker:'fixture',text:prompt,speed:1.1,style:'calm'})
    assert.deepEqual(result.media[0].bytes,audio)
    if(type==='hex')assert.equal(calls[0].body.voice_setting.speed,1.1)
    if(type==='music')assert.equal(calls[0].body.lyrics,'calm')
    if(type==='directed')assert.equal(calls[0].body.instructions,'calm')
    if(type==='voice')assert.equal(calls[0].path,'/v1/text-to-speech/fixture')
  }
  assert.equal(calls[0].headers.authorization,'Bearer '+auth)
})
test('untrusted paths, non-default auth, sparse catalog, ceilings and duration constraints',async()=>{
  for(const path of ['https://wrong.test/images','../images','images?data=1','models','//evil.test/images','v1beta/models/{model}:generateContent'])
    assert.equal(cleanRecipe('image',{type:'ratio',path}),undefined)
  assert.equal(cleanRecipe('video',{type:'parts'}),undefined)
  const {adapter,calls}=setup('parts',{auth:'google'})
  await adapter.submitImage({model,prompt,size:'auto'})
  assert.equal(calls[0].headers.authorization,undefined)
  assert.equal(calls[0].headers['x-goog-api-key'],auth)
  const list=await readCatalog(fixtureChannel.baseUrl,'',null,async()=>Response.json({data:[
    {id:'clip',endpoints:[{method:'POST',endpoint:'/v1/videos'}],output_modalities:['video'],supported_durations:[6,8]},
    {id:'speak',endpoints:[{method:'POST',endpoint:'/v1/t2a_v2'}]},
    {id:'draw',endpoints:[{method:'POST',endpoint:'/v1/images'}],output_modalities:[{type:'image'}],supported_parameters:{input_references:{max:6}}},
  ]}))
  assert.deepEqual(list.map(m=>m.recipe.type),['clips','hex','unified'])
  assert.equal(list[2].recipe.refs,6)
  assert.deepEqual(list[0].limits.duration,[6,8])
  assert.equal(submissionQuote('video',{duration:6},{recipe:{charge:'minute'},cnyPerUnit:1}),10)
  assert.equal(submissionQuote('speech',{text:'a'},{recipe:{charge:'ceiling'},cnyPerUnit:2}),200)
})
test('two linked reference ports, pending image task and manual collection survive reload',async()=>{
  const root=await dataRoot(),store=createStore(root),{adapter,calls}=setup('pictureTask')
  const a=await store.importFile('one.png',bytes),b=await store.importFile('two.png',bytes)
  const {graph,generation}=sampleGraph('image',{referenceId:a.versionId})
  generation.params={size:'auto',slots:2,count:1,modelId:model}
  const second=newNode('import',{x:10,y:320})
  second.params.assetVersionId=b.versionId
  const linked=connect({...graph,nodes:[...graph.nodes,second]},second,'media',generation,'reference2')
  const saved=await store.save({draftSeq:0,graph:linked})
  const id=randomUUID()
  const result=await createGeneration(store,adapter).confirm(saved.graph.headRevisionId,id)
  const step=result.document.nodeRuns.find(n=>n.nodeId===generation.id)
  assert.equal(step.execution.phase,'remote_pending')
  assert.equal(calls[0].body.image.length,2)
  const engine=createGeneration(createStore(root),adapter)
  await engine.act(id,step.id,'query')
  const collected=await engine.act(id,step.id,'collect')
  assert.equal(collected.document.nodeRuns.find(n=>n.id===step.id).status,'completed')
  assert.equal(calls.length,1)
})

test('single-node retry pins only a completed direct input, never resubmits the upstream',async()=>{
  const root=await dataRoot(),store=createStore(root),{adapter,calls}=setup('ratio')
  const {graph,generation}=sampleGraph('image')
  generation.params={size:'auto',count:1,modelId:model}
  const target=newNode('image',{x:1,y:1})
  target.params={...generation.params}
  const next=connect(connect({...graph,nodes:[...graph.nodes,target]},graph.nodes[0],'text',target,'prompt'),generation,'image',target,'reference')
  const saved=await store.save({draftSeq:0,graph:next})
  const engine=createGeneration(store,adapter)
  const rev=saved.graph.headRevisionId
  const result=await engine.confirm(rev,randomUUID(),generation.id)
  const id=result.document.nodeRuns.find(s=>s.nodeId===generation.id).outputs.image.assetVersionId
  const run=pins=>engine.confirm(rev,randomUUID(),target.id,false,adapter.configurationId(),null,pins)
  await assert.rejects(run({[generation.id]:randomUUID()}),{status:409})
  await assert.rejects(run({}),{status:409})
  const completed=await run({[generation.id]:id})
  assert.equal(calls.length,2)
  assert.equal(completed.document.nodeRuns.find(n=>n.nodeId===target.id).inputs.reference.assetVersionId,id)
  assert.equal(completed.document.runs.at(-1).budget.totalCents,100)
})

test('specialized catalogs preserve typed inputs, output dimensions and bounded durations',async()=>{
  for(const media of ['image','video']){
    const [row]=await readCatalog(fixtureChannel.baseUrl,'',null,async url=>{
      assert.ok(url.endsWith('/'+media+'s/models'))
      return Response.json({data:[{id:'alias',architecture:{input_modalities:['text','image']},
        supported_parameters:{input_references:{min:1,max:7},resolution:{values:['2K']},aspect_ratio:{values:['4:5']}},
        supported_durations:[4,8],supported_frame_images:['first_frame']}]})
    },null,media)
    assert.equal(row.recipe.refs,media==='image'?7:1)
    if(media==='image'){
      assert.deepEqual(row.recipe.ratios,['4:5'])
      assert.deepEqual(row.recipe.tiers,['2K'])
    }else assert.deepEqual(row.limits.duration,[4,8])
  }
})

import {createBatch,captureNodes,pasteNodes,nearestLink} from './workflow-tools.mjs'
import {checkStructure,expandBatches} from './model.mjs'
test('shared prompts, individual batch charges and independent replay use stable per-item references',async()=>{
  const store=createStore(await dataRoot()),{adapter,calls}=setup('ratio')
  const rows=[]
  for(let i=0;i<3;i++){
    const {versionId}=await store.importFile(i+'.png',bytes)
    const node=newNode('import',{x:0,y:i*340})
    node.params.assetVersionId=versionId
    rows.push({node,version:{id:versionId},...node.position})
  }
  const state=await store.read()
  const base={nodes:rows.map(r=>r.node),edges:[]}
  const params={modelId:model,size:'auto',count:1}
  for(const mode of ['each','separate','merge']){
    const {graph}=createBatch(base,rows,null,prompt,params,mode,'right')
    assert.equal(checkStructure(graph,state.assetVersions),null)
    const expanded=expandBatches(graph)
    assert.equal(expanded.nodes.filter(n=>n.kind==='image').length,mode==='merge'?1:3)
    const ids=new Set(graph.nodes.map(n=>n.id))
    const clip=captureNodes(graph,ids,state,new Map())
    const pasted=pasteNodes(graph,clip)
    assert.equal(checkStructure(pasted.graph,state.assetVersions),null)
    assert.equal(pasted.graph.edges.length,graph.edges.length*2)
    const node=graph.nodes.at(-1)
    const text=graph.nodes.find(n=>n.kind==='text')
    const start={type:'source',nodeId:text.id,id:'text'}
    assert.equal(nearestLink(graph,state.assetVersions,start,node),null)
    assert.equal(nearestLink({...graph,edges:[]},state.assetVersions,start,node).targetHandle,'prompt')
    if(mode!=='each')continue
    const saved=await store.save({draftSeq:0,graph})
    const engine=createGeneration(store,adapter)
    const run=ids=>engine.confirm(saved.graph.headRevisionId,randomUUID(),ids,false,adapter.configurationId(),null,{})
    const result=await run(node.batchIds)
    assert.equal(calls.length,3)
    assert.equal(result.document.runs.at(-1).budget.totalCents,300)
    for(const [i,id] of node.batchIds.entries()){
      const step=result.document.nodeRuns.find(n=>n.nodeId===id)
      assert.equal(step.inputs.reference.assetVersionId,rows[i].version.id)
      assert.equal(step.inputs.prompt.text,prompt)
      assert.equal(step.status,'completed')
    }
    await assert.rejects(run([node.id,node.id]))
    const retry=await run([node.batchIds[1]])
    assert.equal(calls.length,4)
    assert.equal(retry.document.runs.at(-1).budget.totalCents,100)
  }
})
