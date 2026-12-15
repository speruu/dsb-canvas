import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { failure, replaceFile } from './store.mjs'
import { restore } from './draft.mjs'

export function draftRoutes({projectRoute,json,readJson}){
  const tails=new Map()
  function enqueue(project,job){
    const {key,folder}=project
    const work=(tails.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
      const doc={...await project.store.read(),projectKey:key}
      const path=join(folder,'studio-draft.json')
      let damaged=false,draft=null
      for(const file of [path,path+'.bak']){
        try{
          const data=JSON.parse(await readFile(file,'utf8'))
          if(!restore(doc,data))throw new SyntaxError()
          draft=data
          break
        }catch(e){
          if(e.code==='ENOENT')continue
          if(!(e instanceof SyntaxError))throw e
          damaged=true
        }
      }
      return job({draft,damaged,doc,path})
    })
    tails.set(key,work)
    return work.finally(()=>{if(tails.get(key)===work)tails.delete(key)})
  }
  return [
    projectRoute('GET','/draft-read',(_,project)=>enqueue(project,({draft,damaged})=>json({draft,damaged}))),
    projectRoute('POST','/draft-save',async(req,project)=>{
      const body=await readJson(req)
      return enqueue(project,async({draft,doc,damaged,path})=>{
        if(damaged&&!draft)throw failure(409,'草稿损坏，原文件已保留')
        const clean=restore(doc,body)
        if(!clean||body.stamp>Date.now()+86400000)throw failure(400,'草稿与当前项目不符')
        if(draft&&body.stamp<=draft.stamp)return json({saved:false})
        if(draft&&!damaged)await replaceFile(path+'.bak',JSON.stringify(draft))
        await replaceFile(path,JSON.stringify(clean))
        return json({saved:true})
      })
    })
  ]
}
