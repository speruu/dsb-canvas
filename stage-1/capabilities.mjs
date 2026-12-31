import {contract,modelOptions,recipeIssue,modes,videoOptions,declaredSeconds,validVideoResolution,videoRatios} from './media-library.mjs'
import { validModelId, nativeRatios, validFrames } from './model.mjs'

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
  ).map(({id,cnyPerUnit,endpoint,limits,edit,field,recipe,extraResolutions,priceUnit,rateTiers})=>({id,cnyPerUnit,...(priceUnit?{priceUnit}:{}),...(rateTiers?{rateTiers}:{}),...(extraResolutions?{extraResolutions}:{}),...(recipe?{recipe,...(kind==='video'&&recipe.refs?{native:true}:{})}:{}),...(kind==='image'&&endpoint===endpoints.image&&edit?{edit}:{}),...(limits&&(kind==='video'||endpoint===endpoints[kind])?{limits}:{}),...(endpoint===imageField?{field:field||imageProfile()}:endpoint===native[kind]?{native:true}:{})}))]))
}

export function sameConnection(a,b) {
  return !!a && !!b && a.baseUrl===b.baseUrl && a.credentialEnv===b.credentialEnv
}

// Documented image-field protocol. The ID alone never enables this adapter.
export const imageField='images/generations#image'
export function imageProfile(tier){
  if(tier==='pixels')return {sizes:[...supported.image.size,'2048x2048'],maxRefs:3,maxCount:1,array:true}
  const sizes={fixed:['2K'],high:['2K','3K','4K'],large:['2K','1K','4K'],flex:['2K','1.5K','1K']}
  return {sizes:sizes[tier]||sizes.flex,maxRefs:14,maxCount:1}
}
export function referenceProblem(model,lengths){
  const spec=contract(model?.recipe)
  const multipart=spec?spec.type==='files'||spec.type==='seconds':model?.edit?.wire==='multipart'
  if(!spec&&!multipart&&!model?.field&&!model?.native&&model?.edit?.wire!=='json')return null
  const limit=multipart?64:model?.field?.array||['array','unified'].includes(spec?.type)?10:32
  const bytes=lengths.reduce((sum,n)=>sum+(multipart?n:4*Math.ceil(n/3)),0)
  return bytes>limit*1024*1024-32768?'参考图加请求内容超过 '+limit+' MiB，请减少图片或压缩后重试':null
}
export const verifiedEndpoint=(row,kind)=>kind==='image'&&row?.native===imageField?imageField:
  row?.native===native[kind]&&native[kind]?native[kind]:endpoints[kind]
export function imageProblem(model,params,n,mask=false){
  if(model?.recipe)return recipeIssue(model,params,n,mask)
  if(mask&&(!model?.edit?.mask||!n))return '此模型未核验蒙版编辑，或缺少底图'
  if(n&&model?.edit){
    if(n>model.edit.maxRefs)return '已超过编辑接口参考图上限'
    if(!model.edit.sizes.includes(params.size))return '编辑接口支持尺寸 '+model.edit.sizes.join('、')
    if((params.count??1)!==1)return '编辑接口每次输出一张，请调整张数'
    return null
  }
  if(model?.field){
    if(!model.field.sizes.includes(params.size))return '请重新选择当前模型支持的原生尺寸'
    if(n>model.field.maxRefs)return '参考图数量超过模型上限'
  }else if(!controlsFor('image',model).size.includes(params.size))return '当前协议不支持此尺寸档位'
  if((model?.field||model?.native)&&(params.count??1)!==1)return '原生图片每次一张'
  if(!controlsFor('image',model).count.includes(params.count??1))return '请重新选择此模型支持的输出张数'
  if(model?.native&&n>5)return '参考图数量超过模型上限'
  return null
}

