import {familyOf} from './families.mjs'
import {cleanRecipe,templates} from './media-library.mjs'
import {revisionTier,editProfile} from './image-revisions.mjs'
import { endpointKinds, imageField, native, videoLimits, schemaLimits, editEvidence, editSizes, imageProfile } from './capabilities.mjs'
import { validModelId } from './model.mjs'
import { failure } from './store.mjs'

function routesOf(info){
  const routes=Array.isArray(info)?info:info?.endpoints??info?.routes??info?.supported_endpoints
  if(!Array.isArray(routes))return []
  return routes.map(r=>{
    if(typeof r==='string')return /^POST\s+/i.test(r)?{method:'POST',endpoint:r.replace(/^POST\s+/i,'')}:r
    if(typeof r?.method!=='string')return r
    return {...r,method:r.method.toUpperCase(),endpoint:r.endpoint??r.path??r.route}
  })
}

function inspectImage(row,listed,routes){
  const {id,kinds}=row
  if(!kinds.includes('image')||listed?.id!==id||listed.noImages)return
  const matches=path=>routes.filter(r=>r?.method==='POST'&&typeof r.endpoint==='string'&&
    r.endpoint.replace(/^\/?(?:v1\/)?/,'').replace(/\/$/,'')===path&&
    (!r.model||r.model===id)&&(!r.model_id||r.model_id===id))
  const generation=matches('images/generations')
  const tier=revisionTier(id)
  if(tier&&listed.imageInput&&listed.outputs?.includes('image')&&generation.length){
    row.native=imageField
    row.field=imageProfile(tier)
    return
  }
  const edits=matches('images/edits')
  if(!edits.length)return
  const profile=editProfile(id)
  const schema=editEvidence(edits,id)
  if(schema){
    row.edit=profile?{...schema,maxRefs:Math.min(profile.maxRefs,schema.maxRefs),mask:profile.mask&&schema.mask}:schema
    return
  }
  // A sparse discovery response may omit requestBody entirely. Never override an
  // incompatible schema, non-POST route or text-only account with a name match.
  if(!generation.length||edits.some(e=>e.requestBody||e.request_schema||e.content_type&&e.content_type!=='multipart/form-data'))return
  if(!profile&&!edits.some(e=>e.code?.endsWith?.('_image_edits')||e.wire_endpoint?.endsWith?.('.images_edits')))return
  row.edit={wire:'multipart',arrayKey:true,sizes:profile?.inlinePng?editSizes:editSizes.slice(0,3),
    ...(profile||{mask:false,maxRefs:1})}
}

