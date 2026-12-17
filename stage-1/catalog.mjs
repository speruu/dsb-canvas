import {revisionTier} from './image-revisions.mjs'
import { endpointKinds, imageField, native, schemaLimits, editEvidence } from './capabilities.mjs'
import { validModelId } from './model.mjs'
import { failure } from './store.mjs'

export async function readCatalog(baseUrl, credential, id, transport=globalThis.fetch, listed=null) {
  if (id!=null && (!validModelId(id) || id.split('/').some(s=>!s||s==='.'||s==='..')))
    throw failure(400,'模型 ID 格式无效')
  const path = id==null ? 'models' : id.includes('/') ? 'models/endpoints?model='+encodeURIComponent(id)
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
      if(revisionTier(id)&&listed.imageInput&&listed.outputs?.includes('image')&&kinds.includes('image')&&
          info.some(e=>e?.method==='POST'&&e.endpoint==='/v1/images/generations'&&e.wire_endpoint?.endsWith?.('.images_generations')&&e.code?.endsWith?.('_images')))row.native=imageField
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
    if(!row.native&&listed?.id===id&&kinds.includes('image')&&(data.model===id||info?.id===id||data.id===id)){
      const edit=editEvidence(Array.isArray(info)?info:Array.isArray(info?.endpoints)?info.endpoints:[],id)
      if(edit)row.edit=edit
    }
    if(kinds.length===1&&!row.native){
      const limits=schemaLimits(kinds[0],Array.isArray(info)?info:Array.isArray(info?.endpoints)?info.endpoints:[info])
      if(limits)row.limits=limits
    }
    return [row]
  }
  const entries=Array.isArray(data)?data:data?.data??data?.models
  if(!Array.isArray(entries))throw failure(502,'无法识别模型列表，请改用单个 ID 核验')
  const records=new Map()
  for(const entry of entries){
    const key=typeof entry==='string'?entry:entry?.id
    if(!validModelId(key))continue
    const kinds=endpointKinds(typeof entry==='object'?entry:null)
    const outputs=['image','video','audio'].filter(k=>Array.isArray(entry?.output_modalities)&&entry.output_modalities.includes(k))
    const prior=records.get(key)
    const imageInput=revisionTier(key)&&Array.isArray(entry?.input_modalities)&&['text','image'].every(x=>entry.input_modalities.includes(x))&&(!prior||prior.imageInput)
    const routes=entry.endpoints??entry.routes
    const limits=kinds.length===1&&Array.isArray(routes)?schemaLimits(kinds[0],routes):undefined
    records.set(key,{id:key,imageInput,...(limits||prior?.limits?{limits:limits||prior.limits}:{}),kinds:prior?prior.kinds.filter(k=>kinds.includes(k)):kinds,
      outputs:prior?prior.outputs.filter(k=>outputs.includes(k)):outputs})
  }
  return [...records.values()].map(({id,kinds,outputs,imageInput,limits})=>({id,kinds,...(limits?{limits}:{}),...(imageInput?{imageInput:true}:{}),...(outputs.length?{outputs}:{})}))

}
