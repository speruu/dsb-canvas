import {timeoutSignal} from './compat.mjs'
// DS Bot's read-only catalog. Never retain account details, paths, quotas,
// commands or environment fields, and never turn a catalog entry into an executable.
export async function hostAgents(transport=globalThis.fetch,signal=timeoutSignal(10000)){
  const response=await transport('/api/bot',{method:'POST',credentials:'same-origin',redirect:'error',
    headers:{'content-type':'application/json'},body:JSON.stringify({endpoint:'local-agents',payload:{}}),signal})
  if(!response.ok)throw Error('客户端未提供 CLI 列表')
  const result=await response.json()
  if(result?.ok!==true||!Array.isArray(result.value?.detected))throw Error('客户端暂不支持此查询')
  const {detected,profiles,custom}=result.value
  function status(row){
    return row?.available===false?'不可用':row?.signedIn===true?'已登录':row?.signedIn===false?'未登录':'登录状态未知'
  }
  const items=[]
  for(const row of detected.slice(0,40)){
    if(!/^local-[a-z0-9-]{1,64}$/.test(row?.route))continue
    const name=typeof row.name==='string'&&/^[\w .()+-]{1,48}$/.test(row.name)?row.name:row.route
    items.push({name,state:status(row),codex:row.route==='local-codex-cli'})
    if(Array.isArray(profiles))profiles.filter(p=>p?.baseRoute===row.route).slice(0,20).forEach((p,i)=>{
      items.push({name:name+' · 配置 '+(i+1),state:status(p),codex:false})
    })
  }
  return {items,customCount:Array.isArray(custom)?custom.length:0}
}
