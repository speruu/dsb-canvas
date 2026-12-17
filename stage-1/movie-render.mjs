import {formats,lengthOf} from './timeline.mjs'

const types=[
  ['MP4','video/mp4;codecs=avc1.42001f,mp4a.40.2'],
  ['WebM','video/webm;codecs=vp9,opus'],
  ['WebM','video/webm;codecs=vp8,opus']
]
export function codecs(){
  return types.filter(([,type])=>globalThis.MediaRecorder?.isTypeSupported(type))
}
function event(el,name,signal){
  return new Promise((ok,fail)=>{
    const cancel=()=>{clean();fail(Error('已停止'))}
    const loaded=()=>{clean();ok()}
    const error=()=>{clean();fail(Error('无法解码素材，请检查格式或时间范围'))}
    const timer=setTimeout(error,15000)
    function clean(){
      clearTimeout(timer)
      el.removeEventListener('error',error)
      el.removeEventListener(name,loaded)
      signal.removeEventListener('abort',cancel)
    }
    el.addEventListener(name,loaded)
    el.addEventListener('error',error)
    signal.addEventListener('abort',cancel)
    if(signal.aborted)cancel()
  })
}
export function drawFrame(canvas,ratio,shot,source,elapsed){
  const [w,h]=formats[ratio]
  if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
  const ctx=canvas.getContext('2d',{alpha:false})
  ctx.fillStyle='#151524';ctx.fillRect(0,0,w,h)
  if(!source)return
  const x=source.videoWidth||source.naturalWidth,y=source.videoHeight||source.naturalHeight
  const k=(shot.fit==='cover'?Math.max:Math.min)(w/x,h/y)
  ctx.save()
  if(shot.fade)ctx.globalAlpha=Math.max(0,Math.min(1,elapsed*4,(shot.seconds-elapsed)*4))
  ctx.drawImage(source,(w-x*k)/2,(h-y*k)/2,x*k,y*k)
  if(shot.caption){
    const font=Math.round(Math.min(w,h)*.052)
    ctx.font='600 '+font+'px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle'
    const lines=['']
    for(const ch of shot.caption){
      if(ch==='\n'||ctx.measureText(lines.at(-1)+ch).width>w*.88)lines.push('')
      if(ch!=='\n')lines[lines.length-1]+=ch
    }
    const lh=font*1.35,top=h*.93-lh*lines.length
    ctx.fillStyle='#000a';ctx.fillRect(0,top-lh*.15,w,lh*(lines.length+.3))
    ctx.fillStyle='#fff';lines.forEach((l,i)=>ctx.fillText(l,w/2,top+lh*(i+.5)))
  }
  ctx.restore()
}

export async function loadVisual(shot,kind,url,signal){
  if(kind==='image'){
    const img=new Image()
    img.src=url(shot.id)
    await img.decode()
    return img
  }
  const v=document.createElement('video')
  v.preload='auto';v.playsInline=true
  const loaded=event(v,'loadeddata',signal)
  v.src=url(shot.id)
  await loaded
  if(!v.videoWidth||!Number.isFinite(v.duration)||shot.trim>=v.duration)throw Error('请检查视频和入点')
  if(shot.trim){const ready=event(v,'seeked',signal);v.currentTime=shot.trim;await ready}
  return v
}
export function disposeVisual(source){
  if(source?.tagName==='VIDEO'){source.pause();source.removeAttribute('src');source.load()}
}
async function verify(blob,ratio,signal){
  const v=document.createElement('video'),src=URL.createObjectURL(blob)
  try{
    const loaded=event(v,'loadeddata',signal)
    v.src=src;await loaded
    const [w,h]=formats[ratio]
    if(v.videoWidth!==w||v.videoHeight!==h)throw Error('导出尺寸与分镜不一致')
  }finally{disposeVisual(v);URL.revokeObjectURL(src)}
}

