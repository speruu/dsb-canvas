import {own,uniqueId} from './compat.mjs'
import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {newLayer,newSheet,pageSize,paintSheet,presets,resizePage,validSheets} from './sheets.mjs'

function NumberField({label,value,min=0,max=32768,change}){
  const [draft,set]=useState(String(value))
  useEffect(()=>set(String(value)),[value])
  return <label>{label}<input type="number" min={min} max={max} value={draft}
    onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}
    onBlur={()=>{const n=Number(draft);set(String(value));if(draft!==''&&Number.isInteger(n)&&n>=min&&n<=max&&n!==value)change(n)}}/></label>
}
async function imagesFor(page,url,cache){
  const images=new Map()
  for(const l of page.layers){
    if(l.kind!=='image'||images.has(l.assetVersionId))continue
    const id=l.assetVersionId
    let img=cache.get(id)
    if(!img){
      img=new Image();img.src=url({id})
      try{await img.decode()}catch{throw Error('画板素材加载失败，请检查原素材')}
      if(!img.naturalWidth||!img.naturalHeight)throw Error('图片尺寸无效')
      cache.set(id,img)
    }
    images.set(id,img)
  }
  return images
}
function firstSheet(selected){
  const page=newSheet(),items=selected.slice(0,64)
  const cols=Math.max(1,Math.ceil(Math.sqrt(items.length)))
  const cell=Math.floor(page.width/cols)
  page.layers=items.map((item,i)=>{
    const layer=newLayer(page,item.assetVersionId,item.text)
    if(items.length===1)return layer
    return {...layer,x:i%cols*cell+12,y:Math.floor(i/cols)*cell+12,width:cell-24,height:cell-24,
      ...(layer.kind==='text'?{size:Math.round(cell/12)}:{})}
  })
  return page
}
export function SheetEditor({saved,selected,versions,url,label,commit,request,close}){
  const dialog=useRef(),canvas=useRef(),gesture=useRef(),cache=useRef(new Map())
  const [pages,set]=useState(()=>saved.length?saved:[firstSheet(selected)])
  const [index,go]=useState(0),[layerId,pick]=useState(null),[temp,preview]=useState(null)
  const [busy,lock]=useState(false),[message,say]=useState(''),[results,output]=useState([])
  const [confirm,ask]=useState(false),[bounds,measure]=useState({width:1,height:1})
  const [past,undoStack]=useState([]),[future,redoStack]=useState([])
  const page=temp||pages[index],layers=page.layers
  const current=layers.find(l=>l.id===layerId),pos=layers.indexOf(current)
  const dirty=JSON.stringify(pages)!==JSON.stringify(saved)
  const scale=Math.min(bounds.width/page.width,bounds.height/page.height)
  const photos=versions.filter(v=>v.kind==='image'&&v.sha256)
  useLayoutEffect(()=>{
    const d=dialog.current;d.showModal()
    const observer=new ResizeObserver(([entry])=>measure(entry.contentRect))
    observer.observe(canvas.current.parentElement.parentElement)
    return ()=>{observer.disconnect();cache.current.clear()}
  },[])
  useEffect(()=>{
    let active=true
    const c=canvas.current
    const keep=new Set(page.layers.map(l=>l.assetVersionId))
    for(const id of cache.current.keys())if(!keep.has(id))cache.current.delete(id)
    imagesFor(page,url,cache.current).then(images=>{
      if(active)paintSheet(c,page,images,true)
    }).catch(e=>{if(active){c.width=1;say(e.message)}})
    return ()=>{active=false}
  },[page])
  function snapshot(){return {pages,index,layerId}}
  function apply(next,i=index,id=layerId){
    if(busy)return
    if(!validSheets(next,versions)){say('最多 20 个画板，每页 64 层，请检查尺寸或内容长度');return}
    undoStack(a=>[...a.slice(-39),snapshot()]);redoStack([])
    set(next);go(i);pick(id);output([]);say('');ask(false)
  }
  function travel(forward){
    const source=forward?future:past
    if(!source.length||busy||gesture.current)return
    const s=source.at(-1)
    if(forward){undoStack([...past,snapshot()]);redoStack(future.slice(0,-1))}
    else{redoStack([...future,snapshot()]);undoStack(past.slice(0,-1))}
    set(s.pages);go(s.index);pick(s.layerId);say('');output([]);ask(false)
  }
  function replace(p,id=layerId){apply(pages.map((item,i)=>i===index?p:item),index,id)}
  function patch(fields){replace({...page,...fields})}
  function update(fields){
    if(!current||current.locked&&!own(fields,'locked'))return
    patch({layers:layers.map(l=>l.id===layerId?{...l,...fields}:l)})
  }
  function move(delta){
    const next=[...layers]
    next.splice(pos,1);next.splice(pos+delta,0,current)
    patch({layers:next})
  }
  function append(l){replace({...page,layers:[...layers,l]},l.id)}
  function copy(){
    const p={...page,id:uniqueId(),name:(page.name.slice(0,43)+' 副本'),
      layers:layers.map(l=>({...l,id:uniqueId()}))}
    apply([...pages,p],pages.length,null)
  }
  function resize(w,h){
    if(!pageSize(w,h)){say('画板单边为 64 至 8192 像素，总计不超过 1600 万像素');return}
    replace(resizePage(page,w,h))
  }
  function down(e){
    if(busy||e.button!==0||!e.isPrimary)return
    const rect=canvas.current.getBoundingClientRect()
    const x=(e.clientX-rect.x)/scale,y=(e.clientY-rect.y)/scale
    const resize=e.target.classList.contains('layer-grip')
    const layer=resize?current:[...layers].reverse().find(l=>!l.locked&&x>=l.x&&x<=l.x+l.width&&y>=l.y&&y<=l.y+l.height)
    pick(layer?.id||null)
    if(!layer||layer.locked)return
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current={id:e.pointerId,layer,resize,x:e.clientX,y:e.clientY,original:page}
  }
  function drag(e){
    const g=gesture.current
    if(!g||e.pointerId!==g.id)return
    const dx=Math.round((e.clientX-g.x)/scale),dy=Math.round((e.clientY-g.y)/scale),l=g.layer
    const snap=(n,size,total)=>{
      if(!e.altKey)for(const target of [0,(total-size)/2,total-size])if(Math.abs(target-n)*scale<5)return Math.round(target)
      return Math.min(total-1,Math.max(1-size,n))
    }
    const fields=g.resize?{width:Math.max(1,Math.min(32768,l.width+dx)),height:Math.max(1,Math.min(32768,l.height+dy))}:
      {x:snap(l.x+dx,l.width,page.width),y:snap(l.y+dy,l.height,page.height)}
    g.next={...g.original,layers:g.original.layers.map(item=>item.id===l.id?{...item,...fields}:item)}
    preview(g.next)
  }
  function release(cancel){
    const g=gesture.current;gesture.current=null;preview(null)
    if(g?.next&&!cancel)replace(g.next,g.layer.id)
  }
  function dismiss(){if(!busy){if(dirty)ask(true);else close()}}
  async function save(mode){
    if(busy)return
    lock(true);say('正在保存…');output([]);ask(false)
    const paths=[]
    try{
      const targets=mode==='all'?pages:[page]
      if(mode&&targets.some(p=>!p.layers.length))throw Error('请给空画板添加内容后再导出')
      const revision=await commit(pages)
      if(!mode){say('画板与项目已保存');return}
      for(const p of targets){
        say('正在导出 '+(paths.length+1)+' / '+targets.length)
        const out=document.createElement('canvas')
        const images=await imagesFor(p,url,new Map())
        paintSheet(out,p,images)
        const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'))
        out.width=out.height=1
        if(!blob)throw Error('PNG 编码失败')
        const result=await request('/save-sheet?id='+p.id+'&revision='+revision,undefined,
          {method:'POST',headers:{'content-type':'image/png'},body:blob})
        paths.push(result.path);output([...paths])
      }
      say('已导出并校验 '+paths.length+' 张 PNG')
    }catch(e){say((paths.length?'已完成 '+paths.length+' 张。':'')+e.message)}
    finally{lock(false)}
  }
  function keys(e){
    e.stopPropagation()
    if(busy||e.target.closest('input,textarea,select'))return
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){e.preventDefault();travel(e.shiftKey)}
    if(!current||current.locked)return
    const step=e.shiftKey?10:1
    const offset={ArrowLeft:[-step,0],ArrowRight:[step,0],ArrowUp:[0,-step],ArrowDown:[0,step]}[e.key]
    if(offset){e.preventDefault();update({x:current.x+offset[0],y:current.y+offset[1]})}
  }
  const nameOf=l=>l.kind==='text'?l.text||'文字':label(photos.find(v=>v.id===l.assetVersionId))
  return <dialog ref={dialog} className="sheet-editor" aria-label="画板排版" onCancel={e=>{e.preventDefault();dismiss()}} onKeyDown={keys}>
    <header>
      <strong>画板</strong>
      <select disabled={busy} aria-label="切换画板" value={index} onChange={e=>{go(+e.target.value);pick(null);ask(false)}}>
        {pages.map((p,i)=><option key={p.id} value={i}>{i+1} · {p.name||'未命名'}</option>)}
      </select>
      <button disabled={busy||pages.length>=20} onClick={()=>apply([...pages,newSheet()],pages.length,null)}>新建</button>
      {selected.length>0&&saved.length>0&&<button disabled={busy||pages.length>=20} onClick={()=>apply([...pages,firstSheet(selected)],pages.length,null)}>从选区新建</button>}
      <button disabled={busy||pages.length>=20} onClick={copy}>复制画板</button>
      <button disabled={busy||!past.length} onClick={()=>travel(false)}>撤销</button>
      <button disabled={busy||!future.length} onClick={()=>travel(true)}>重做</button>
      <button className="save-page" disabled={busy} onClick={()=>save()}>保存画板</button>
      <button disabled={busy} onClick={dismiss}>关闭</button>
    </header>
    <div className="sheet-body">
      <div className="sheet-stage">
        <div className="sheet-paper" style={{width:page.width*scale,height:page.height*scale}}
          onPointerDown={down} onPointerMove={drag} onPointerUp={()=>release(false)}
          onPointerCancel={()=>release(true)} onLostPointerCapture={()=>release(true)}>
          <canvas ref={canvas} aria-label="画板预览"/>
          {current&&<div className="sheet-selection" style={{left:current.x*scale,top:current.y*scale,width:current.width*scale,height:current.height*scale}}>
            {!current.locked&&<i className="layer-grip"/>}</div>}
        </div>
      </div>
      <aside inert={busy}>
        <input aria-label="画板名称" value={page.name} maxLength={48} onChange={e=>patch({name:e.target.value})}/>
        <select aria-label="画板预设" value="" onChange={e=>resize(...presets[+e.target.value].slice(1))}>
          <option value="" disabled>尺寸预设</option>
          {presets.map(([name,w,h],i)=><option key={name} value={i}>{name} · {w} × {h}</option>)}
        </select>
        <section>
          <NumberField label="画板宽" value={page.width} min={64} max={8192} change={v=>resize(v,page.height)}/>
          <NumberField label="画板高" value={page.height} min={64} max={8192} change={v=>resize(page.width,v)}/>
          <label>背景<input type="color" value={page.background==='transparent'?'#ffffff':page.background} onChange={e=>patch({background:e.target.value})}/></label>
        </section>
        <section>
          <label className="sheet-clear"><input type="checkbox" checked={page.background==='transparent'} onChange={e=>patch({background:e.target.checked?'transparent':'#ffffff'})}/>透明背景</label>
          {pages.length>1&&<button onClick={()=>apply(pages.filter(p=>p!==page),Math.max(0,index-1),null)}>移除画板</button>}
        </section>
        <hr/>
        <section>
          <select aria-label="添加图片图层" disabled={!photos.length} value="" onChange={e=>append(newLayer(page,e.target.value))}>
            <option value="" disabled>{photos.length?'＋ 素材图片':'请先在画布导入图片'}</option>
            {photos.map(v=><option key={v.id} value={v.id}>{label(v)} · v{v.seq}</option>)}
          </select>
          <button onClick={()=>append(newLayer(page))}>＋ 文字</button>
        </section>
        <small>图层 · {layers.length}</small>
        <div className="sheet-stack">
          {layers.slice().reverse().map(l=><button key={l.id} aria-pressed={layerId===l.id} onClick={()=>pick(l.id)}>
            {l.locked?'锁定 · ':''}{nameOf(l)}
          </button>)}
        </div>
        {current&&<>
          <section>
            <button onClick={()=>update({locked:!current.locked})}>{current.locked?'解锁':'锁定'}</button>
            <button disabled={current.locked||pos===layers.length-1} onClick={()=>move(1)}>上移</button>
            <button disabled={current.locked||!pos} onClick={()=>move(-1)}>下移</button>
            <button disabled={current.locked} onClick={()=>replace({...page,layers:layers.filter(l=>l!==current)},null)}>移除</button>
          </section>
          {!current.locked&&<>
            {current.kind==='text'?<>
              <textarea aria-label="文字内容" rows={3} maxLength={1000} value={current.text} onChange={e=>update({text:e.target.value})}/>
              <section>
                <NumberField label="字号" min={6} max={1024} value={current.size} change={size=>update({size})}/>
                <label>颜色<input type="color" value={current.color} onChange={e=>update({color:e.target.value})}/></label>
                <button aria-pressed={current.bold} onClick={()=>update({bold:!current.bold})}>加粗</button>
              </section>
              <section><select aria-label="字体" value={current.face} onChange={e=>update({face:e.target.value})}>
                <option value="sans-serif">黑体</option><option value="serif">衬线</option><option value="monospace">等宽</option>
              </select>
              <select aria-label="文字对齐" value={current.align} onChange={e=>update({align:e.target.value})}>
                <option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option>
              </select></section>
            </>:<select aria-label="适应方式" value={current.fit} onChange={e=>update({fit:e.target.value})}>
              <option value="contain">完整显示 · 保持比例</option><option value="cover">填满图框 · 居中裁切</option>
            </select>}
            <section>{['x','y','width','height'].map((k,i)=><NumberField key={k} label={['X','Y','宽','高'][i]}
              min={i<2?-32768:1} value={current[k]} change={v=>update({[k]:v})}/>)}</section>
          </>}
        </>}
      </aside>
    </div>
    <footer>
      {confirm?<><strong>画板有未保存修改</strong><button onClick={()=>ask(false)}>继续编辑</button><button onClick={close}>放弃修改</button>
        <button className="primary" onClick={()=>save()}>保存画板</button></>:<>
        <span role="status">{message||(dirty?'未保存 · ':'')+page.width+' × '+page.height+' px · 拖动吸附边缘或中心 · 按住 Alt 暂停吸附'}</span>
        {results.length>0&&<select aria-label="导出路径" onChange={e=>e.target.nextElementSibling.value=e.target.value}>{results.map(p=><option key={p}>{p}</option>)}</select>}
        {results.length>0&&<input key={results[0]} aria-label="复制导出路径" readOnly defaultValue={results[0]} onClick={e=>e.target.select()}/>}
        <button disabled={busy} onClick={()=>save('one')}>导出当前 PNG</button>
        <button disabled={busy} className="primary" onClick={()=>save('all')}>批量导出 ({pages.length})</button></>}
    </footer>
  </dialog>
}
