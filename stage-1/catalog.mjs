import { endpointKinds } from './capabilities.mjs'
import { validModelId } from './model.mjs'
import { failure } from './store.mjs'

export async function readCatalog(baseUrl, credential, id, transport=globalThis.fetch) {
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
    return [{id,kinds:endpointKinds(info)}]
  }
  const entries=Array.isArray(data)?data:data?.data??data?.models
  if(!Array.isArray(entries))throw failure(502,'无法识别模型列表，请改用单个 ID 核验')
  const records=new Map()
  for(const entry of entries){
    const key=typeof entry==='string'?entry:entry?.id
    if(!validModelId(key))continue
    const kinds=endpointKinds(typeof entry==='object'?entry:null)
    if(records.has(key))records.set(key,records.get(key).filter(k=>kinds.includes(k)))
    else records.set(key,kinds)
  }
  return [...records].map(([id,kinds])=>({id,kinds}))
}