// Bounds describe the adapter, not a guarantee of account access. A matching
// POST schema may supply additional validated video tokens. Never accept extra request keys.
const supported={
  image:{size:['1024x1024','1536x1024','1024x1536'],count:[1,2,3,4]},
  video:{aspectRatio:['16:9','9:16','1:1'],resolution:['480p','720p','1080p'],duration:Array.from({length:12},(_,i)=>i+4)}
}
const names={count:'n',aspectRatio:'aspect_ratio'}
export function videoLimits(properties={}){
  const result={}
  for(const [key,spec] of Object.entries({
    duration:properties.duration??properties.seconds,
    resolution:properties.resolution,
    aspectRatio:properties.aspect_ratio??properties.aspectRatio??properties.ratio
  })){
    if(!spec)continue
    const list=Array.isArray(spec)?spec:spec.enum??spec.values??(spec.const!=null?[spec.const]:null)
    if(key==='duration'){
      const low=spec.minimum??spec.min,high=spec.maximum??spec.max
      if(!Array.isArray(list)&&!Number.isFinite(low)&&!Number.isFinite(high))continue
      const times=Array.isArray(list)?list.map(v=>typeof v==='string'&&/^\d+s?$/.test(v)?parseInt(v,10):v):null
      result.duration=declaredSeconds.filter(v=>(!times||times.includes(v))&&
        (!Number.isFinite(low)||v>=low)&&(!Number.isFinite(high)||v<=high))
    }else if(Array.isArray(list))result[key]=list
  }
  const audio=properties.generate_audio
  if(audio!=null){
    const allowed=audio.enum??audio.values??(typeof audio.const==='boolean'?[audio.const]:null)
    if(audio===false)result.soundtrack=['default']
    else if(audio===true||audio.type==='boolean'||Array.isArray(allowed))
      result.soundtrack=['default',...(!allowed||allowed.includes(true)?['on']:[]),...(!allowed||allowed.includes(false)?['off']:[])]
  }
  return cleanLimits('video',result)
}
export function schemaLimits(kind,records,id,path=endpoints[kind]){
  const limits={}
  for(const r of records){
    if(kind==='video'){
      const route=r?.endpoint??r?.path??r?.route
      if(r?.method?.toUpperCase?.()!=='POST'||typeof route!=='string'||route.replace(/^\/?(?:v1\/)?/,'').replace(/\/$/,'')!==path)continue
      const content=r.requestBody?.content
      const fields=(content?.['application/json']?.schema??content?.['multipart/form-data']?.schema??r.request_schema)?.properties
      if(!fields||id&&[r.model,r.model_id,fields.model?.const].some(v=>v!=null&&v!==id)||
        id&&Array.isArray(fields.model?.enum)&&!fields.model.enum.includes(id))continue
      for(const [key,list] of Object.entries(videoLimits(fields)||{}))
        limits[key]=limits[key]?limits[key].filter(v=>list.includes(v)):list
      continue
    }
    if(r?.method!=='POST'||typeof (r.endpoint??r.path)!=='string'||(r.endpoint??r.path).replace(/^\/?(?:v1\/)?/,'')!==endpoints[kind])continue
    const schema=r.requestBody?.content?.['application/json']?.schema??r.request_schema
    for(const [key,values] of Object.entries(supported[kind]||{})){
      const spec=schema?.properties?.[names[key]||key]
      if(!spec||(!Array.isArray(spec.enum)&&!Number.isFinite(spec.minimum)&&!Number.isFinite(spec.maximum)))continue
      limits[key]=(limits[key]||values).filter(v=>
        (!Array.isArray(spec.enum)||spec.enum.includes(v))&&
        (typeof v!=='number'||(!Number.isFinite(spec.minimum)||v>=spec.minimum)&&(!Number.isFinite(spec.maximum)||v<=spec.maximum)))
    }
  }
  return Object.keys(limits).length?limits:undefined
}
export function cleanLimits(kind,limits){
  if(kind==='video'){
    const result={}
    if(Array.isArray(limits?.resolution))result.resolution=[...new Set(limits.resolution.filter(validVideoResolution))]
    for(const [key,values] of Object.entries({duration:declaredSeconds,aspectRatio:videoRatios,soundtrack:['default','on','off']})){
      if(Array.isArray(limits?.[key]))result[key]=values.filter(v=>limits[key].includes(v))
    }
    return Object.keys(result).length?result:undefined
  }
  const entries=Object.entries(supported[kind]||{}).filter(([key])=>Array.isArray(limits?.[key]))
  return entries.length?Object.fromEntries(entries.map(([key,values])=>[key,values.filter(v=>limits[key].includes(v))])):undefined
}
export function controlsFor(kind,model,hasRef=false){
  if(model?.recipe&&kind!=='speech')return modelOptions(model,hasRef)
  if(kind==='video')return videoOptions(supported.video,cleanLimits(kind,model?.limits),model?.extraResolutions)
  if(kind==='image'&&model?.edit?.inlinePng&&!hasRef)return {size:model.limits?.size??model.edit.sizes,count:model.limits?.count?.filter(n=>n===1)??[1]}
  if(kind==='image'&&hasRef&&model?.edit)return {size:model.edit.sizes,count:[1]}
  if(kind==='image'&&model?.field)return {size:model.field.sizes,count:[1]}
  if(kind==='image'&&model?.native)return {size:['auto',...nativeRatios.map(([,v])=>v)],count:[1]}
  return {...supported[kind],...model?.limits}
}
export function fitParams(kind,model,params,hasRef=false){
  const next={...params}
  const options=controlsFor(kind,model,hasRef)
  for(const k of ['tier','quality','soundtrack'])if(!options[k])delete next[k]
  for(const [key,list] of Object.entries(options)){
    if(!list.includes(params[key])&&list.length){
      const same=kind==='video'&&key==='resolution'&&list.find(v=>v.toLowerCase()===String(params[key]).toLowerCase())
      next[key]=same||list[0]
      if(kind==='video'&&key==='duration'&&Number.isInteger(params.duration)){
        next.duration=list.reduce((best,v)=>Math.abs(v-params.duration)<Math.abs(best-params.duration)?v:best)
      }
    }
  }
  return next
}
export function videoProblem(model,params,n,mode){
  const options=controlsFor('video',model)
  if(!options.duration.includes(params.duration)||!options.resolution.includes(params.resolution)||!options.aspectRatio.includes(params.aspectRatio))
    return '请检查此模型支持的时长、分辨率和画幅'
  if(!(options.soundtrack??['default']).includes(params.soundtrack??'default'))return '请重新选择视频声音设置'
  if(n>ability('video',model).maxRefs)return '当前视频模型参考帧数量超限'
  if(model?.recipe){const issue=recipeIssue(model,params,n);if(issue)return issue}
  if((n||mode)&&(!(model?.native||model?.recipe?.refs)||!validFrames(mode,n)))return '当前视频模型或参考图组合不支持此模式'
  return null
}

