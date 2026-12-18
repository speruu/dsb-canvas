import { validExtra } from './media-library.mjs'
import { checkStructure, contracts, uuid, validModelId } from './model.mjs'

const pick=(value,options)=>options.includes(value)?value:options[0]
const text=(v,n=4000)=>typeof v==='string'?v.slice(0,n):''
export const neutral={x:0,y:0,zoom:1}
export function initialTools(){
  return {ratio:'1:1',choice:'',imageRefs:[],videoRefs:[],videoMode:'text',fold:false,
    form:{image:{...contracts.image.defaults},video:{...contracts.video.defaults}},
    line:'',voice:'',speed:1,model:''}
}
function cleanForm(form){
  return Object.fromEntries(['image','video'].map(k=>{
    const item=form?.[k], c=contracts[k]
    const result={...c.defaults}
    if(item&&!c.validate(item))for(const key of Object.keys(result))result[key]=item[key]??result[key]
    for(const key of ['tier','quality','soundtrack'])if(validExtra(key,item?.[key]))result[key]=item[key]
    if(validModelId(item?.modelId))result.modelId=item.modelId
    return [k,result]
  }))
}
// Draft data is private to the project. No confirmations, requests, file data or connection settings.
export function restore(doc,d){
  if(!d||d.schema!==1||d.id!==doc.project.id||d.key!==doc.projectKey||!Number.isSafeInteger(d.stamp)||d.stamp<1)return null
  const t=d.tools||{}, v=d.viewport
  const images=new Set(doc.assetVersions.filter(r=>r.kind==='image'&&r.sha256).map(r=>r.id))
  const ids=(a,max)=>Array.isArray(a)?[...new Set(a.filter(id=>images.has(id)))].slice(0,max):[]
  const ref=d.creation?.reference
  const tools={form:cleanForm(t.form),ratio:pick(t.ratio,['1:1','3:2','2:3','4:5','16:9','9:16']),
    imageRefs:ids(t.imageRefs,16),videoRefs:ids(t.videoRefs,5),videoMode:pick(t.videoMode,['text','first','pair','multi']),
    choice:t.choice==='channel'||typeof t.choice==='string'&&/^local:[^\s]{1,200}$/.test(t.choice)?t.choice:t.choice?'unavailable':'',
    fold:t.fold===true,line:text(t.line,3000),speed:pick(t.speed,[1,0.8,0.9,1.1,1.2]),voice:text(t.voice,160),
    model:validModelId(t.model)?t.model:''}
  if(t.mask?.base===tools.imageRefs[0]&&images.has(t.mask?.id))tools.mask={base:t.mask.base,id:t.mask.id}
  if(doc.generation&&tools.choice==='channel'&&d.connection&&d.connection!==doc.generation.configurationId)tools.choice='unavailable'
  return {schema:1,id:d.id,key:d.key,stamp:d.stamp,connection:typeof d.connection==='string'?d.connection.slice(0,128):null,seq:d.seq,
    mode:pick(d.mode,['image','video']),flow:d.flow===true,tools,
    prompts:{image:text(d.prompts?.image),video:text(d.prompts?.video)},
    kind:pick(d.kind,['image','video']),params:cleanForm(d.params),
    creation:{prompt:text(d.creation?.prompt),
      ...(ref&&images.has(ref.assetVersionId)&&d.kind==='image'&&d.creation?.extraRefs?.length?{extraRefs:ids(d.creation.extraRefs,15).filter(id=>id!==ref.assetVersionId)}:{}),
      reference:ref&&images.has(ref.assetVersionId)&&(!ref.nodeId||uuid(ref.nodeId))?
      {assetVersionId:ref.assetVersionId,nodeId:ref.nodeId||null,label:text(ref.label,180)||'参考图'}:null},
    viewport:d.seq===doc.graph.draftSeq&&v&&[v.x,v.y,v.zoom].every(Number.isFinite)&&v.zoom>0&&v.zoom<=100?{x:v.x,y:v.y,zoom:v.zoom}:neutral,
    graph:d.seq===doc.graph.draftSeq&&d.graph&&!checkStructure(d.graph,doc.assetVersions)?d.graph:null}
}

const keyFor=doc=>'dsb-canvas.pending.v1.'+doc.projectKey+'.'+doc.project.id
const latest=new Map()
export function forgetRemoved(keys){
  const belongs=key=>keys.some(id=>key?.startsWith('dsb-canvas.pending.v1.'+id+'.'))
  for(const key of latest.keys())if(belongs(key))latest.delete(key)
  try{
    for(let i=localStorage.length-1;i>=0;i--){
      const key=localStorage.key(i)
      if(belongs(key))localStorage.removeItem(key)
    }
  }catch{}
}
export async function recover(doc,send){
  const key=keyFor(doc)
  const {draft,damaged}=await send('/draft-read',undefined,{},doc.projectKey)
  let pending
  try{pending=JSON.parse(localStorage.getItem(key))}catch{}
  const candidates=[draft,pending,latest.get(key)].map(d=>restore(doc,d)).filter(Boolean)
  const value=candidates.sort((a,b)=>b.stamp-a.stamp)[0]
  if((damaged||draft)&&!value)throw Error('本地草稿读取失败，已暂停写入，原文件保留')
  return value
}
export function journal(doc,previous,send,onError){
  const key=keyFor(doc)
  let stamp=previous?.stamp||0,timer,queued,writing=false,closed=false
  function emergency(){
    if(!queued||latest.get(key)!==queued)return
    try{
      const data=JSON.stringify(queued)
      if(data.length<=1024*1024)localStorage.setItem(key,data)
    }catch{}
  }
  async function flush(){
    clearTimeout(timer)
    if(!queued||writing)return
    const record=queued
    writing=true
    try{
      await send('/draft-save',record,{keepalive:JSON.stringify(record).length<15000},doc.projectKey)
      if(latest.get(key)===record)latest.delete(key)
      if(queued===record)queued=null
      try{if(JSON.parse(localStorage.getItem(key))?.stamp<=record.stamp)localStorage.removeItem(key)}catch{}
    }catch{
      emergency()
      if(!closed)onError()
    }finally{
      writing=false
      if(queued&&queued!==record)void flush()
    }
  }
  const hide=()=>{emergency();void flush()}
  const visibility=()=>{if(document.hidden)hide()}
  window.addEventListener('pagehide',hide)
  document.addEventListener('visibilitychange',visibility)
  return {
    update(fields){
      if(closed)return
      stamp=Math.max(Date.now(),stamp+1)
      queued={schema:1,id:doc.project.id,key:doc.projectKey,stamp,...fields}
      latest.set(key,queued)
      clearTimeout(timer)
      timer=setTimeout(flush,280)
    },
    hide,close(){closed=true;window.removeEventListener('pagehide',hide);document.removeEventListener('visibilitychange',visibility);hide()}
  }
}
