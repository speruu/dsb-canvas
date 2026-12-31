import {readPrices} from './price-source.mjs'
import { writeFile, mkdir, readFile } from 'node:fs/promises'
import {createHash} from 'node:crypto'
import { join } from 'node:path'
import { parseChannel } from './channel.mjs'
import { profiles } from './profiles.mjs'
import {revisionTier,editProfile} from './image-revisions.mjs'
import { endpoints, verifiedEndpoint, imageField, allowedRoute, kinds, enabledModels, sameConnection, labels } from './capabilities.mjs'
import {hint} from './families.mjs'
import {validModelId} from './model.mjs'
import {cleanRecipe,contract,audioIssue} from './media-library.mjs'
import {createProvider} from './provider.mjs'
import {submissionQuote} from './budget.mjs'
import { readCatalog } from './catalog.mjs'
import { failure } from './store.mjs'

const prefix = /^DSB_CANVAS_[A-Z0-9_]{1,55}$/
export function settingsRoutes({route,projectRoute,readJson,json,dataRoot,configFile,updateProvider}){
  if(!configFile)return []
  const load=()=>profiles(configFile)
  let saving=false, speaking=false, querying=false
  const proofs=new Map()
  const needsDetails=row=>!row.recipe&&!row.native&&!row.edit&&!row.noImages&&
    (revisionTier(row.id)||editProfile(row.id)||row.imageInput)
  let directory
  const credential=c=>process.env[c.credentialEnv]?.trim()
  function checkedConfig(old,next,session,manual=[]){
    if(!Array.isArray(manual))throw failure(400,'请检查协议确认')
    const same=sameConnection(old,next)
    const now=Date.now()
    const used=new Set()
    for(const kind of kinds){
      const oldRows=old.models[kind]
      for(const row of next.models[kind]){
        if(used.has(row.id))throw failure(400,'同一个模型 ID 只能归入一个生成类型')
        used.add(row.id)
        const prior=same&&oldRows.find(m=>m.id===row.id)
        const evidence=same&&proofs.get(row.id)
        // The renderer cannot grant itself an endpoint by sending an endpoint field.
        const requested=row.endpoint
        delete row.endpoint
        delete row.limits
        delete row.edit
        const recipe=row.recipe
        delete row.recipe
        delete row.field
        const valid=evidence?.session===session&&evidence.until>now&&evidence.kinds.includes(kind)
        if(same&&recipe&&(manual.includes(row.id)||prior?.recipe&&JSON.stringify(prior.recipe)===JSON.stringify(recipe))){
          if(!cleanRecipe(kind,recipe))throw failure(400,'协议设置无效')
          if(recipe.type==='parts'&&(!/^[\w.-]+$/.test(row.id)||recipe.path?.startsWith('v1beta/')&&new URL(next.baseUrl).pathname!=='/v1'))
            throw failure(400,'原生图文需要不含路径的模型 ID。跨版本接口需使用 /v1 根路径。')
          row.endpoint=endpoints[kind]
          row.recipe=recipe
          if(valid&&evidence.limits)row.limits=evidence.limits
          else if(prior?.limits)row.limits=prior.limits
          continue
        }
        if(evidence && evidence.session===session && evidence.until>now){
          if(evidence.kinds.includes(kind))row.endpoint=verifiedEndpoint(evidence,kind)
          else if(!prior)throw failure(409,'该模型不支持'+labels[kind]+'生成接口')
        }else if(allowedRoute(kind,prior?.endpoint)&&requested===prior.endpoint)row.endpoint=prior.endpoint
        else if(!prior||requested)throw failure(409,'请先核验模型接口，再添加到相应分类')
        if(kind==='video'&&row.endpoint&&row.endpoint!==endpoints[kind]&&(prior?.limits||valid&&evidence.limits)){
          row.limits={...prior?.limits,...(valid?evidence.limits:{})}
        }
        if(row.endpoint===endpoints[kind]){
          const mapping=valid?evidence.recipe:prior?.recipe
          if(mapping)row.recipe=mapping
          const limits=evidence?.session===session&&evidence.until>now&&evidence.kinds.includes(kind)?evidence.limits:undefined
          const proof=evidence?.session===session&&evidence.until>now?evidence:null
          const edit=proof?.checkedEdit?proof.edit:prior?.edit
          if(kind==='image'&&edit&&!row.recipe)row.edit=edit
          if(prior?.limits||limits)row.limits={...prior?.limits,...limits}
        }
        if(row.endpoint===imageField&&(!same||!revisionTier(row.id)))throw failure(409,'图片协议未核验')
        if(kind==='image'&&next.imagePath!==endpoints.image)throw failure(409,'当前图片路径未适配，请选择标准图片生成路径')
      }
    }
    return next
  }
  return [
    route('POST','/suggest-template',async req=>{
      const {id,kind}=await readJson(req)
      if(!validModelId(id)||!kinds.includes(kind))throw failure(400,'请检查模型 ID')
      return json({recipe:hint(kind,id)})
    }),
    route('GET','/settings',async req=>json((await load()).describe(new URL(req.url).searchParams.get('profile')??undefined))),
    route('POST','/model-prices',async req=>{
      const {profile,revision,kind,ids,site,publicPath}=await readJson(req)
      if(!kinds.includes(kind)||!Array.isArray(ids)||!ids.length||ids.length>100||!ids.every(validModelId))
        throw failure(400,'请选择需要同步的模型')
      if(saving||querying)throw failure(409,'渠道正在使用，请稍后再试')
      querying=true
      try{
        const book=await load()
        const before=book.describe(profile)
        const {channel}=book.select(profile)
        if(before.invalid||before.revision!==revision||channel.state!=='configured')
          throw failure(409,'请先保存连接，再读取价格')
        const models=[...new Set(ids)].map(id=>({id,kind}))
        const offers=await readPrices(channel,credential(channel),models,site===true,undefined,publicPath)
        if((await load()).describe(profile).revision!==revision)throw failure(409,'渠道已变化，请重新读取')
        return json({offers})
      }finally{querying=false}
    }),
    route('POST','/model-catalog',async req=>{
      const {revision,id,filter,profile,detail,section}=await readJson(req)
      if(filter!=null&&(typeof filter!=='string'||filter.length>200||filter.trim().length<2||id!=null))throw failure(400,'请输入至少两个字符的搜索词')
      if(saving||querying)throw failure(409,'正在处理渠道配置，请稍后再试')
      querying=true
      try{
        const book=await load()
        if(book.describe(profile).invalid)throw failure(409,'渠道配置异常')
        const {channel}=book.select(profile)
        if(channel.state!=='configured'||revision!==book.describe(profile).revision)
          throw failure(409,'请先保存渠道连接，或刷新设置')
        const key=credential(channel)
        if(!key||!/^[!-~]+$/.test(key))throw failure(409,'未检测到有效的渠道凭据')
        const current=()=>directory?.session===revision&&directory.until>Date.now()
        if((id==null&&filter==null)||!current()){
          const list=await readCatalog(channel.baseUrl,key,null,globalThis.fetch,null,section==='image'||section==='video'?section:null)
          if(!current())proofs.clear()
          else if(section==='image'||section==='video')for(const r of list)proofs.delete(r.id)
          directory={session:revision,until:Date.now()+15*60*1000,rows:new Map(list.map(m=>[m.id,m]))}
          for(const [key,proof] of proofs)if(proof.until<=Date.now())proofs.delete(key)
          for(const row of list){
            if(proofs.get(row.id)?.checkedEdit&&!row.noImages)continue
            if(row.kinds.length&&!needsDetails(row))
              proofs.set(row.id,{...row,checkedEdit:!!(row.edit||row.noImages),session:revision,until:directory.until})
          }
        }
        // For name-only catalogs, probe a small user-selected batch. Never infer capabilities from the search.
        let skipped=0
        if(filter!=null){
          const candidates=[...directory.rows.keys()].filter(key=>!proofs.has(key)&&key.toLowerCase().includes(filter.trim().toLowerCase()))
          const batch=candidates.slice(0,6)
          for(let i=0;i<batch.length;i+=3)await Promise.all(batch.slice(i,i+3).map(async name=>{
            try{
              const [row]=await readCatalog(channel.baseUrl,key,name,globalThis.fetch,directory.rows.get(name))
              proofs.set(row.id,{...row,checkedEdit:true,session:revision,until:directory.until})
            }catch{skipped++}
          }))
        }
        if(id!=null){
          if(!directory.rows.has(id))throw failure(409,'当前账号的模型目录中没有此 ID')
          const listed=directory.rows.get(id)
          const row=detail!==true&&listed.kinds.length&&!needsDetails(listed)?listed:(await readCatalog(channel.baseUrl,key,id,globalThis.fetch,listed))[0]
          if(detail===true&&listed.kinds.length&&!row.kinds.some(k=>listed.kinds.includes(k)))
            throw failure(409,'模型详情与目录不一致，保留原配置')
          if(row.limits&&listed.limits)row.limits={...listed.limits,...row.limits}
          else if(!row.limits&&listed.limits)row.limits=listed.limits
          proofs.set(id,{...row,checkedEdit:row!==listed||!!row.edit||!!row.noImages,session:revision,until:directory.until})
        }
        if(revision!==(await load()).describe(profile).revision)throw failure(409,'渠道已变化，请重新读取')
        const ids=id==null?[...directory.rows.keys()]:[id]
        const single=id!=null
        const records=ids.flatMap(id=>{
          const p=proofs.get(id)
          return p&&(p.kinds.length||single)?[{id,kinds:p.kinds,...(p.recipe?{recipe:p.recipe}:{}),...(p.field?{field:p.field}:{}),...(p.edit?{edit:p.edit}:{}),...(p.limits?{limits:p.limits}:{}),...(p.native?{native:p.native}:{})}]:[]
        })
        const candidates=[...directory.rows.values()].filter(r=>r.outputs?.length&&!proofs.has(r.id)).map(({id,outputs})=>({id,outputs}))
        return json({records,candidates,hidden:ids.length-records.length,skipped,unverified:ids.filter(id=>!proofs.has(id)).length})
      }finally{querying=false}
    }),
    route('POST','/save-settings',async req=>{
      const input=await readJson(req)
      const {revision,config,id,action}=input
      if(saving||speaking||querying)throw failure(409,'渠道正在使用，请稍后保存')
      saving=true
      try{
        const book=await load()
        const before=book.describe(id)
        if(before.invalid||revision!==before.revision)throw failure(409,'配置已更改或文件无效，未覆盖原文件')
        const {channel:old}=book.select(id)
        const finish=async next=>{
          const selected=await book.save(input,next)
          const saved=await load()
          proofs.clear();directory=null
          if(action==='activate'||before.id===before.active||saved.describe().invalid)updateProvider(saved.active)
          if(saved.describe().invalid)throw failure(409,'无法读取已保存的渠道，请检查本地配置')
          return json(saved.describe(selected))
        }
        if(action==='activate'||action==='remove')return await finish()
        const next=parseChannel(config)
        if(next.state!=='configured'||next.maxRunCny==null)throw failure(400,'请检查 HTTPS 地址、模型和预算。非标准地址请启用自定义根路径。')
        if(!prefix.test(next.credentialEnv)&&!(next.credentialEnv===old.credentialEnv && next.baseUrl===old.baseUrl))
          throw failure(400,'请使用 DSB_CANVAS_ 开头的专用环境变量名')
        if(old.baseUrl && old.baseUrl!==next.baseUrl && old.credentialEnv.toUpperCase()===next.credentialEnv.toUpperCase())
          throw failure(400,'切换渠道地址请使用新的专用凭据变量')
        checkedConfig(old,next,revision,input.manual)
        return await finish(next)
      }finally{saving=false}
    }),
    projectRoute('POST','/speech',async(req,{store,view,folder})=>{
      const {text,model,voice,speed=1,confirmed,operationId,revision,format='mp3',style='',emotion='default',similarity=.5,assetId}=await readJson(req)
      if(confirmed!==true||!/^[a-f0-9-]{36}$/.test(operationId))throw failure(400,'请确认本次音频任务')
      if(saving||speaking)throw failure(409,'已有任务正在处理')
      speaking=true
      try{
        const book=await load()
        const c=book.active.channel
        const choice=enabledModels(c).speech.find(m=>m.id===model)
        if(!choice||choice.cnyPerUnit==null||!book.describe().ready||revision!==book.describe().revision)throw failure(409,'语音模型未就绪或配置已变化')
        const input={model,text,speaker:voice,speed,format,style,emotion,similarity}
        const transcribe=contract(choice.recipe)?.mode==='transcript'
        const issue=!transcribe&&audioIssue(choice,input)
        if(issue)throw failure(400,issue)
        const adapter=createProvider({channel:c})
        let source
        if(transcribe){
          const {version,filePath}=await store.getMedia(assetId)
          if(version.kind!=='audio'||version.byteLength>20*1024*1024)throw failure(400,'转写需要 20 MiB 以内的本地音频')
          source={model,mediaType:version.mediaType,bytes:await readFile(filePath)}
          if(createHash('sha256').update(source.bytes).digest('hex')!==version.sha256)throw failure(409,'素材已变化')
        }
        const cents=submissionQuote('speech',{text},choice)
        if(cents==null)throw failure(409,'请确认计费方式')
        if(c.maxRunCny!=null&&cents>Math.round(c.maxRunCny*100))throw failure(409,'语音估算超过单次预算')
        const dir=join(folder||dataRoot,'speech-receipts')
        await mkdir(dir,{recursive:true})
        const receipt=join(dir,operationId+'.json')
        const intent={operationId,model,cents,createdAt:new Date().toISOString(),status:'submitted'}
        try{await writeFile(receipt,JSON.stringify(intent),{flag:'wx',mode:0o600})}
        catch{throw failure(409,'提交凭据不可写或任务已提交，未重复请求')}
        try{
          if(transcribe){
            const transcript=await adapter.transcribe(source)
            await writeFile(receipt,JSON.stringify({...intent,status:'completed'}))
            return json({transcript})
          }
          const {media}=await adapter.submitSpeech(input)
          const result=await store.importFile('音频-'+operationId.slice(0,8)+'.'+format,media[0].bytes)
          await writeFile(receipt,JSON.stringify({...intent,status:'completed',versionId:result.versionId}))
          return json({versionId:result.versionId,document:view(result.document)})
        }catch{throw failure(502,'未确认语音交付，请先核对服务商账单与素材库。不会自动重试。')}
      }finally{speaking=false}
    }),
  ]
}
