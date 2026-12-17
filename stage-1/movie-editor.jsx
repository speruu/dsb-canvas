import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {formats,lengthOf,validMovie,emptyMovie,newShot,newTrack} from './timeline.mjs'
import {codecs,loadVisual,disposeVisual,drawFrame,renderMovie} from './movie-render.mjs'

function Seconds({title,value,change,min=0,max=120}){
  const [raw,set]=useState(String(value))
  useEffect(()=>set(String(value)),[value])
  return <label>{title}<input type="number" min={min} max={max} step=".1" value={raw}
    onChange={e=>set(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')e.target.blur()}}
    onBlur={()=>{set(String(value));if(raw!==''&&+raw>=min&&+raw<=max&&+raw!==value)change(Math.round(+raw*100)/100)}}/></label>
}
export function MovieEditor({saved,versions,label,url,request,commit,close}){
  const dialog=useRef(),canvas=useRef(),control=useRef(),flag=useRef(false)
  const [m,set]=useState(saved||emptyMovie),[index,pick]=useState(0)
  const [busy,lock]=useState(''),[message,say]=useState(''),[path,show]=useState('')
  const [pos,move]=useState(0),[ask,warn]=useState(false),[past,stash]=useState([]),[future,redo]=useState([])
  const choices=codecs(),[type,encode]=useState(choices[0]?.[1]||'')
  const media=versions.filter(v=>v.sha256),byId=new Map(media.map(v=>[v.id,v]))
  const clips=media.filter(v=>['image','video'].includes(v.kind)),sounds=media.filter(v=>v.kind==='audio')
  const shot=m.shots[index],total=lengthOf(m),kind=id=>byId.get(id)?.kind
  const dirty=JSON.stringify(m)!==JSON.stringify(saved||emptyMovie())
  const name=id=>label(byId.get(id))+' · v'+byId.get(id).seq
  useLayoutEffect(()=>{
    dialog.current.showModal()
    return ()=>control.current?.abort()
  },[])
  useEffect(()=>{
    if(busy)return
    const guard=new AbortController()
    let source
    drawFrame(canvas.current,m.ratio)
    if(shot)loadVisual(shot,kind(shot.id),url,guard.signal).then(v=>{
      if(guard.signal.aborted){disposeVisual(v);return}
      source=v;drawFrame(canvas.current,m.ratio,shot,v,shot.seconds/2)
    }).catch(()=>{if(!guard.signal.aborted)say('无法读取素材，请检查格式或入点')})
    return ()=>{guard.abort();disposeVisual(source)}
  },[shot,m.ratio,busy])
  function refresh(next,i){
    set(next);pick(Math.max(0,Math.min(i,next.shots.length-1)));say('');show('');warn(false);move(0)
  }
  function edit(change,i=index){
    if(busy)return
    const next={...m,...change}
    if(!validMovie(next,versions)){say('最多 30 个分镜、8 条音轨，总长不超过 120 秒');return}
    stash([...past.slice(-39),[m,index]]);redo([]);refresh(next,i)
  }
  function update(patch){edit({shots:m.shots.map((s,i)=>index===i?{...s,...patch}:s)})}
  function track(i,patch){edit({tracks:m.tracks.map((t,j)=>i===j?{...t,...patch}:t)})}
  function shift(delta){
    const shots=[...m.shots]
    shots.splice(index,1);shots.splice(index+delta,0,shot);edit({shots},index+delta)
  }
  function dismiss(){if(!busy){if(dirty)warn(true);else close()}}
  async function run(mode){
    if(flag.current)return
    flag.current=true
    const guard=new AbortController()
    control.current=guard
    lock(mode);say('');show('');warn(false);move(0)
    try{
      const rev=mode==='预览'?null:await commit(m)
      if(mode==='保存'){say('分镜与音轨已保存');return}
      if(guard.signal.aborted)return
      const blob=await renderMovie(canvas.current,m,kind,url,mode==='导出'?type:null,guard.signal,(t)=>move(t))
      if(!blob){say('预览结束');return}
      if(guard.signal.aborted)return
      lock('校验')
      const result=await request('/save-movie?revision='+rev,undefined,{method:'POST',headers:{'content-type':blob.type},body:blob})
      show(result.path);say('已导出并校验成片')
    }catch(e){say(guard.signal.aborted?'已停止':e.message)}
    finally{lock('');flag.current=false;control.current=null}
  }
  function add(list,caption,apply){
    return <select aria-label={caption} value="" disabled={!list.length||!!busy} onChange={e=>apply(e.target.value)}>
      <option disabled value="">{list.length?'＋ '+caption:'请先导入'+caption}</option>
      {list.map(v=><option value={v.id} key={v.id}>{name(v.id)}</option>)}</select>
  }
  return <dialog ref={dialog} aria-label="短片剪辑" className="sheet-editor movie-editor" onKeyDown={e=>e.stopPropagation()}
    onCancel={e=>{e.preventDefault();dismiss()}}>
    <header>
      <strong>短片剪辑</strong>
      <select value={m.ratio} disabled={!!busy} aria-label="短片比例" onChange={e=>edit({ratio:e.target.value})}>
        {Object.keys(formats).map(k=><option key={k} value={k}>{k} · {formats[k].join(' × ')}</option>)}
      </select>
      <button disabled={!!busy||!past.length} onClick={()=>{redo([...future,[m,index]]);stash(past.slice(0,-1));refresh(...past.at(-1))}}>撤销</button>
      <button disabled={!!busy||!future.length} onClick={()=>{stash([...past,[m,index]]);redo(future.slice(0,-1));refresh(...future.at(-1))}}>重做</button>
      <button className="save-page" disabled={!!busy} onClick={()=>run('保存')}>保存短片</button>
      <button disabled={!!busy} onClick={dismiss}>关闭</button>
    </header>
    <div className="sheet-body">
      <div className="movie-stage">
        <div className="monitor"><canvas ref={canvas} aria-label="短片画面"/>
          {!shot&&<span>从素材库添加图片或视频，开始第一个分镜</span>}</div>
        <div className="movie-cuts">
          {m.shots.map((s,i)=><button key={i} disabled={!!busy} aria-pressed={index===i} onClick={()=>pick(i)}
            style={{width:Math.min(190,78+s.seconds*8)}} title={name(s.id)}>
            <b>{String(i+1).padStart(2,'0')} · {s.seconds}s</b>{s.caption||name(s.id)}</button>)}
        </div>
        <progress value={pos} max={total||1}/>
      </div>
      <aside inert={!!busy}>
        <strong>分镜 · {m.shots.length} / 30</strong>
        {add(clips,'图片或视频',id=>edit({shots:[...m.shots,newShot(id)]},m.shots.length))}
        {shot&&<>
          <section>
            <button disabled={!index} onClick={()=>shift(-1)}>前移</button>
            <button disabled={index===m.shots.length-1} onClick={()=>shift(1)}>后移</button>
            <button onClick={()=>edit({shots:m.shots.filter((_,i)=>index!==i)})}>删除镜头</button>
          </section>
          <section><Seconds title="时长（秒）" value={shot.seconds} min={.25} max={30} change={seconds=>update({seconds})}/>
            {kind(shot.id)==='video'&&<Seconds title="视频入点" value={shot.trim} max={3600} change={trim=>update({trim})}/>}</section>
          {kind(shot.id)==='video'&&<><label>原声 {shot.volume}%<input type="range" value={shot.volume} onChange={e=>update({volume:+e.target.value})}/></label>
            <small>视频不足时长时，保留最后一帧。</small></>}
          <section><select aria-label="画面缩放" value={shot.fit} onChange={e=>update({fit:e.target.value})}>
            <option value="contain">完整显示</option><option value="cover">裁切铺满</option></select>
            <label className="fade"><input type="checkbox" checked={shot.fade} onChange={e=>update({fade:e.target.checked})}/>淡入淡出</label></section>
          <label>字幕<textarea rows={3} value={shot.caption} maxLength={80} onChange={e=>update({caption:e.target.value})}/></label>
        </>}
        <hr/><strong>配音与音乐 · {m.tracks.length} / 8</strong>
        {add(sounds,'音频',id=>edit({tracks:[...m.tracks,newTrack(id)]}))}
        {m.tracks.map((t,i)=><div key={i} className="movie-track">
          <section><span>{name(t.id)}</span><button aria-label={'移除音轨 '+(i+1)} onClick={()=>edit({tracks:m.tracks.filter((_,j)=>j!==i)})}>移除</button></section>
          <section><Seconds title="开始时间" value={t.start} change={start=>track(i,{start})}/>
            <Seconds title="音频入点" value={t.trim} max={3600} change={trim=>track(i,{trim})}/></section>
          <label>音量 {t.volume}%<input type="range" value={t.volume} onChange={e=>track(i,{volume:+e.target.value})}/></label>
        </div>)}
        <small>时间单位为秒。音频随成片结束。导出在本机实时合成，请保持窗口可见。</small>
      </aside>
    </div>
    <footer>
      {ask?<><span>分镜有未保存的修改</span><button onClick={()=>warn(false)}>继续编辑</button><button onClick={close}>放弃修改</button></>:
      busy?<><span role="status">{busy}中 · {pos.toFixed(1)} / {total} 秒</span>
        {['预览','导出'].includes(busy)&&<button onClick={()=>control.current.abort()}>停止</button>}</>:
      <><span role="status">{message||((dirty?'未保存 · ':'')+total+' 秒 · '+(type?'本地合成':'当前环境仅支持预览'))}</span>
        {path&&<input aria-label="成片路径" value={path} readOnly onClick={e=>e.target.select()}/>}
        <button disabled={!total} onClick={()=>run('预览')}>预览短片</button>
        <select aria-label="成片格式" value={type} onChange={e=>encode(e.target.value)}>
          {choices.map(([name,value])=><option value={value} key={value}>{name} · {value.split('=')[1].split('.')[0].split(',')[0]}</option>)}
        </select>
        <button className="primary" disabled={!total||!type} onClick={()=>run('导出')}>导出成片</button></>}
    </footer>
  </dialog>
}
