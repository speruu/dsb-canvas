import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { parseChannel, fingerprint } from './channel.mjs'
import { failure } from './store.mjs'

const primary='primary'
const defaultName='自定义渠道'
const extraPath=file=>file+'.channels.json'
const validName=name=>typeof name==='string'&&name.trim()===name&&name.length>0&&name.length<=32&&!/[\x00-\x1f\x7f]/.test(name)
export function clean(c) {
  if(c.state!=='configured')return null
  const {baseUrl,credentialEnv,concurrency,maxRunCny,models,imagePath,imageFormat}=c
  return {protocol:'compatible-v1',...(c.allowUnknown?{allowUnknown:true}:{}),...(c.customBase?{customBase:true}:{}),baseUrl,credentialEnv,concurrency,maxRunCny,models,imagePath,imageFormat}
}
async function read(file,fallback){
  try{return JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''))}
  catch(e){if(e.code==='ENOENT')return fallback;throw e}
}
async function replace(file,data){
  await mkdir(dirname(file),{recursive:true})
  const temp=file+'.'+randomUUID()
  let old
  try{old=await readFile(file)}catch(e){if(e.code!=='ENOENT')throw e}
  if(old)await writeFile(temp+'.bak',old,{flag:'wx',mode:0o600})
  await writeFile(temp+'.tmp',JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600})
  await rename(temp+'.tmp',file)
}

// Keep the original connection in its existing file. Extra accounts never rewrite it.
export async function profiles(path){
  const file=path instanceof URL?fileURLToPath(path):path
  try{
    const original=await read(file,{})
    const main=parseChannel(original)
    const {active,entries}=await read(extraPath(file),{active:primary,entries:[]})
    if(main.state==='config_invalid'||!Array.isArray(entries)||entries.length>31)throw Error()
    const items=[{id:primary,name:original.channelName??defaultName,channel:main},
      ...entries.map(({id,name,config})=>{
        const channel=parseChannel(config)
        if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||channel.state!=='configured')throw Error()
        return {id,name,channel}
      })]
    if(items.some(x=>!validName(x.name))||!items.some(x=>x.id===active)||
       new Set(items.map(x=>x.id)).size!==items.length||new Set(items.map(x=>x.name)).size!==items.length||
       new Set(items.map(x=>x.channel.credentialEnv?.toUpperCase())).size!==items.length)throw Error()
    const select=(id=active)=>{
      if(id==='new')return {id,name:'',channel:parseChannel({})}
      const row=items.find(x=>x.id===id)
      if(!row)throw failure(409,'渠道已变化，请重新打开设置')
      return row
    }
    const describe=(id=active)=>{
      const row=select(id), config=clean(row.channel)
      const key=config&&process.env[config.credentialEnv]?.trim()
      return {config,ready:!!key&&/^[!-~]+$/.test(key),invalid:false,active,id:row.id,name:row.name,
        profiles:items.map(({id,name})=>({id,name})),
        revision:fingerprint(JSON.stringify([active,items,row.id,key?fingerprint(key):null]))}
    }
    async function save({id=active,name,action},next){
      let activeId=active
      const row=select(id)
      if(action==='activate'){
        if(id==='new'||!describe(id).ready)throw failure(409,'渠道尚未连接，未切换')
        activeId=id
      }else if(action==='remove'){
        if(id===primary||id===active||id==='new')throw failure(409,'只能移除未启用的附加渠道')
        items.splice(items.indexOf(row),1)
        id=active
      }else{
        name=name??row.name
        if(!validName(name)||items.some(x=>x!==row&&x.name===name))throw failure(400,'请填写不重复的渠道名称（最多 32 字）')
        if(items.some(x=>x!==row&&x.channel.credentialEnv?.toUpperCase()===next.credentialEnv.toUpperCase()))
          throw failure(400,'每个渠道须使用独立的凭据变量')
        if(id===primary){
          await replace(file,{...clean(next),...(name===defaultName?{}:{channelName:name})})
          return id
        }
        if(id==='new'){
          if(items.length>=32)throw failure(400,'最多保存 32 个渠道')
          row.id=id=randomUUID()
          items.push(row)
        }
        Object.assign(row,{name,channel:next})
      }
      await replace(extraPath(file),{active:activeId,entries:items.slice(1).map(({id,name,channel})=>({id,name,config:clean(channel)}))})
      return id
    }
    return {select,describe,save,active:select()}
  }catch{
    const channel=parseChannel(null)
    return {active:{channel},describe:()=>({invalid:true,ready:false,config:null,profiles:[]})}
  }
}