function videoEvidence(entry){
  const output=Array.isArray(entry?.output_modalities)?entry.output_modalities.find(m=>m?.type==='video'):null
  const p={...entry?.supported_parameters,...output?.supported_parameters}
  return videoLimits({...p,
    duration:entry?.supported_durations??p.duration,
    resolution:entry?.supported_resolutions??p.resolution,
    aspect_ratio:entry?.supported_aspect_ratios??p.aspect_ratio,
    generate_audio:entry?.supports_generate_audio??entry?.supports_audio??p.generate_audio
  })
}
function bindVideo(row,entry,routes,listed){
  const recipe=row.recipe
  const path=recipe?.variant?recipe.variant+'/'+recipe.path:recipe?.path??row.native??'video/generations'
  const limits={...listed?.limits,...row.limits,...videoEvidence(entry),...schemaLimits('video',routes,row.id,path)}
  if(Object.keys(limits).length)row.limits=limits
}
function discover(row,listed,routes,baseUrl){
  if(!listed||listed.id!==row.id||row.edit||row.native&&row.native!==native.image&&row.native!==native.video)return
  const family=familyOf(row.id)
  const image=listed.outputs?.includes('image')
  const video=listed.outputs?.includes('video')
  const paths=routes.filter(r=>r?.method==='POST'&&typeof r.endpoint==='string'&&
    (!r.model||r.model===row.id)&&(!r.model_id||r.model_id===row.id)).map(r=>r.endpoint.replace(/^\/?(?:v1\/)?/,''))
  const find=suffix=>paths.find(p=>p===suffix||p.endsWith('/'+suffix))
  function set(type,path,props={}){
    const t=templates[type]
    if(t.kind==='video'&&t.maxRefs){
      const max=listed.noImages?0:listed.frames??listed.inputCount
      if(Number.isInteger(max))props.refs=Math.min(t.maxRefs,max)
    }
    const recipe=cleanRecipe(t.kind,{type,path,family,...props})
    if(!recipe)return
    if(!row.kinds.includes(t.kind))row.kinds.push(t.kind)
    row.recipe=recipe
    delete row.native
  }
  if(image&&!listed.noImages){
    const refs=family==='small'?3:['flash','pro','layered'].includes(family)?14:5
    if(paths.includes('v1beta/models/{model}:generateContent')&&new URL(baseUrl).pathname==='/v1'&&/^[\w.-]+$/.test(row.id)&&family)
      return set('parts','v1beta/models/{model}:generateContent',{refs})
    if(paths.includes('models/{model}:generateContent')&&/^[\w.-]+$/.test(row.id))return set('parts',undefined,{refs})
    if(paths.includes('content_generation/tasks')&&family==='layered')return set('pictureTask',undefined,{refs})
    if(paths.includes('images/generations')&&['flash','pro','small','layered'].includes(family))return set('ratio',undefined,{refs})
    if(find('images'))return set('unified',find('images'),{refs:listed.inputCount??(find('images')==='images'?0:2),tiers:listed.tiers,ratios:listed.ratios,minRefs:listed.minRefs})
    if(paths.includes('chat/completions'))return set('chat',undefined,{refs})
    if(paths.includes('responses'))return set('response')
  }
  if(video&&find('v2/video_generation')&&new URL(baseUrl).pathname==='/v1'){
    const variant=find('v2/video_generation').split('/')
    if(variant.length<=3)return set('framesV2',undefined,{variant:variant.length===3?variant[0]:undefined})
  }
  if(video&&paths.includes('content_generation/tasks')&&(!row.native||family==='frames'))return set('frames')
  if(find('videos')&&(video||!listed.outputs?.length)){
    if(family==='movie'||routes.some(r=>r?.requestBody?.content?.['multipart/form-data']&&r.endpoint?.endsWith('/videos')))return set('seconds',find('videos'))
    return set('clips',find('videos'),{refs:listed.frames??(listed.noImages?0:5)})
  }
  if(!row.native&&paths.includes('video/generations')){
    const r=routes.find(r=>r?.method==='POST'&&r.endpoint?.endsWith?.('video/generations'))
    const fields=(r?.requestBody?.content?.['application/json']?.schema??r?.request_schema)?.properties
    if(fields?.width&&fields.height&&fields.image)return set('dimensions')
    if(video&&listed.inputImages&&(fields?.frame_images||fields?.input_references)){
      const max=fields.input_references?.maxItems??fields.frame_images?.maxItems
      return set('clipJson',undefined,Number.isInteger(max)&&max>=0?{refs:Math.min(5,max)}:{})
    }
  }
  if(paths.includes('t2a_v2'))return set('hex')
  if(paths.some(p=>/^text-to-speech\/{voice(?:_id)?}$/.test(p)))return set('voice')
  if(find('audio/speech')&&(find('audio/speech')!=='audio/speech'||family==='narrate'))return set(family==='narrate'?'directed':'say',find('audio/speech'))
  if(paths.includes('music_generation'))return set('music')
  if(paths.includes('sound-generation'))return set('sound')
  if(paths.includes('audio/transcriptions')&&!row.kinds.length&&listed.outputs?.includes('text'))return set('transcript')
}