// One audio clock drives both the visual cuts and all scheduled audio sources.
// Only project media is captured. Never request microphone or screen access.
export async function renderMovie(canvas,movie,kind,url,type,signal,progress){
  const duration=lengthOf(movie)
  if(!duration)throw Error('请先添加分镜')
  if(movie.tracks.some(t=>t.start>=duration))throw Error('音轨开始时间须在成片内')
  if(!globalThis.AudioContext||type&&!canvas.captureStream)throw Error('当前环境不支持音视频合成')
  const audio=new AudioContext({sampleRate:48000})
  const output=audio.createMediaStreamDestination()
  const visuals=[],sounds=[],streams=[]
  let recorder
  const dest=type?output:audio.destination
  const check=()=>{
    if(signal.aborted)throw Error('已停止')
    if(document.hidden)throw Error('请保持窗口可见，导出已停止')
  }
  const mixer=volume=>{
    const gain=audio.createGain()
    gain.gain.value=volume/100
    gain.connect(dest)
    return gain
  }
  try{
    await audio.resume()
    let memory=0
    const cache=new Map()
    for(const track of movie.tracks){
      check()
      if(!cache.has(track.id)){
        const r=await fetch(url(track.id),{signal})
        if(!r.ok)throw Error('音频读取失败')
        const buffer=await audio.decodeAudioData(await r.arrayBuffer())
        memory+=buffer.length*buffer.numberOfChannels*4
        if(memory>192*1024*1024)throw Error('音频过长，请先裁短素材')
        cache.set(track.id,buffer)
      }
      const src=audio.createBufferSource()
      src.buffer=cache.get(track.id)
      if(track.trim>=src.buffer.duration)throw Error('音频入点超过素材时长')
      src.connect(mixer(track.volume));sounds.push({src,track})
    }
    const images=new Map()
    for(const shot of movie.shots){
      check()
      const s=images.get(shot.id)||await loadVisual(shot,kind(shot.id),url,signal)
      visuals.push(s)
      if(s.tagName==='VIDEO')audio.createMediaElementSource(s).connect(mixer(shot.volume))
      else if(!images.has(shot.id)){
        images.set(shot.id,s)
        memory+=s.naturalWidth*s.naturalHeight*4
        if(memory>512*1024*1024)throw Error('解码后素材过大，请缩小图片或分段制作')
      }
    }
    check()
    const paint=(i,t)=>drawFrame(canvas,movie.ratio,movie.shots[i],visuals[i],t)
    paint(0,0)
    let stopped,problem='',size=0
    const parts=[]
    if(type){
      const stream=canvas.captureStream(30)
      streams.push(stream)
      stream.addTrack(output.stream.getAudioTracks()[0])
      recorder=new MediaRecorder(stream,{mimeType:type,videoBitsPerSecond:4500000,audioBitsPerSecond:128000})
      stopped=new Promise(resolve=>{recorder.onstop=resolve})
      recorder.ondataavailable=e=>{
        size+=e.data.size
        if(size>96*1024*1024)problem='成片超过 96 MiB，请缩短时长'
        else if(e.data.size)parts.push(e.data)
      }
      recorder.onerror=()=>{problem='编码器不可用，请换一个格式'}
      recorder.start(500)
    }
    const start=audio.currentTime
    for(const {src,track} of sounds)src.start(start+track.start,track.trim)
    let index=-1,from=0,prev=-1
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>fail(Error('预览或编码超时')),duration*1000+10000)
      const cancel=()=>fail(Error('已停止'))
      let frame,done=false
      function end(){done=true;clearTimeout(timer);cancelAnimationFrame(frame);signal.removeEventListener('abort',cancel)}
      function fail(e){if(!done){end();reject(e)}}
      signal.addEventListener('abort',cancel)
      function tick(){
        if(done)return
        try{
          check()
          if(problem)throw Error(problem)
          const t=audio.currentTime-start
          if(t>=duration){end();resolve();return}
          if(index<0)index=0
          while(index+1<visuals.length&&t>=from+movie.shots[index].seconds){
            visuals[index].pause?.()
            from+=movie.shots[index++].seconds
          }
          const v=visuals[index],local=t-from
          if(index!==prev){
            prev=index
            if(v.tagName==='VIDEO')v.play().catch(()=>{if(!v.paused||prev===visuals.indexOf(v))fail(Error('视频播放失败'))})
          }
          if(v.tagName==='VIDEO'&&!v.ended&&!v.seeking&&Math.abs(v.currentTime-movie.shots[index].trim-local)>.18)
            v.currentTime=Math.min(v.duration,movie.shots[index].trim+local)
          paint(index,local);progress(t,index)
          frame=requestAnimationFrame(tick)
        }catch(e){fail(e)}
      }
      tick()
    })
    if(!type)return null
    if(recorder.state==='inactive')throw Error(problem||'录制提前结束')
    recorder.stop();await stopped;check()
    if(problem||!size)throw Error(problem||'未生成视频')
    const blob=new Blob(parts,{type:type.split(';')[0]})
    await verify(blob,movie.ratio,signal)
    return blob
  }finally{
    if(recorder&&recorder.state!=='inactive')recorder.stop()
    for(const stream of [...streams,output.stream])for(const track of stream.getTracks())track.stop()
    visuals.forEach(disposeVisual)
    await audio.close()
  }
}
