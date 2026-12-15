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
export const allowedRoute=(kind,value)=>value===endpoints[kind] || (!!native[kind] && value===native[kind])
export function enabledModels(channel) {
  return Object.fromEntries(kinds.map(kind=>[kind,channel.models[kind].filter(row=>
    validModelId(row.id) && allowedRoute(kind,row.endpoint) &&
    (kind!=='image'||channel.imagePath===endpoints.image)
  ).map(({id,cnyPerUnit,endpoint})=>({id,cnyPerUnit,...(endpoint===native[kind]?{native:true}:{})}))]))
}

export function sameConnection(a,b) {
  return !!a && !!b && a.baseUrl===b.baseUrl && a.credentialEnv===b.credentialEnv
}
