import { validModelId } from './model.mjs'

// Only the generation routes actually implemented by this host. Input modalities,
// model names, text completion support and successful login are not output evidence.
export const endpoints = Object.freeze({
  image:'images/generations', video:'video/generations', speech:'audio/speech',
})
export const kinds = Object.keys(endpoints)
export const labels = { image:'图片', video:'视频', speech:'语音' }
export const unit = { image:'元 / 张', video:'元 / 秒', speech:'元 / 千字符' }

export function endpointKinds(record) {
  const found = new Set()
  function read(value) {
    if (Array.isArray(value)) return value.forEach(read)
    if (typeof value === 'object' && value) {
      if (value.method && String(value.method).toUpperCase()!=='POST') return
      if (value.path || value.endpoint || value.route) return read(value.path || value.endpoint || value.route)
      for(const [key,item] of Object.entries(value)) {
        if (/^(?:POST )?\/?(?:v1\/)?(?:images|video|audio)\//i.test(key)) {
          if (item===true || item?.post || item?.method==='POST') read(key)
        } else if (['data','endpoints','supported_endpoints','routes','protocols','paths','apis'].includes(key)) read(item)
      }
      return
    }
    if (typeof value!=='string') return
    const path=value.trim().replace(/^POST\s+/i,'').replace(/^\/?(?:v1\/)?/,'').replace(/\/$/,'')
    for (const kind of kinds) if (path===endpoints[kind]) found.add(kind)
  }
  read(record)
  return [...found]
}

// Native routes require independent evidence from both the account directory and a model-bound POST.
export const native = {image:'generateContent',video:'content_generation/tasks'}
export const allowedRoute=(kind,value)=> (kind==="image"&&value===imageField)||value===endpoints[kind] || (!!native[kind] && value===native[kind])
export function enabledModels(channel) {
  return Object.fromEntries(kinds.map(kind=>[kind,channel.models[kind].filter(row=>
    validModelId(row.id) && allowedRoute(kind,row.endpoint) &&
    (kind!=='image'||channel.imagePath===endpoints.image)
  ).map(({id,cnyPerUnit,endpoint})=>({id,cnyPerUnit,...(endpoint===imageField?{field:imageProfile(id)}:endpoint===native[kind]?{native:true}:{})}))]))
}

export function sameConnection(a,b) {
  return !!a && !!b && a.baseUrl===b.baseUrl && a.credentialEnv===b.credentialEnv
}

// Documented image-field protocol. The ID alone never enables this adapter.
export const imageField='images/generations#image'
export function imageProfile(id){
  return {sizes:id.endsWith('5.5')?['2K']:['2K','1.5K','1K'],maxRefs:10,maxCount:1}
}
export const verifiedEndpoint=(row,kind)=>kind==='image'&&row?.native===imageField?imageField:
  row?.native===native[kind]&&native[kind]?native[kind]:endpoints[kind]
export function imageProblem(model,params,n){
  if(model?.field){
    if(!model.field.sizes.includes(params.size))return '请重新选择当前模型支持的原生尺寸'
    if(n>model.field.maxRefs)return '参考图数量超过模型上限'
  }else if(!['1024x1024','1536x1024','1024x1536'].includes(params.size))return '当前协议不支持此尺寸档位'
  if((model?.field||model?.native)&&(params.count??1)!==1)return '原生图片每次一张'
  if(model?.native&&n>5)return '参考图数量超过模型上限'
  return null
}
