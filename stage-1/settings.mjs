import { writeFile, mkdir, rename, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseChannel, fingerprint, loadChannel } from './channel.mjs'
import { failure, sniff, uploadLimit } from './store.mjs'

const prefix = /^DSB_CANVAS_[A-Z0-9_]{1,55}$/
function clean(c) {
  if(c.state !== 'configured')return null
  const { baseUrl, credentialEnv, concurrency, maxRunCny, models, imagePath, imageFormat }=c
  return {protocol:'compatible-v1',baseUrl,credentialEnv,concurrency,maxRunCny,models,imagePath,imageFormat}
}
function describe(c) {
  const config=clean(c), key=config&&process.env[c.credentialEnv]?.trim()
  return {config,ready:!!key,invalid:c.state==='config_invalid',
    revision:fingerprint(JSON.stringify([c,key?fingerprint(key):null]))}
}
export function settingsRoutes({route,projectRoute,readJson,json,dataRoot,configFile,updateProvider}){
  if(!configFile)return []
  const file=configFile instanceof URL?fileURLToPath(configFile):configFile
  let saving=false, speaking=false
  return [
    route('GET','/settings',async()=>json(describe(await loadChannel(file)))),
    route('POST','/save-settings',async req=>{
      const {revision,config}=await readJson(req)
      if(saving||speaking)throw failure(409,'渠道正在使用，请稍后保存')
      saving=true
      try{
        const old=await loadChannel(file)
        if(revision!==describe(old).revision||old.state==='config_invalid')throw failure(409,'配置已更改或文件无效，未覆盖原文件')
        const next=parseChannel(config)
        if(next.state!=='configured'||next.maxRunCny==null)throw failure(400,'请核对 HTTPS 基址、模型、价格与预算，地址须以 /v1 结尾')
        if(!prefix.test(next.credentialEnv)&&!(next.credentialEnv===old.credentialEnv && next.baseUrl===old.baseUrl))
          throw failure(400,'请使用 DSB_CANVAS_ 开头的专用环境变量名')
        if(next.models.image.concat(next.models.video,next.models.speech).some(x=>x.cnyPerUnit==null))
          throw failure(400,'所有模型须手动填写单价')
        await mkdir(dirname(file),{recursive:true})
        if(old.state==='configured')await writeFile(file+'.'+randomUUID()+'.bak',await readFile(file),{flag:'wx',mode:0o600})
        const temp=file+'.'+randomUUID()+'.tmp'
        await writeFile(temp,JSON.stringify(clean(next),null,2)+'\n',{flag:'wx',mode:0o600})
        await rename(temp,file)
        updateProvider(next)
        return json(describe(next))
      }finally{saving=false}
    }),
    projectRoute('POST','/speech',async(req,{store,view,folder})=>{
      const {text,model,voice,confirmed,operationId,revision}=await readJson(req)
      if(confirmed!==true||typeof text!=='string'||!text.trim()||text.length>3000||
        !/^[\w.-]{1,50}$/.test(voice)||!/^[a-f0-9-]{36}$/.test(operationId))throw failure(400,'请检查文本、音色和确认状态')
      if(saving||speaking)throw failure(409,'已有任务正在处理')
      speaking=true
      try{
        const c=await loadChannel(file)
        const choice=c.models.speech.find(m=>m.id===model)
        if(!choice||choice.cnyPerUnit==null||!describe(c).ready||revision!==describe(c).revision)throw failure(409,'语音模型未就绪或配置已变化')
        const cents=Math.ceil([...text].length*choice.cnyPerUnit/10)
        if(c.maxRunCny!=null&&cents>Math.round(c.maxRunCny*100))throw failure(409,'语音估算超过单次预算')
        const dir=join(folder||dataRoot,'speech-receipts')
        await mkdir(dir,{recursive:true})
        const receipt=join(dir,operationId+'.json')
        const intent={operationId,model,cents,createdAt:new Date().toISOString(),status:'submitted'}
        try{await writeFile(receipt,JSON.stringify(intent),{flag:'wx',mode:0o600})}
        catch{throw failure(409,'提交凭据不可写或任务已提交，未重复请求')}
        try{
          const response=await fetch(c.baseUrl+'/audio/speech',{method:'POST',redirect:'error',signal:AbortSignal.timeout(90000),
            headers:{authorization:'Bearer '+process.env[c.credentialEnv].trim(),'content-type':'application/json'},
            body:JSON.stringify({model,voice,input:text,response_format:'mp3'})})
          if(!response.ok)throw Error()
          let size=0;const parts=[]
          for await(const block of response.body){size+=block.length;if(size>uploadLimit)throw Error();parts.push(block)}
          const bytes=Buffer.concat(parts)
          if(sniff(bytes)[1]!=='audio/mpeg')throw Error()
          const result=await store.importFile('配音-'+operationId.slice(0,8)+'.mp3',bytes)
          await writeFile(receipt,JSON.stringify({...intent,status:'completed',versionId:result.versionId}))
          return json({versionId:result.versionId,document:view(result.document)})
        }catch{throw failure(502,'未确认语音交付，请先核对服务商账单与素材库。不会自动重试。')}
      }finally{speaking=false}
    }),
  ]
}
