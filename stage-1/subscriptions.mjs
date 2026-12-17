import { configuredCLIs } from './cli-runtime.mjs'
import { cleanVisualPrompt } from './output-policy.mjs'
import { isAbsolute, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { stat } from 'node:fs/promises'
import { localImageStatus, generateLocalImage } from './local-image.mjs'
import { readCatalog } from './catalog.mjs'
import { boundedBytes, validPng } from './provider.mjs'
import { validModelId } from './model.mjs'

const hash = value => createHash('sha256').update(value).digest('hex').slice(0,18)

// Only the host process can opt in a named profile. The UI receives no paths or credentials.
export function subscriptionSources(env=process.env,transport=globalThis.fetch) {
  const providers=[{id:'codex',name:'Codex',maxRefs:5,status:()=>localImageStatus(),generate:job=>generateLocalImage(job)}]
  const canonical=path=>process.platform==='win32'?resolve(path).toLowerCase():resolve(path)
  const homes=new Set([canonical(env.CODEX_HOME||resolve(homedir(),'.codex'))])
  for(const key of Object.keys(env).sort()){
    const match=/^DSB_(CODEX_HOME|IMAGE_BRIDGE)_([A-Z][A-Z0-9_]{0,23})$/.exec(key)
    if(!match||providers.length>=9)continue
    const [,kind,alias]=match
    const value=env[key]?.trim()
    if(!value)continue
    if(kind==='CODEX_HOME'){
      if(!isAbsolute(value)||homes.has(canonical(value)))continue
      const home=resolve(value)
      homes.add(canonical(home))
      providers.push({
        id:'codex-'+hash(alias+':'+home),name:'Codex · '+alias,maxRefs:5,
        status:async()=> (await stat(home)).isDirectory()?localImageStatus(home):{available:false},
        generate:job=>generateLocalImage(job,home),
      })
      continue
    }
    // Fixed loopback host, never arbitrary commands/URLs. Each bridge must explicitly
    // opt into a named model and use a dedicated credential, distinct from paid channels.
    const [port,model,...rest]=value.split('/')
    const credential=env['DSB_BRIDGE_AUTH_'+alias]?.trim()
    const id='bridge-'+hash(alias+':'+value)
    const modelId=[model,...rest].join('/')
    if(!/^\d{4,5}$/.test(port)||Number(port)<1024||Number(port)>65535||!validModelId(modelId)||
       !credential||!/^[!-~]+$/.test(credential)){
      providers.push({id,name:alias,bridge:true,maxRefs:0,status:async()=>({available:false,reason:'请检查桥接端口、模型和专用凭据'})})
      continue
    }
    const base='http://localhost:'+port+'/v1'
    async function inspect(){
      const records=await readCatalog(base,credential,null,transport)
      const record=records.find(r=>r.id===modelId)
      if(!record)return {available:false,reason:'未找到指定的桥接模型'}
      const detail=record.kinds.length?record:(await readCatalog(base,credential,modelId,transport))[0]
      return detail.kinds.includes('image')?{available:true,reason:'图片接口已识别，费用以桥接服务为准'}:
        {available:false,reason:'未确认图片生成接口'}
    }
    providers.push({
      id,name:alias+' · '+modelId,bridge:true,maxRefs:0,status:inspect,
      async generate({prompt,ratio,references}){
        if(references.length)throw Error('Reference input unsupported')
        const response=await transport(base+'/images/generations',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(180000),
          headers:{authorization:'Bearer '+credential,'content-type':'application/json'},
          body:JSON.stringify({model:modelId,prompt:cleanVisualPrompt(prompt)+'\nAspect ratio: '+ratio,n:1,response_format:'b64_json'}),
        })
        if(!response.ok)throw Error('Image bridge unavailable')
        const {data}=JSON.parse((await boundedBytes(response,30*1024*1024)).toString('utf8'))
        const encoded=data?.[0]?.b64_json
        if(!Array.isArray(data)||data.length!==1||typeof encoded!=='string')throw Error('Image response missing')
        const bytes=Buffer.from(encoded,'base64')
        if(bytes.length>20*1024*1024||bytes.toString('base64')!==encoded||!validPng(bytes))throw Error('Invalid PNG')
        return {bytes,mediaType:'image/png'}
      },
    })
  }
  return [...providers,...configuredCLIs(env)]
}
