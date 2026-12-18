import {useState,useEffect} from 'react'

const limit=7*1024*1024
export async function referenceCopy(blob){
  if(blob.size<=limit)return blob
  const picture=await createImageBitmap(blob)
  const canvas=document.createElement('canvas')
  try{
    const type=blob.type==='image/jpeg'?'image/jpeg':'image/png'
    let scale=Math.min(1,4096/Math.max(picture.width,picture.height))
    for(let i=0;i<10;i++,scale*=.8){
      canvas.width=Math.max(1,Math.round(picture.width*scale))
      canvas.height=Math.max(1,Math.round(picture.height*scale))
      canvas.getContext('2d').drawImage(picture,0,0,canvas.width,canvas.height)
      const result=await new Promise(resolve=>canvas.toBlob(resolve,type,.94))
      if(result?.size&&result.size<=limit)return result
    }
    throw Error('无法制作参考副本，请尝试另存为较小的图片')
  }finally{picture.close();canvas.width=0}
}

export function AssetGrid({project,items,url,label,preview,apply,used=[],disabled=false,limit:count,picker=false,copy}){
  const storage='canvas.favourites.'+project
  const read=()=>{try{return new Set(JSON.parse(localStorage.getItem(storage)||'[]'))}catch{return new Set()}}
  const [stars,setStars]=useState(read)
  const [tab,choose]=useState('导入')
  const [search,find]=useState('')
  const [picked,pick]=useState([])
  useEffect(()=>{
    const refresh=()=>setStars(read())
    window.addEventListener('canvas-stars',refresh)
    return ()=>window.removeEventListener('canvas-stars',refresh)
  },[project])
  function star(id){
    const next=new Set(stars)
    if(!next.delete(id))next.add(id)
    setStars(next)
    try{localStorage.setItem(storage,JSON.stringify([...next]));window.dispatchEvent(new Event('canvas-stars'))}catch{}
  }
  const filtered=items.filter(v=>(tab==='全部'||(tab==='收藏'?stars.has(v.id):(tab==='导入')===(v.source.kind==='import')))&&
    (label(v)||'').toLowerCase().includes(search.toLowerCase().trim())).reverse()
  const chosen=picked.map(id=>items.find(v=>v.id===id)).filter(v=>v&&!used.includes(v.id))
  const full=chosen.length+used.length>=count
  return <div className="asset-browser">
    <nav>{['全部','导入','生成','收藏'].map(name=><button key={name} aria-pressed={tab===name} onClick={()=>choose(name)}>{name}</button>)}</nav>
    <input type="search" aria-label="搜索素材" placeholder={'搜索素材名 · '+filtered.length+' 项'} value={search} onChange={e=>find(e.target.value)}/>
    <div className="asset-grid">
    {!filtered.length&&<small>{search?'未找到匹配素材':tab==='导入'?'暂无导入素材，可切到「全部」查看。':'暂无素材'}</small>}
    {filtered.map(v=>{
      const name=label(v)||'素材',selected=chosen.includes(v),large=v.kind==='image'&&v.byteLength>limit
      return <div key={v.id} className="asset-tile">
        <button className="asset-thumb" title={name+(large?' · 超过 7 MiB，可制作参考副本':'')} disabled={!v.sha256||disabled||used.includes(v.id)||!selected&&full}
          aria-pressed={selected||used.includes(v.id)} onClick={()=>pick(selected?picked.filter(id=>id!==v.id):[...picked,v.id])}>
          {!v.sha256?'模拟':v.kind==='image'?<img loading="lazy" decoding="async" draggable={false} src={url(v)} alt={name}/>:v.kind==='video'?<video src={url(v)} muted preload="metadata"/>:'♫'}
          {selected&&<b>{chosen.indexOf(v)+1}</b>}
        </button>
        {v.sha256&&<button className="asset-star" aria-label={'收藏 '+name} aria-pressed={stars.has(v.id)} onClick={()=>star(v.id)}>{stars.has(v.id)?'★':'☆'}</button>}
        <button className="asset-name" aria-label={name+' · v'+v.seq+' · '+({image:'图片',video:'视频',audio:'音频'})[v.kind]} disabled={!v.sha256} title={'预览与导出 · '+name} onClick={()=>preview(v)}>{name}</button>
        {large&&<small>超过 7 MiB</small>}
      </div>
    })}
    </div>
    <div className="asset-foot">
      {chosen.length>0?<><button disabled={disabled} onClick={()=>pick([])}>清空</button>
        {copy&&chosen.length===1&&chosen[0].kind==='image'&&chosen[0].byteLength>limit&&<button onClick={()=>copy(chosen[0])} disabled={disabled}>制作参考副本</button>}
        <button className="primary" disabled={disabled} onClick={()=>{apply(chosen);pick([])}}>{picker?'用作参考图':'添加到画布'} · {chosen.length}</button></>:<small>点缩略图多选，点名称预览与导出</small>}
    </div>
  </div>
}
