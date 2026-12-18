import { useEffect, useRef, useState } from 'react'
import { layoutRoots } from './geometry.mjs'

export function SnapFeedback({guides}){
  if(!guides.length)return null
  const distances=guides.filter(g=>g.ranges).map(g=>Math.round(g.gap*10)/10)
  return <>
    {guides.map(({axis,at,ranges,cross})=>ranges?
      ranges.map(([start,end],index)=><i key={axis+index} aria-hidden="true" className={'snap-gap axis-'+axis}
        style={axis==='x'?{left:start,top:cross,width:end-start}:{left:cross,top:start,height:end-start}}/>):
      <i key={axis} aria-hidden="true" className={'snap-guide axis-'+axis} style={axis==='x'?{left:at}:{top:at}}/>)}
    <div className="snap-hint" role="status">
      {distances.length?'等距 '+distances.join(' × '):'已对齐'}<span>按住 <kbd>Alt</kbd> 临时取消吸附</span>
    </div>
  </>
}

const alignments=[
  ['left','左对齐','M4 3v18M7 6h13v4H7zM7 14h8v4H7z'],
  ['centerX','水平居中','M12 2v4m0 4v4m0 4v4M4 6h16v4H4zM7 14h10v4H7z'],
  ['right','右对齐','M20 3v18M4 6h13v4H4zM9 14h8v4H9z'],
  ['top','顶对齐','M3 4h18M6 7h4v13H6zM14 7h4v8h-4z'],
  ['centerY','垂直居中','M2 12h4m4 0h4m4 0h4M6 4h4v16H6zM14 7h4v10h-4z'],
  ['bottom','底对齐','M3 20h18M6 4h4v13H6zM14 9h4v8h-4z']
]
export function ArrangeBar({actions,nodes,selected,apply,group,ungroup,busy}){
  const roots=layoutRoots(nodes,selected)
  const count=roots.length
  const canGroup=count>1&&roots.every(n=>!n.parentId&&n.kind!=='group')
  const canUngroup=roots.some(n=>n.kind==='group')
  const canArrange=count>1&&roots.every(n=>!n.parentId)
  const [open,setOpen]=useState(false)
  const [columns,setColumns]=useState(Math.ceil(Math.sqrt(count)))
  const [gap,setGap]=useState(24)
  const bar=useRef(null),trigger=useRef(null)
  useEffect(()=>{
    if(!open)return
    const close=e=>{if(!e.composedPath().includes(bar.current))setOpen(false)}
    window.addEventListener('pointerdown',close,true)
    window.addEventListener('focusin',close,true)
    return ()=>{
      window.removeEventListener('pointerdown',close,true)
      window.removeEventListener('focusin',close,true)
    }
  },[open])
  if(!actions&&!canArrange&&!canUngroup)return null
  function act(action,options){
    if(apply(action,options)){setOpen(false);trigger.current?.focus({preventScroll:true})}
  }
  return <div ref={bar} className="arrange-bar" role="group" aria-label="选区排版" onKeyDown={e=>{
    if(e.key==='Escape'&&open){e.stopPropagation();setOpen(false);trigger.current?.focus()}
  }}>
    {actions}
    {canArrange&&<>
      <span>{count} 项</span>
      <button className="tidy" disabled={busy} title="按从上到下、从左到右的顺序排成网格" onClick={()=>act('grid')}>一键整理</button>
      <button ref={trigger} aria-expanded={open} disabled={busy} onClick={()=>setOpen(!open)}>排版
        <svg aria-hidden="true" width="10" height="6" viewBox="0 0 10 6"><path d={open?'M1 1l4 4 4-4':'M1 5l4-4 4 4'} stroke="currentColor" fill="none" strokeWidth="1.5"/></svg>
      </button>
    </>}
    {canGroup&&<button disabled={busy} onClick={group}>编组</button>}
    {canUngroup&&<button disabled={busy} onClick={ungroup}>解组</button>}
    {canArrange&&open&&<div className="arrange-panel" role="group" aria-label="对齐与间距">
      <div className="arrange-icons">{alignments.map(([id,label,path])=>
        <button key={id} title={label} aria-label={label} disabled={busy} onClick={()=>act(id)}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path d={path} stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinejoin="round"/></svg>
        </button>)}</div>
      {count>=3&&<div className="arrange-spaces">
        <button disabled={busy} onClick={()=>act('spaceX')}>水平等距</button>
        <button disabled={busy} onClick={()=>act('spaceY')}>垂直等距</button>
      </div>}
      <form onSubmit={e=>{e.preventDefault();act('grid',{columns:Number(columns),gap:Number(gap)})}}>
        <label>列数<input type="number" min="1" max={count} required value={columns} onChange={e=>setColumns(e.target.value)}/></label>
        <label>间距<input type="number" min="0" max="999" required value={gap} onChange={e=>setGap(e.target.value)}/></label>
        <button className="primary" disabled={busy}>应用网格</button>
      </form>
    </div>}
  </div>
}
