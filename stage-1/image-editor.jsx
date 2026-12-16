import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { clamp, frame, paint, preset, resizeCrop, transformEdit } from './geometry.mjs'

const ratios=['','1:1','4:5','5:4','3:4','4:3','2:3','3:2','16:9','9:16']
const initial=source=>({turns:0,flipX:false,flipY:false,ratio:'',box:preset(frame(source,0))})

export function ImageEditor({url,label,save,close}){
  const dialog=useRef(null), canvas=useRef(null), drag=useRef(null), stage=useRef(null)
  const [source,load]=useState(null),[edit,setEdit]=useState(null)
  const [error,fail]=useState(''),[saving,lock]=useState(false)
  const [area,measure]=useState({width:1,height:1})
  useEffect(()=>{
    dialog.current.showModal()
    const observer=new ResizeObserver(([entry])=>measure(entry.contentRect))
    observer.observe(stage.current)
    const cancel=new AbortController()
    let bitmap
    ;(async()=>{
      try{
        const response=await fetch(url,{signal:cancel.signal})
        if(!response.ok)throw Error('无法读取项目图片')
        bitmap=await createImageBitmap(await response.blob())
        if(cancel.signal.aborted){bitmap.close();return}
        load(bitmap);setEdit(initial(bitmap))
      }catch{if(!cancel.signal.aborted)fail('无法打开这张图片，请检查素材文件')}
    })()
    return ()=>{cancel.abort();observer.disconnect();bitmap?.close()}
  },[url])
  useLayoutEffect(()=>{
    if(source&&edit)try{paint(canvas.current,source,edit,true)}catch(e){fail(e.message)}
  },[source,edit?.turns,edit?.flipX,edit?.flipY])
  const bounds=source&&edit?frame(source,edit.turns):null
  const scale=bounds?Math.min(area.width/bounds.w,area.height/bounds.h):1
  const box=edit?.box
  function point(e){
    const r=canvas.current.getBoundingClientRect()
    return {x:clamp(Math.round((e.clientX-r.left)*bounds.w/r.width),0,bounds.w),
      y:clamp(Math.round((e.clientY-r.top)*bounds.h/r.height),0,bounds.h)}
  }
  function start(e){
    if(saving||e.button!==0||!e.isPrimary)return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const full=box.w===bounds.w&&box.h===bounds.h
    drag.current={id:e.pointerId,box,start:point(e),handle:e.target.dataset.handle||(!full&&e.target.dataset.box?'move':'draw')}
  }
  function move(e){
    const d=drag.current
    if(!d||d.id!==e.pointerId)return
    const p=point(e)
    if(p.x===d.start.x&&p.y===d.start.y)return
    setEdit({...edit,box:resizeCrop(d.box,d.start,p,d.handle,bounds,edit.ratio)})
  }
  async function apply(){
    if(saving||!source)return
    lock(true);fail('')
    try{
      if(box.w*box.h>40000000||Math.max(box.w,box.h)>16384)throw Error('选区过大，请缩小裁切范围')
      const output=document.createElement('canvas')
      paint(output,source,edit)
      const blob=await new Promise(resolve=>output.toBlob(resolve,'image/png'))
      if(!blob||blob.size>20*1024*1024)throw Error('PNG 无法保存或超过 20 MiB，请缩小选区')
      await save(new File([blob],(label||'图片').replace(/\.[^.]+$/,'').slice(0,80)+'-编辑.png',{type:'image/png'}))
    }catch(e){fail(e.message);lock(false)}
  }
  return <dialog className="photo-editor" ref={dialog} aria-label="编辑图片" onCancel={e=>{e.preventDefault();if(!saving)close()}}>
    <header><strong>编辑图片</strong><span>{label}</span><button disabled={saving} onClick={close}>取消</button></header>
    <fieldset disabled={!edit||saving}>
      <label>裁切 <select aria-label="裁切比例" value={edit?.ratio||''} onChange={e=>{
        const ratio=e.target.value
        setEdit({...edit,ratio,box:ratio?preset(bounds,ratio):box})
      }}>{ratios.map(r=><option key={r} value={r}>{r||'自由'}</option>)}</select></label>
      {[['left','左转 90°'],['right','右转 90°'],['x','水平翻转'],['y','垂直翻转']].map(([id,title])=>
        <button key={id} onClick={()=>setEdit(transformEdit(edit,id,source))}>{title}</button>)}
      <button onClick={()=>{setEdit(initial(source));fail('')}}>重置</button>
    </fieldset>
    <div ref={stage} className="crop-stage">
      {box?<div className="crop-photo" style={{width:bounds.w*scale,height:bounds.h*scale}}
        onPointerDown={start} onPointerMove={move} onLostPointerCapture={()=>{drag.current=null}}>
        <canvas ref={canvas}/>
        <div className="crop-area" data-box="true" style={{left:box.x/bounds.w*100+'%',top:box.y/bounds.h*100+'%',
          width:box.w/bounds.w*100+'%',height:box.h/bounds.h*100+'%'}}>
          {['nw','ne','sw','se'].map(h=><i data-handle={h} key={h}/>)}
        </div>
      </div>:!error&&'读取图片…'}
    </div>
    <footer>{box&&<b>{box.w} × {box.h} px</b>}
      {error?<small role="alert" className="warn">{error}</small>:<small>拖出选区，拖动四角调整。原图保留。</small>}
      <button className="primary" onClick={apply} disabled={!edit||saving}>{saving?'保存中…':'另存到画布'}</button>
    </footer>
  </dialog>
}
