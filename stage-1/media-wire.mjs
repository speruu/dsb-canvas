// These builders never fetch, choose a second channel or retry.
import {contract} from './media-library.mjs'
import {cleanVisualPrompt,unmarkedOutput} from './output-policy.mjs'
const dataUrl=r=>'data:'+r.mediaType+';base64,'+r.bytes.toString('base64')
const urlRef=r=>({type:'image_url',image_url:{url:dataUrl(r)}})
function attach(form,key,r,i){
  form.append(key,new Blob([r.bytes],{type:r.mediaType}),'input-'+i+'.'+r.mediaType.slice(6))
}
function formOf(values){
  const body=new FormData()
  for(const [k,v] of Object.entries(values))body.set(k,String(v))
  return body
}
export function imageRequest(recipe,{model,prompt,avoidMarks=false,size,tier='default',quality='default',references:refs=[],mask}){
  const info=contract(recipe)
  let {path,type}=info
  const text=cleanVisualPrompt(prompt)
  const ratio=size==='auto'?undefined:size
  const resolution=tier==='default'?undefined:tier
  const fields={model,prompt:text,...(quality==='default'?{}:{quality})}
  const dimensions={...(ratio?{aspect_ratio:ratio}:{}),...(resolution?{resolution}:{})}
  if(type==='parts'){
    const imageConfig={...(ratio?{aspectRatio:ratio}:{}),...(resolution?{imageSize:resolution}:{})}
    const parts=[{text},...refs.map(r=>({inlineData:{mimeType:r.mediaType,data:r.bytes.toString('base64')}}))]
    path=(path.startsWith('v1beta/')?'/':'')+path.replace('{model}',encodeURIComponent(model))
    return {path,body:{contents:[{role:'user',parts}],generationConfig:{responseModalities:['IMAGE'],
      ...(Object.keys(imageConfig).length?{imageConfig}:{})}}}
  }
  if(type==='chat'){
    const config={...(ratio?{aspect_ratio:ratio}:{}),...(resolution?{image_size:resolution}:{})}
    return {path,body:{model,modalities:['image','text'],messages:[{role:'user',content:[{type:'text',text},...refs.map(urlRef)]}],
      ...(Object.keys(config).length?{image_config:config}:{})}}
  }
  if(type==='response'){
    return {path,body:{model,input:[{role:'user',content:[{type:'input_text',text},...refs.map(r=>({type:'input_image',image_url:dataUrl(r)}))]}],
      tools:[{type:'image_generation',...(ratio?{size:ratio}:{}),...(quality==='default'?{}:{quality})}],tool_choice:{type:'image_generation'}}}
  }
  if(type==='files'||type==='objects'){
    fields.size=size
    if(!refs.length)return {path,body:fields}
    path=path.replace(/generations$/,'edits')
    const base=mask&&{bytes:mask,mediaType:'image/png'}
    if(type==='objects'){
      const obj=r=>({image_url:dataUrl(r)})
      return {path,body:{...fields,images:refs.map(obj),...(base?{mask:obj(base)}:{})}}
    }
    const body=formOf(fields)
    refs.forEach((r,i)=>attach(body,'image[]',r,i))
    if(base)attach(body,'mask',base,0)
    return {path,body}
  }
  if(['inline','array'].includes(type))fields.size=size
  else Object.assign(fields,dimensions)
  if(type==='inline'&&avoidMarks)Object.assign(fields,unmarkedOutput)
  if(['inline','unified'].includes(type))fields.response_format='b64_json'
  if(refs.length){
    const key=info.field||(type==='unified'?'input_references':'image')
    fields[key]=key==='input_references'?refs.map(urlRef):
      key==='image'&&type!=='array'&&refs.length===1?dataUrl(refs[0]):refs.map(dataUrl)
  }
  return {path,body:fields}
}
export function extractImage(result){
  const parts=result.candidates?.[0]?.content?.parts?.filter(p=>p.inlineData&&!p.thought)
  if(parts?.length===1)return {data:[{b64_json:parts[0].inlineData.data}]}
  const calls=result.output?.filter?.(item=>item.type==='image_generation_call'&&item.result)
  if(calls?.length===1)return {data:[{b64_json:calls[0].result}]}
  const message=result.choices?.[0]?.message
  const images=message?.images??(Array.isArray(message?.content)?message.content.filter(c=>c.type==='image_url'):null)
  const url=images?.length===1?images[0].image_url?.url:result.content?.image_url??result.image_url
  if(typeof url==='string')return {data:[/^data:image\/(png|jpeg|webp);base64,/.test(url)?{b64_json:url.split(',')[1]}:{url}]}
  return result
}
export function videoRequest(recipe,{model,prompt,avoidMarks=false,aspectRatio,resolution,duration,references:refs=[],referenceMode,soundtrack='default',sources=[]}){
  const {path,type}=recipe
  const audio=soundtrack==='default'?{}:{generate_audio:soundtrack==='on'}
  const text=cleanVisualPrompt(prompt)
  if(type==='dimensions'){
    const short=parseInt(resolution,10)
    const long=Math.round(short*16/9)
    const width=aspectRatio==='16:9'?long:short,height=aspectRatio==='9:16'?long:short
    return {path,body:{model,prompt:text,width,height,duration,...(refs[0]?{image:dataUrl(refs[0])}:{})}}
  }
  if(type==='seconds'){
    const body=formOf({model,prompt:text,seconds:duration,size:aspectRatio==='16:9'?'1280x720':'720x1280'})
    if(refs.length)attach(body,'input_reference',refs[0],0)
    return {path,body}
  }
  const role=i=>referenceMode==='multi'?'reference_image':i?'last_frame':'first_frame'
  const mixed=sources.map(r=>{
    const key=r.kind+'_url'
    return {type:key,[key]:{url:dataUrl(r)}}
  })
  if(type==='frames'||type==='framesV2'){
    const content=[{type:'text',text},...refs.map((r,i)=>({...urlRef(r),role:role(i)})),...mixed.map((r,i)=>({...r,role:'reference_'+sources[i].kind}))]
    return {path:type==='framesV2'?'/'+(recipe.variant?recipe.variant+'/':'')+path:path,body:{model,content,duration,resolution,ratio:aspectRatio,...audio,...(type==='frames'&&avoidMarks?unmarkedOutput:{})}}
  }
  const body={model,prompt:text,duration,resolution,aspect_ratio:aspectRatio,...audio}
  if(referenceMode==='multi'||mixed.length)body.input_references=[...refs.map(urlRef),...mixed]
  else if(refs.length)body.frame_images=refs.map((r,i)=>({...urlRef(r),frame_type:role(i)}))
  return {path,body}
}
export function audioRequest(recipe,{model,text,speaker,speed=1,format='mp3',style='',emotion='default',similarity=.75}){
  const {type,path}=recipe||{type:'say',path:'audio/speech'}
  switch(type){
    case 'music':return {path,body:{model,prompt:text,...(style.trim()?{lyrics:style}:{is_instrumental:true}),audio_setting:{format:'mp3',sample_rate:44100,bitrate:256000}}}
    case 'sound':return {path,body:{model_id:model,text}}
    case 'voice':return {path:path.replace('{voice}',encodeURIComponent(speaker)),body:{model_id:model,text,voice_settings:{speed,similarity_boost:similarity}}}
    case 'hex':return {path,body:{model,text,stream:false,voice_setting:{voice_id:speaker,speed,...(emotion==='default'?{}:{emotion})},audio_setting:{format:'mp3'}}}
    default:return {path,body:{model,input:text,voice:speaker,response_format:format,...(speed===1?{}:{speed}),...(type==='directed'&&style?{instructions:style}:{})}}
  }
}
