// Shared protocol contracts. Templates describe a wire format, never an account entitlement.
export const aspects=['1:1','3:2','2:3','4:3','3:4','4:5','5:4','16:9','9:16','21:9']
const pixels=['1024x1024','1536x1024','1024x1536']
const presets=['1K','2K','4K']
const frame=['16:9','9:16','1:1']
// Keep the channel's token intact. 2K and 1440p are distinct wire values.
export const videoResolutions=['360p','480p','540p','576p','720p','768p','1080p','2K','1440p','4K','2160p']
export const validVideoResolution=v=>typeof v==='string'&&videoResolutions.some(r=>r.toLowerCase()===v.toLowerCase())
export const videoRatios=[...frame,...aspects.filter(r=>!frame.includes(r)),'9:21','auto']
const videoSizes=['720p','1080p']
export const declaredSeconds=Array.from({length:60},(_,i)=>i+1)
const times=Array.from({length:12},(_,i)=>i+4)
const photo=(title,path,maxRefs,options={})=>({kind:'image',title,path,maxRefs,sizes:['auto',...aspects],...options})
const video=(title,path,maxRefs,options={})=>({kind:'video',title,path,maxRefs,duration:times,resolution:videoSizes,aspectRatio:frame,...options})
const audio=(title,path,options={})=>({kind:'speech',title,path,maxRefs:0,mode:'speech',formats:['mp3'],...options})
const edit={sizes:pixels,mask:true,quality:['low','medium','high']}
const levels={tiers:presets}
export const templates={
  parts:photo('原生图文 · generateContent','models/{model}:generateContent',14,levels),
  chat:photo('对话出图 · image_config','chat/completions',14,levels),
  response:photo('Responses · 图片工具','responses',5,{sizes:['auto',...pixels],quality:edit.quality}),
  files:photo('文件编辑 · image[]','images/generations',16,edit),
  objects:photo('JSON 编辑 · images','images/generations',16,edit),
  inline:photo('JSON 生图 · image','images/generations',14,{sizes:['2K','1K','4K']}),
  array:photo('JSON 生图 · image 数组','images/generations',3,{sizes:pixels}),
  ratio:photo('自动画幅 · aspect_ratio + image','images/generations',14,levels),
  unified:photo('统一图片 · input_references','images',16,levels),
  pictureTask:photo('异步图片 · prompt + image','content_generation/tasks',14,levels),
  dimensions:video('图生视频 · image + 宽高','video/generations',1),
  framesV2:video('多模态 · v2/video_generation','v2/video_generation',5,{resolution:['768P','2K'],aspectRatio:[...frame,'21:9','4:3','3:4'],mixed:true}),
  frames:video('内容任务 · content','content_generation/tasks',5,{audio:true,resolution:['480p',...videoSizes],mixed:true}),
  clips:video('视频任务 · frame_images','videos',5,{audio:true,mixed:true}),
  clipJson:video('视频生成 · JSON','video/generations',5,{audio:true,mixed:true}),
  seconds:video('视频文件 · seconds + size','videos',1,{duration:[4,8,12],resolution:['720p'],aspectRatio:frame.slice(0,2)}),
  standard:video('视频生成 · 纯文本','video/generations',0,{resolution:['480p',...videoSizes]}),
  say:audio('语音 · audio/speech','audio/speech',{formats:['mp3','wav']}),
  directed:audio('语音 · instructions','audio/speech',{formats:['mp3','wav'],instructions:true}),
  hex:audio('语音 · t2a_v2','t2a_v2',{emotion:true}),
  voice:audio('语音 · text-to-speech','text-to-speech/{voice}',{similarity:true}),
  music:audio('音乐 · music_generation','music_generation',{mode:'music'}),
  sound:audio('音效 · sound-generation','sound-generation',{mode:'sound'}),
  transcript:audio('转写 · audio/transcriptions','audio/transcriptions',{mode:'transcript'})
}
export const modes={speech:'配音',music:'音乐',sound:'音效',transcript:'转写'}
export const charges={default:'按类型',call:'按次',minute:'按分钟',ceiling:'按次预算上界'}
export const authTypes={bearer:'Bearer',google:'x-goog-api-key',voice:'xi-api-key',key:'x-api-key'}
export function cleanRecipe(kind,spec){
  const base=Object.hasOwn(templates,spec?.type)?templates[spec.type]:null
  if(!base||base.kind!==kind)return
  const {type,refs=base.maxRefs,path=base.path,auth='bearer',charge=['music','sound','transcript'].includes(base.mode)?'call':'default'}=spec
  if(!Number.isInteger(refs)||refs<0||refs>base.maxRefs||!Object.hasOwn(authTypes,auth)||!Object.hasOwn(charges,charge)||
     (charge==='minute'&&kind!=='video')||(['music','sound','transcript'].includes(base.mode)&&charge==='default'))return
  // Only relative generation paths. Never allow a URL, redirects, query strings, or access to account endpoints.
  if(typeof path!=='string'||path.length>140||(path!==base.path&&!(type==='parts'&&path==='v1beta/models/{model}:generateContent')&&
    !/^(?:[a-zA-Z0-9_-]+\/){0,3}(?:images\/generations|chat\/completions|responses|images|video\/generations|videos|content_generation\/tasks|audio\/speech|t2a_v2|music_generation|sound-generation|audio\/transcriptions)$/.test(path)))return
  if(type==='parts'&&!['models/{model}:generateContent','v1beta/models/{model}:generateContent'].includes(path))return
  if(['voice','dimensions','frames','pictureTask','framesV2'].includes(type)&&path!==base.path)return
  if(['files','objects'].includes(type)&&!path.endsWith('images/generations'))return
  const result={type,refs,path,auth,charge}
  if(['layered','flash','small','pro','movie','short','frames','voice','eleven','narrate','mask'].includes(spec.family))result.family=spec.family
  if(Array.isArray(spec.tiers)){
    const tiers=['512px','1K','2K','4K','8K'].filter(t=>spec.tiers.includes(t))
    if(tiers.length)result.tiers=tiers
  }
  if(['image','images','image_urls','input_references'].includes(spec.field))result.field=spec.field
  if(spec.disableMask===true)result.disableMask=true
  if(kind==='video'&&['standard','framesV2'].includes(type)&&spec.audio===true)result.audio=true
  if(spec.disableAudio===true)result.disableAudio=true
  if(Array.isArray(spec.ratios)&&kind==='image'&&base.tiers){
    const ratios=aspects.filter(r=>spec.ratios.includes(r))
    if(ratios.length)result.ratios=ratios
  }
  if(spec.minRefs===1&&refs>0)result.minRefs=1
  if(typeof spec.variant==='string'&&/^[a-zA-Z0-9_-]{1,32}$/.test(spec.variant)&&type==='framesV2')result.variant=spec.variant
  return result
}
export function contract(recipe){
  if(!recipe||!Object.hasOwn(templates,recipe.type))return
  const info={...templates[recipe.type],...recipe,maxRefs:recipe.refs??templates[recipe.type].maxRefs}
  if(info.tiers&&!recipe.tiers){
    if(info.family==='layered')info.tiers=[...presets,'8K']
    if(info.family==='flash')info.tiers=['512px',...presets]
    if(info.family==='small')info.tiers=['1K']
  }
  if(info.kind==='video'&&info.family==='short')info.duration=[4,6,8]
  if(info.ratios)info.sizes=['auto',...info.ratios]
  if(info.disableAudio)info.audio=false
  if(info.disableMask)info.mask=false
  return info
}
export function videoOptions(info,limits,extra=[]){
  const fixed=['seconds','dimensions'].includes(info.type)
  const result={}
  for(const key of ['duration','aspectRatio','resolution']){
    const declared=limits?.[key]
    const defaults=info[key]
    if(!Array.isArray(declared))result[key]=defaults
    else if(key==='duration'&&!fixed&&info.family!=='short')result.duration=declaredSeconds.filter(v=>declared.includes(v))
    else if(key==='resolution'&&!fixed)result[key]=[...new Set(declared.filter(validVideoResolution))]
    else if(key==='aspectRatio'&&!fixed)result[key]=videoRatios.filter(v=>declared.includes(v))
    else result[key]=defaults.filter(v=>declared.includes(v))
  }
  if(!fixed&&extra.length){
    result.resolution=[...result.resolution]
    for(const size of extra)if(validVideoResolution(size)&&!result.resolution.some(r=>r.toLowerCase()===size.toLowerCase()))
      result.resolution.push(size)
  }
  if(!fixed&&!info.disableAudio&&(info.audio||limits?.soundtrack)){
    result.soundtrack=['default','on','off'].filter(v=>!limits?.soundtrack||limits.soundtrack.includes(v))
  }
  return result
}
export function modelOptions(model,hasRef){
  const info=contract(model?.recipe)
  if(!info)return
  const narrow=(k,list)=>model.limits?.[k]?list.filter(x=>model.limits[k].includes(x)):list
  if(info.kind==='image')return {size:hasRef?info.sizes:narrow('size',info.sizes),count:hasRef?[1]:narrow('count',[1]),
    ...(info.tiers?{tier:['default',...info.tiers]}:{}),...(info.quality?{quality:['default',...info.quality]}:{})}
  if(info.kind==='video')return videoOptions(info,model.limits,model.extraResolutions)
}
export function recipeIssue(model,params,n,mask=false){
  const info=contract(model.recipe)
  if(info.minRefs&&!n)return '此编辑模型需要一张参考图'
  if(params.soundtrack&&params.soundtrack!=='default'&&!modelOptions(model)?.soundtrack)return '请重新选择视频声音设置'
  if(n>info.maxRefs)return '当前模型最多接受 '+info.maxRefs+' 张参考图'
  if(mask&&(!n||!info.mask))return '当前协议不支持蒙版或缺少底图'
  const options=modelOptions(model,!!n)
  for(const [key,values] of Object.entries(options||{})){
    const value=params[key]??(key==='count'?1:'default')
    if(!values.includes(value))return '模型参数不兼容，请重新选择尺寸、档位或时长'
  }
  return null
}
export function validExtra(key,value){
  if(key==='quality')return ['default','low','medium','high'].includes(value)
  if(key==='tier')return ['default','512px','1K','2K','4K','8K'].includes(value)
  if(key==='soundtrack')return ['default','on','off'].includes(value)
  if(key==='emotion')return ['default','happy','sad','angry','fearful','disgusted','surprised','neutral','calm'].includes(value)
  if(key==='style')return typeof value==='string'&&value.length<=1000
  if(key==='similarity')return Number.isFinite(value)&&value>=0&&value<=1
  if(key==='mixed'||key==='useMask')return ['on','off'].includes(value)
  if(key==='slots')return Number.isInteger(value)&&value>=1&&value<=16
  if(key==='frameMode')return ['first','pair','multi'].includes(value)
  return false
}
export function audioIssue(choice,{text,speaker,speed=1,format='mp3',emotion='default',style='',similarity=.5}){
  const info=contract(choice?.recipe)||{mode:'speech',formats:['mp3']}
  const limit=info.mode==='music'?2000:info.mode==='sound'?450:info.family==='voice'&&info.type==='say'?(format==='mp3'?1000:250):3000
  if(typeof text!=='string'||!text.trim()||[...text].length>limit)return '请输入 1 至 '+limit+' 字符'
  if(info.mode==='transcript')return '请从音频面板选择待转写文件'
  if(!info.formats.includes(format)||!validExtra('style',style)||!validExtra('emotion',emotion)||!validExtra('similarity',similarity))return '请检查音频格式和高级参数'
  if(info.mode==='speech'&&(!/^[\w.-]{1,50}$/.test(speaker||'')||!speaker.replaceAll('.','')||![.8,.9,1,1.1,1.2].includes(speed)))return '请核对音色 ID 和语速'
  return null
}
