import {useEffect,useRef,useState} from 'react'

export function MaskEditor({src,save,close}){
  const dialog=useRef(),canvas=useRef(),lines=useRef([]),stroke=useRef()
  const [brush,size]=useState(36),[erase,toggle]=useState(false),[error,fail]=useState('')
  const [ready,loaded]=useState(false),[busy,lock]=useState(false)
  useEffect(()=>{dialog.current.showModal()},[])
  function draw(line,a,b){
    const ctx=canvas.current.getContext('2d')
    ctx.globalCompositeOperation=line.erase?'destination-out':'source-over'
    ctx.lineWidth=line.width
    ctx.lineCap='round'
    ctx.strokeStyle='#7146ff'
    ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.stroke()
  }
  function undo(all=false){
    stroke.current=null
    const c=canvas.current
    c.getContext('2d').clearRect(0,0,c.width,c.height)
    if(all)lines.current=[]
    else lines.current.pop()
    for(const line of lines.current)line.points.forEach((b,i)=>{if(i)draw(line,line.points[i-1],b)})
  }
  function paint(e,start){
    if(!ready||busy||!e.isPrimary)return
    const c=canvas.current,r=c.getBoundingClientRect(),scale=c.width/r.width
    const p=[(e.clientX-r.x)*scale,(e.clientY-r.y)*c.height/r.height]
    if(start){
      if(e.button!==0)return
      c.setPointerCapture(e.pointerId)
      stroke.current={points:[[p[0]+.1,p[1]]],width:brush*scale,erase}
      lines.current.push(stroke.current)
    }
    const line=stroke.current
    if(line){draw(line,line.points.at(-1),p);line.points.push(p)}
  }
  async function apply(){
    lock(true)
    try{
      const c=canvas.current,out=document.createElement('canvas')
      out.width=c.width;out.height=c.height
      const ctx=out.getContext('2d')
      ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height)
      ctx.globalCompositeOperation='destination-out';ctx.drawImage(c,0,0)
      const pixels=ctx.getImageData(0,0,c.width,c.height).data
      let keep=false,change=false
      for(let i=3;i<pixels.length;i+=4){
        if(pixels[i]===0)change=true
        if(pixels[i]===255)keep=true
        if(keep&&change)break
      }
      if(!keep||!change)throw Error('请涂出要重绘的局部，保留部分原图')
      const blob=await new Promise(resolve=>out.toBlob(resolve,'image/png'))
      if(!blob||blob.size>4*1024*1024)throw Error('蒙版过大，请减少笔触')
      await save(blob)
    }catch(e){fail(e.message);lock(false)}
  }
  return <dialog ref={dialog} aria-label="绘制局部蒙版" className="mask-editor" onCancel={e=>{e.preventDefault();if(!busy)close()}} onKeyDown={e=>e.stopPropagation()}>
    <header><strong>局部重绘</strong><span>紫色区域交给模型修改，未涂区域也可能有变化</span></header>
    <div className="mask-stage"><div>
      <img src={src} alt="第一张参考图" draggable={false} onError={()=>fail('底图读取失败')} onLoad={e=>{
        const {naturalWidth:w,naturalHeight:h}=e.target
        if(Math.max(w,h)>8192||w*h>16000000){fail('请先缩小底图至 1600 万像素内，单边不超过 8192');return}
        canvas.current.width=w;canvas.current.height=h;loaded(true)
      }}/>
      <canvas ref={canvas} aria-label="蒙版画笔" onPointerDown={e=>paint(e,true)} onPointerMove={e=>paint(e,false)}
        onLostPointerCapture={()=>{stroke.current=null}}/>
    </div></div>
    {error&&<p role="alert">{error}</p>}
    <footer>
      <button aria-pressed={!erase} onClick={()=>toggle(false)}>画笔</button>
      <button aria-pressed={erase} onClick={()=>toggle(true)}>橡皮</button>
      <input type="range" min="3" max="140" aria-label="笔刷大小" value={brush} onChange={e=>size(+e.target.value)}/>
      <button onClick={()=>undo()}>撤销一笔</button><button onClick={()=>undo(true)}>清除</button>
      <button disabled={busy} onClick={close}>取消</button>
      <button className="primary" disabled={!ready||busy} onClick={apply}>使用蒙版</button>
    </footer>
  </dialog>
}