export async function readCatalog(baseUrl, credential, id, transport=globalThis.fetch, listed=null, section=null) {
  if (id!=null && (!validModelId(id) || id.split('/').some(s=>!s||s==='.'||s==='..')))
    throw failure(400,'模型 ID 格式无效')
  const path = id==null ? (section==='image'?'images/models':section==='video'?'videos/models':'models') : id.includes('/') ? 'models/endpoints?model='+encodeURIComponent(id)
    : 'models/'+encodeURIComponent(id)+'/endpoints'
  // baseUrl only comes from a previously saved connection, never from a discovery request.
  const headers={accept:'application/json'}
  if (credential) headers.authorization='Bearer '+credential
  let data
  try {
    const response=await transport(baseUrl+'/'+path,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(10000)})
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{})
      throw failure(502,[401,403].includes(response.status)?'没有查询权限，请检查凭据和渠道授权':'渠道未提供可用的模型目录或接口说明')
    }
    let length=0
    const parts=[]
    for await (const part of response.body) {
      length+=part.length
      if(length>2*1024*1024)throw failure(413,'模型目录过大，请改用单个 ID 核验')
      parts.push(part)
    }
    data=JSON.parse(Buffer.concat(parts).toString('utf8'))
  }catch(error){
    if(error.status && [413,502].includes(error.status))throw error
    throw failure(502,'无法读取模型接口说明，请检查连接。未提交生成任务。')
  }
  if(id!=null){
    const info=data?.data??data
    for(const record of [data, info, ...[Array.isArray(info)?info:[]].flat()]){
      if (((record===info||record===data)&&typeof record?.id==='string'&&record.id!==id) ||
          (typeof record?.model==='string' && record.model!==id) ||
          (record?.model_id && record.model_id!==id))throw failure(409,'接口说明与目标模型不一致')
    }
    const kinds=endpointKinds(info)
    const row={id,kinds}
    if(data?.model===id && listed?.id===id && Array.isArray(info) && /^[a-zA-Z0-9._-]+$/.test(id)){
      const supports=path=>info.some(item=>item?.method==='POST' && item.endpoint===path)
      if(listed.outputs?.includes('image') && supports('/v1beta/models/{model}:generateContent') &&
          new URL(baseUrl).pathname==='/v1' && !kinds.includes('image')){
        kinds.push('image')
        row.native=native.image
      }
      if(listed.outputs?.includes('video') && supports('/v1/content_generation/tasks') &&
          kinds.includes('video') && info.some(item=>item.method==='POST'&&item.endpoint==='/v1/content_generation/tasks'&&
            item.wire_endpoint==='content_generation.create_task'))row.native=native.video
    }
    if((data?.model===id||info?.model===id||info?.id===id||data?.id===id||data?.model_id===id))
      {
        if(!row.native)inspectImage(row,listed,routesOf(info))
        discover(row,listed,routesOf(info),baseUrl)
      }
    if(kinds.length===1&&kinds[0]==='video'){
      const routes=routesOf(info)
      bindVideo(row,info,routes.length?routes:[info],listed?.id===id?listed:null)
    }else if(kinds.length===1&&!row.native){
      const limits=schemaLimits(kinds[0],Array.isArray(info)?info:Array.isArray(info?.endpoints)?info.endpoints:[info])
      if(limits)row.limits=limits
    }
    if(listed?.limits&&!row.limits)row.limits=listed.limits
    return [row]
  }
  const entries=Array.isArray(data)?data:data?.data??data?.models
  if(!Array.isArray(entries))throw failure(502,'无法识别模型列表，请改用单个 ID 核验')
  const records=new Map()
  for(const entry of entries){
    const key=typeof entry==='string'?entry:entry?.id
    if(!validModelId(key))continue
    const kinds=endpointKinds(typeof entry==='object'?entry:null)
    const modes=key=>{const list=entry[key]??entry.architecture?.[key];return Array.isArray(list)?list.map(m=>m?.type??m):[]}
    const inputs=modes('input_modalities'),out=modes('output_modalities')
    const outputs=section?[section]:['image','video','audio','text'].filter(k=>out.includes(k))
    const prior=records.get(key)
    const imageInput=revisionTier(key)&&['text','image'].every(x=>inputs.includes(x))&&(!prior||prior.imageInput)
    const routes=section?[{method:'POST',endpoint:section==='image'?'images':'videos'}]:routesOf(entry)
    const noImages=prior?.noImages||inputs.length>0&&!inputs.includes('image')
    const limits=kinds.length===1&&Array.isArray(routes)?schemaLimits(kinds[0],routes,key):undefined
    const row={id:key,imageInput,...(noImages?{noImages:true}:{}),...(limits||prior?.limits?{limits:limits||prior.limits}:{}),kinds:prior?prior.kinds.filter(k=>kinds.includes(k)):kinds,
      outputs:prior?prior.outputs.filter(k=>outputs.includes(k)):outputs}
    if(inputs.includes('image'))row.inputImages=true
    if(!prior){
      const p=entry.supported_parameters??entry.output_modalities?.find?.(m=>m?.type==='image')?.supported_parameters
      if(p?.input_references?.min===1)row.minRefs=1
      if(Array.isArray(p?.aspect_ratio?.values))row.ratios=p.aspect_ratio.values.filter(r=>typeof r==='string'&&/^\d+:\d+$/.test(r))
      if(Number.isInteger(p?.input_references?.max))row.inputCount=Math.max(0,Math.min(16,p.input_references.max))
      if(Array.isArray(p?.resolution?.values))row.tiers=p.resolution.values.filter(v=>['1K','2K','4K','8K'].includes(v))
      if(outputs.includes('video')||kinds.includes('video')){
        const vp=entry.output_modalities?.find?.(m=>m?.type==='video')?.supported_parameters??entry.supported_parameters
        const refs=vp?.input_references?.max??vp?.input_references?.maxItems
        if(Number.isInteger(refs)&&refs>=0)row.inputCount=Math.min(5,refs)
        if(Array.isArray(entry.supported_frame_images))row.frames=Math.min(2,entry.supported_frame_images.length)
        if(row.inputCount!=null&&row.frames==null)row.frames=row.inputCount
        if(section==='video'&&row.frames==null&&!inputs.includes('image'))row.frames=0
      }
      inspectImage(row,row,routes)
      discover(row,row,routes,baseUrl)
      if(row.kinds.length===1&&row.kinds[0]==='video'||!row.kinds.length&&outputs.includes('video'))bindVideo(row,entry,routes)
    }
    records.set(key,row)
  }
  return [...records.values()].map(({id,kinds,outputs,imageInput,limits,...evidence})=>({id,kinds,...evidence,...(limits?{limits}:{}),...(imageInput?{imageInput:true}:{}),...(outputs.length?{outputs}:{})}))

}