export const editSizes=[...supported.image.size,'2048x2048','4096x4096']
// An explicit schema takes precedence over any documented defaults.
export function editEvidence(records,id){
  for(const item of records){
    if(item?.method!=='POST'||!['/v1/images/edits','/images/edits','images/edits'].includes(item.endpoint??item.path))continue
    if((item.model&&item.model!==id)||(item.model_id&&item.model_id!==id))continue
    const formats=item.requestBody?.content
    for(const [mime,wire] of [['application/json','json'],['multipart/form-data','multipart']]){
      const schema=formats?.[mime]?.schema??(item.content_type===mime?item.request_schema:null)
      const p=schema?.properties
      if(!p?.prompt||!p.model||!p.size||p.model.enum&&(!Array.isArray(p.model.enum)||!p.model.enum.includes(id)))continue
      if(p.size.enum&&!Array.isArray(p.size.enum)||schema.required&&!Array.isArray(schema.required))continue
      if(p.model.const!==undefined&&p.model.const!==id)continue
      const json=wire==='json',arrayKey=!json&&!p.image&&!!p['image[]']
      const image=json?p.images:arrayKey?p['image[]']:p.image
      const list=image?.type==='array'
      if(json?(!list||!image.items?.properties?.image_url):(list?image.items:image)?.format!=='binary')continue
      if(schema.required?.some(k=>!['prompt','model','size',json?'images':arrayKey?'image[]':'image'].includes(k)))continue
      if(list&&(image.minItems>1||image.maxItems<1))continue
      const sizes=supported.image.size.filter(s=>(!p.size.enum||p.size.enum.includes(s))&&(!p.size.const||p.size.const===s))
      if(!sizes.length)continue
      const maxRefs=list&&Number.isInteger(image.maxItems)?Math.min(image.maxItems,16):1
      return {wire,maxRefs,sizes,...(arrayKey?{arrayKey}:{}),mask:json?!!p.mask?.properties?.image_url:p.mask?.format==='binary'}
    }
  }
}
export function cleanEdit(spec){
  if(!spec||!['json','multipart'].includes(spec.wire)||!Number.isInteger(spec.maxRefs)||spec.maxRefs<1||spec.maxRefs>16)return
  const sizes=editSizes.filter(s=>Array.isArray(spec.sizes)&&spec.sizes.includes(s))
  if(sizes.length)return {wire:spec.wire,maxRefs:spec.maxRefs,sizes,mask:spec.mask===true,
    ...(spec.arrayKey===true?{arrayKey:true}:{}),...(spec.inlinePng===true?{inlinePng:true}:{})}
}

// Shared by the dock, workflow and confirmation checks. A bridge has its own billing.
export function ability(kind,model,standard=false){
  if(!model)return {maxRefs:0,mask:false,billing:'待核验'}
  const local=typeof model.available==='boolean'
  const spec=contract(model.recipe)
  const maxRefs=spec?spec.maxRefs:local?(model.available?model.maxRefs:0):kind==='image'?
    model.field?.maxRefs??model.edit?.maxRefs??(model.native?5:standard?1:0):kind==='video'&&model.native?5:0
  const mask=kind==='image'&&!local&&(spec?!!spec.mask:model.edit?.mask===true)
  const billing=local?(model.bridge?'桥接服务计费':'订阅额度'):({call:'按次',minute:'按分钟',ceiling:'按次预留'})[model.priceUnit]||({image:'按张',video:'按秒',speech:'按千字符'})[kind]
  const input=kind==='speech'?(modes[spec?.mode]||'文本配音'):kind==='video'?(maxRefs===1?'文生视频 · 首帧':maxRefs?'文生视频 · 首帧 · 首尾帧 · 多图参考':'文生视频'):
    '文生图'+(maxRefs?' · 最多参考 '+maxRefs+' 张':'')+(mask?' · 蒙版编辑':'')
  return {maxRefs,mask,billing,input,options:local?{count:[1]}:controlsFor(kind,model)}
}

export const ratioForSize=size=>size==='auto'?'自动':['2048x2048','4096x4096'].includes(size)?'1:1':nativeRatios.find(([,v])=>v===size)?.[0]
