import {newNode,ports} from './model.mjs'
import {uniqueId} from './compat.mjs'

export function nearestLink(graph,versions,start,node){
  if(!node||node.id===start.nodeId)return null
  const forward=start.type==='source'
  const from=ports(graph.nodes.find(n=>n.id===start.nodeId),versions)
  const origin=(forward?from.outputs:from.inputs).find(p=>p.id===start.id)
  if(!origin)return null
  const available=ports(node,versions)
  for(const p of forward?available.inputs:available.outputs){
    const source=forward?origin:p,target=forward?p:origin
    const to=forward?node.id:start.nodeId
    if(!target.types.includes(source.type)||target.id==='mask'&&forward||
      graph.edges.some(e=>e.target.nodeId===to&&e.target.portId===target.id))continue
    return {source:forward?start.nodeId:node.id,sourceHandle:source.id,target:to,targetHandle:target.id}
  }
  return null
}

export function captureNodes(graph,selected,project,results){
  const chosen=graph.nodes.filter(n=>selected.has(n.id)||selected.has(n.parentId))
  const ids=new Set(chosen.map(n=>n.id))
  const assets=new Set()
  const nodes=structuredClone(chosen)
  for(const node of nodes){
    if(node.parentId&&!ids.has(node.parentId)){
      const parent=graph.nodes.find(n=>n.id===node.parentId)
      node.position.x+=parent.position.x
      node.position.y+=parent.position.y
      node.parentId=null
    }
    const v=results.get(node.id)?.versions.find(v=>v.sha256)
    if(v&&['image','video'].includes(node.kind))node.snapshot=v.id
    const c=node.creation
    if(c?.reference&&!ids.has(c.reference.nodeId)&&c.reference.assetVersionId)c.reference.nodeId=null
    for(const id of [node.params.assetVersionId,node.snapshot,c?.reference?.assetVersionId,c?.maskId,...(c?.extraRefs||[])])if(id)assets.add(id)
  }
  return {nodes,edges:graph.edges.filter(e=>ids.has(e.source.nodeId)&&ids.has(e.target.nodeId)),project:project.projectKey,
    sources:[...assets].map(id=>{
      const v=project.assetVersions.find(v=>v.id===id)
      if(!v?.sha256)throw Error('引用文件缺失，请检查素材')
      return {id,sha256:v.sha256,name:project.assets.find(a=>a.id===v.assetId)?.name||'复制素材'}
    })}
}

export function pasteNodes(graph,clip,remap=new Map(),offset={x:40,y:40}){
  const {nodes,edges}=structuredClone(clip)
  const ids=new Map(nodes.flatMap(n=>n.batchIds||[n.id]).map(id=>[id,uniqueId()]))
  const asset=id=>remap.get(id)||id
  for(const n of nodes){
    n.id=ids.get(n.id)
    if(n.batchIds)n.batchIds=n.batchIds.map(id=>ids.get(id))
    if(n.parentId)n.parentId=ids.get(n.parentId)
    else {n.position.x+=offset.x;n.position.y+=offset.y}
    if(n.kind==='import')n.params.assetVersionId=asset(n.params.assetVersionId)
    if(n.snapshot)n.snapshot=asset(n.snapshot)
    const c=n.creation
    if(c?.reference){
      c.reference.nodeId=ids.get(c.reference.nodeId)||null
      c.reference.assetVersionId=asset(c.reference.assetVersionId)
    }
    if(c?.extraRefs)c.extraRefs=c.extraRefs.map(asset)
    if(c?.maskId)c.maskId=asset(c.maskId)
  }
  for(const e of edges){
    e.id=uniqueId()
    e.source.nodeId=ids.get(e.source.nodeId)
    e.target.nodeId=ids.get(e.target.nodeId)
  }
  return {graph:{...graph,nodes:graph.nodes.concat(nodes),edges:graph.edges.concat(edges)},selected:new Set(nodes.map(n=>n.id))}
}

export function createBatch(graph,rows,shared,prompt,params,mode,placement){
  const nodes=[...graph.nodes],added=[]
  const right=Math.max(...rows.map(r=>r.x))+275
  const bottom=Math.max(...rows.map(r=>r.y))+360
  const top=Math.min(...rows.map(r=>r.y))
  const left=Math.min(...rows.map(r=>r.x))
  const place=(x,y)=>{
    while(nodes.some(n=>!n.parentId&&Math.abs(n.position.x-x)<245&&Math.abs(n.position.y-y)<310))x+=270
    return {x,y}
  }
  const text=shared||newNode('text',place(left-275,top))
  if(!shared)nodes.push(text)
  const next={...graph,nodes,edges:[...graph.edges]}
  const link=(source,port,target,slot)=>next.edges.push({id:uniqueId(),source:{nodeId:source.id,portId:port},target:{nodeId:target.id,portId:slot}})
  const single=mode!=='separate'
  let target
  rows.forEach(({node,version,x,y},i)=>{
    if(!i||!single){
      const pos=placement==='below'?place(left+(i%4)*275,bottom+Math.floor(i/4)*340):place(single?right:x+275,y)
      target=newNode('image',pos)
      target.params={...params,count:1,slots:single?rows.length:1}
      delete target.params.useMask
      if(mode==='each')target.batchIds=rows.map((_,j)=>j?uniqueId():target.id)
      target.title=mode==='each'?'逐图生成 · '+rows.length:single?'多图合成':'生图 '+(i+1)
      nodes.push(target);added.push(target)
      link(text,'text',target,'prompt')
    }
    // Freeze already-generated pictures as inputs. A later run must not regenerate an upstream experiment.
    if(node.kind!=='import'||node.params.assetVersionId!==version.id){
      const pinned=newNode('import',place(x,y+320))
      pinned.params.assetVersionId=version.id
      pinned.title='参考副本 '+(i+1)
      nodes.push(pinned);node=pinned
    }
    link(node,'media',target,single&&i?'reference'+(i+1):'reference')
  })
  if(!shared)text.params.text=prompt
  return {graph:next,selected:new Set(added.map(n=>n.id))}
}
