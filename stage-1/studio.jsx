import {referenceCopy} from './asset-grid.jsx'
import {extensionFor,isPhoto,makeUploadCopy,planPhoto} from './upload-copy.mjs'
import {RefPicker} from './ref-picker.jsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MaskEditor } from './mask-editor.jsx'
import { charges } from './media-library.mjs'
import { ability, fitParams, imageProblem, referenceProblem, videoProblem } from './capabilities.mjs'
import { ParameterControls, quote } from './creator.jsx'
import { modelFor } from './model.mjs'
import { videoModes, frameLimit, frameIssue, switchFrames, moveEarlier } from './video-input.mjs'

const marks = {
  artboard:'M6 2v20M18 2v20M2 6h20M2 18h20M9 14l3-4 3 4z',
  panel:'M3 4h18v16H3zM15 4v16M18 8v1M18 12v1',
  check:'m5 12 4 4 10-10',
  logo:'M3 9 12 4l9 5-9 5zM3 13l9 5 9-5M3 17l9 5 9-5',
  image:'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM3 17l5-5 4 4 3-3 6 6M16 8a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0',
  text:'M4 7V4h16v3M12 4v16M8 20h8',
  video:'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  sound:'M4 10v4M8 6v12M12 3v18M16 7v10M20 9v6',
  upload:'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
  folder:'M3 6a1 1 0 0 1 1-1h6l2 3h8a1 1 0 0 1 1 1v10H3z',
  undo:'M4 10h10a6 6 0 0 1 6 6v2M9 5l-5 5 5 5',
  redo:'M20 10H10a6 6 0 0 0-6 6v2M15 5l5 5-5 5',
  settings:'M4 7h8m4 0h4M4 17h3m4 0h9M12 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  runs:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
  assets:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  star:'m10 3 2.6 6.4L19 12l-6.4 2.6L10 21l-2.6-6.4L1 12l6.4-2.6zM19 2v5m-2.5-2.5h5',
  save:'M4 3h13l4 4v14H3V3zM8 3v6h8V3M8 21v-7h8v7',
  eye:'M2 12Q12 -3 22 12 12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  plus:'M12 4v16M4 12h16', down:'m6 9 6 6 6-6', close:'m5 5 14 14M19 5 5 19',
  arrow:'M12 20V4m-7 7 7-7 7 7', download:'M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4',
  flow:'M3 4h6v6H3zM15 14h6v6h-6zM9 7h3v10h3',
}
export function Icon({name,size=18}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={marks[name]}/></svg>
}
export function Tool({name,label,children,...props}) {
  return <button type="button" aria-label={label} title={label} {...props}><Icon name={name}/>{children}</button>
}
export function ProjectMenu({project,busy,changeProject,exportLocalProject,importLocalProject}) {
  const [open,setOpen]=useState(false)
  const [bin,setBin]=useState(false),[filter,search]=useState(''),[edit,modify]=useState(null)
  const [deletion,askDelete]=useState(null)
  const items=bin?(project.recycled||[]):project.projects
  const visible=items.filter(p=>p.name.toLowerCase().includes(filter.trim().toLowerCase()))
  useEffect(()=>{if(!open){modify(null);search('');setBin(false);askDelete(null)}},[open])
  const root=useRef(null), trigger=useRef(null), list=useRef(null), file=useRef(null)
  function dismiss(){setOpen(false);trigger.current?.focus()}
  useEffect(()=>{
    if(!open)return
    const outside=e=>{if(!e.composedPath().includes(root.current))setOpen(false)}
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('focusin',outside,true)
    const item=list.current.querySelector('[aria-current=true]')
    if(item)list.current.scrollTop=Math.max(0,item.offsetTop-list.current.clientHeight/2)
    return ()=>{
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('focusin',outside,true)
    }
  },[open])
  function handle(e){
    e.stopPropagation()
    if(e.key==='Escape'){e.preventDefault();if(deletion)askDelete(null);else dismiss();return}
    if(e.target.tagName==='INPUT')return
    if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
    e.preventDefault()
    if(!open){setOpen(true);return}
    const items=Array.from(root.current.querySelectorAll('.project-popup button:not(:disabled)'))
    const index=items.indexOf(e.target)
    const next=e.key==='End'?items.length-1:e.key==='Home'?0:e.key==='ArrowDown'?index+1:index<=0?items.length-1:index-1
    items[next%items.length]?.focus()
  }
  return <div className="canvas-id" ref={root} onKeyDown={handle}>
    <span><Icon name="logo" size={21}/></span>
    <button className="project-select" ref={trigger} aria-controls="project-picker" aria-expanded={open}
      title="切换或管理项目" aria-label={'切换项目 · '+project.project.name} disabled={busy} onClick={()=>setOpen(!open)}>
      <span>{project.project.name}</span><Icon name="down" size={14}/>
    </button>
    <input hidden type="file" ref={file} accept=".tar,application/x-tar" aria-label="导入项目包"
      onChange={e=>{const selected=e.target.files[0];e.target.value='';if(selected)importLocalProject(selected)}}/>
    {open&&<section className="project-popup" id="project-picker" aria-label="切换项目">
      {deletion?<section className="purge-confirm" role="alertdialog" aria-label="确认彻底删除">
        <strong>{deletion.all?'清空回收站中的全部 '+deletion.ids.length+' 个项目？':'彻底删除「'+deletion.name+'」？'}</strong>
        <p>项目、草稿、素材和运行记录将永久删除，无法恢复。已导出的文件不受影响。</p>
        <footer><button autoFocus onClick={()=>askDelete(null)}>取消</button>
          <button className="danger" disabled={busy} onClick={()=>{
            dismiss()
            changeProject(deletion.all?'emptyTrash':'purge',undefined,undefined,deletion.ids)
          }}>{deletion.all?'确认清空':'确认彻底删除'}</button></footer>
      </section>:<>
      <header>{bin?'回收站':'我的项目'} <small>{items.length}</small>
        {bin?<button className="danger" disabled={busy||!items.length} onClick={()=>askDelete({all:true,ids:items.map(i=>i.key)})}>清空回收站</button>:<Tool name="plus" label="新建空白项目" disabled={busy} onClick={()=>{dismiss();changeProject('new')}}>新建</Tool>}
      </header>
      <section className="project-filter"><input aria-label="搜索项目" placeholder="搜索项目" value={filter} onChange={e=>search(e.target.value)}/>
        <button onClick={()=>{setBin(!bin);search('');modify(null)}}>{bin?'返回项目':'回收站 '+(project.recycled?.length||0)}</button></section>
      <div ref={list}>{visible.map(item=><section className="project-line" key={item.key}>
        {edit?.key===item.key?<form onSubmit={e=>{e.preventDefault();dismiss();changeProject(edit.action,item.key,edit.name)}}>
          {edit.action==='rename'?<input autoFocus maxLength={48} aria-label="项目名称" value={edit.name} onChange={e=>modify({...edit,name:e.target.value})}/>:<small>将「{item.name}」移至回收站？素材和记录将保留。</small>}
          <button type="submit" disabled={!edit.name.trim()}>{edit.action==='rename'?'保存':'确认移入'}</button>
          <button type="button" onClick={()=>modify(null)}>取消</button></form>:
          bin?<><span>{item.name}</span><button onClick={()=>{dismiss();changeProject('restore',item.key)}}>恢复</button><button className="danger" aria-label={'彻底删除 '+item.name} disabled={busy} onClick={()=>askDelete({name:item.name,ids:[item.key]})}>彻底删除</button></>:
          <><button aria-current={project.projectKey===item.key}
          onClick={()=>{dismiss();if(item.key!==project.projectKey)changeProject('select',item.key)}}>
          <Icon name="folder"/><span>{item.name}</span>{project.projectKey===item.key&&<Icon name="check" size={16}/>}</button>
          <button aria-label={'重命名 '+item.name} title="重命名" onClick={()=>modify({...item,action:'rename'})}>改名</button>
          <Tool name="trash" label={'移至回收站 '+item.name} disabled={project.projects.length<2}
            title={project.projects.length<2?'至少保留一个项目':'移至回收站'} onClick={()=>modify({...item,action:'trash'})}/></>}
        </section>)}{!visible.length&&<p>{filter?'没有匹配的项目':'回收站为空'}</p>}</div>
      <footer>
        <Tool name="upload" label="导入项目包" title="在空白项目中导入 TAR" disabled={busy} onClick={()=>{dismiss();file.current.click()}}>导入项目</Tool>
        <Tool name="download" label="导出项目包" disabled={busy} onClick={()=>{dismiss();exportLocalProject()}}>导出项目</Tool>
      </footer></>}
    </section>}
  </div>
}

export function Start({onImport,onImage,onPrompt,onVideo}) {
  return <div className="launch"><div className="folio" aria-hidden="true">
    <div className="swatch"><b/><i/><i/><i/></div>
    <div className="print"><div className="sky"><b/><i/><i/><i/></div></div>
    <div className="film"><svg width="24" height="24" viewBox="0 0 24 24"><path fill="white" d="M7 4v16l13-8z"/></svg></div>
  </div>
  <h1>想创作什么？</h1><p>通用图片与视频，或选择专业商品摄影</p>
  <div><Tool name="upload" label="导入本地素材" onClick={onImport}>导入素材</Tool>
    <Tool name="image" label="通用图片" onClick={onImage}>通用图片</Tool>
    <Tool name="image" label="使用商品摄影提示词" onClick={onPrompt}>商品摄影</Tool>
    <Tool name="video" label="开始视频创作" onClick={onVideo}>制作短片</Tool></div>
  </div>
}

const ratios=['1:1','3:2','2:3','4:5','16:9','9:16']
const generalIdeas={
  image:[
    ['森林插画','水彩插画，一只小狐狸沿着长满苔藓的石阶走进森林，树叶间漏下斑驳的阳光。'],
    ['未来城市','暮色中的海上城市，空中列车穿过层叠的楼宇，远处的灯火映在海面上。']
  ],
  video:[
    ['云海日出','镜头缓慢升出云层，山脊上露出第一缕晨光，云海随风翻涌。'],
    ['纸船漂流','跟随一只纸船穿过雨后的街巷，水面泛起涟漪，纸船缓缓漂入桥下。']
  ]
}
const ideas={
  image:[
    ['白底主图','保留参考商品的真实结构、颜色、材质和标识。纯白背景，主体完整居中，约占画面 85%，柔和接触阴影，不添加道具、文字或水印。'],
    ['场景留白','商品位于右侧三分线，左侧留出干净文案区，浅暖灰墙面和微水泥台面，侧窗自然光，边缘细节清晰，不生成文字。'],
    ['材质特写','微距拍摄商品表面，展示纹理、拼缝与倒角。大面积柔光箱形成连续高光，保持真实粗糙度和尺度。'],
    ['无缝贴图','正交俯视材质表面，均匀漫射光，四边可平铺，保留细微纹理，去除透视、投影、高光、方向性照明与接缝。'],
    ['灰度高度图','按参考纹理输出灰度高度图，白色表示凸起，黑色表示凹陷，保留纹理位置与比例，去除光照和阴影，不添加文字。']
  ],
  video:[
    ['环绕展示','固定商品，镜头平稳环绕约 30 度，保持轮廓和标识一致，让高光缓慢扫过材质表面，结束时停稳。'],
    ['首尾转场','从首帧构图开始，平滑推近并沿主体边缘移动，保持产品几何形状和色彩一致，减速收束到尾帧构图。'],
    ['细节拉远','由材质微距缓慢拉远到商品全景，焦点由表面纹理过渡到完整轮廓，背景稳定，避免忽明忽暗。']
  ]
}

export function QuickDock({attachRef,preview,generating,tools,field,project,request,versions,url,label,settings,execute,mode,setMode,busy,prompt,setPrompt,status,refresh,selected}) {
  const dock=useRef(null), {fold,ratio,imageRefs,videoRefs,videoMode,form,choice}=tools
  const set=k=>v=>field(k,v), collapse=set('fold'), setRatio=set('ratio'), setImages=set('imageRefs'), setVideos=set('videoRefs'), changeVideoMode=set('videoMode'), setForm=set('form'),choose=set('choice')
  useEffect(()=>{
    const el=dock.current, canvas=el.parentElement
    const resize=new ResizeObserver(()=>canvas.style.setProperty('--dock-height',el.offsetHeight+'px'))
    resize.observe(el)
    return ()=>{resize.disconnect();canvas.style.removeProperty('--dock-height')}
  },[])
  const refs=mode==='video'?videoRefs:imageRefs
  const [painting,paint]=useState(false)
  const mask=mode==='image'&&tools.mask?.base===refs[0]?tools.mask:null
  function setRefs(next){
    if(mode==='video')return setVideos(next)
    if(tools.mask?.base!==next[0])field('mask',null)
    setImages(next)
  }
  async function useMask(blob){
    const payload=await request('/upload?name='+encodeURIComponent('局部蒙版.png'),undefined,
      {method:'POST',headers:{'content-type':'application/octet-stream'},body:blob})
    refresh(payload.document)
    field('mask',{base:refs[0],id:payload.versionId})
    paint(false)
  }
  const [expanded,expand]=useState(false)
  const [menu,pick]=useState(false)
  const [inspire,toggleIdeas]=useState(false)
  useEffect(()=>{if(!prompt&&generating)expand(false)},[generating,prompt])
  const priorPrompt=useRef(prompt)
  useEffect(()=>{if(prompt&&priorPrompt.current!==prompt)collapse(false);priorPrompt.current=prompt},[prompt])
  useEffect(()=>{
    if(!menu&&!inspire)return
    const outside=e=>{if(!e.composedPath().includes(dock.current)){pick(false);toggleIdeas(false)}}
    document.addEventListener('pointerdown',outside,true)
    return ()=>document.removeEventListener('pointerdown',outside,true)
  },[menu,inspire])
  const [warning,warn]=useState('')
  const [reading,setReading]=useState(false)
  const [progress,setProgress]=useState('')
  const projectRef=useRef(project.projectKey)
  useEffect(()=>{projectRef.current=project.projectKey},[project.projectKey])
  const text=useRef(null), files=useRef(null)
  const models=project.generation.models
  const sources=(status.sources||[]).filter(p=>p.available)
  const channel=project.generation.available && !!models.image?.length
  const missingKey=project.generation.state==='credential_missing'
  const showChannel=channel||missingKey||!!project.generation.channelName
  const channelLabel=project.generation.channelName||'自定义渠道'
  const channelHint=missingKey?'未加载密钥，请检查系统环境变量后重启宿主':'请在模型管理中启用对应模型'
  const kind=mode==='video'?'video':'image'
  // Pin the first usable source. Losing a subscription must never silently switch to a paid channel.
  const preferred=sources.find(p=>!p.experimental)
  const first=preferred?'local:'+preferred.id:channel?'channel':''
  useEffect(()=>{if(!choice&&!status.checking&&first)choose(first)},[choice,first,status.checking])
  const source=choice||(!status.checking?first:'')
  const provider=sources.find(p=>'local:'+p.id===source)
  const local=kind==='image' && !!provider
  const model=!local && modelFor(models,kind,form[kind])
  const channelReady=(kind==='video'||source==='channel')&&project.generation.available&&!!models[kind]?.length
  const ready=local||channelReady&&!!model
  useLayoutEffect(()=>{
    if(!channelReady||!model)return
    const current=form[kind]
    if(!current.modelId||model.edit||model.field||model.recipe){
      const next=fitParams(kind,model,{...current,modelId:model.id},!!refs.length)
      if(JSON.stringify(current)===JSON.stringify(next))return
      setForm(old=>({...old,[kind]:next}))
    }
  },[channelReady,model,kind,form,refs.length])
  const usable=versions.filter(v=>v.kind==='image'&&!!v.sha256)
  const oversized=usable.filter(v=>refs.includes(v.id)&&v.byteLength>7*1024*1024)
  const caps=ability(kind,local?provider:model,project.generation.standardReferences??project.generation.imageReferences)
  const capacity=kind==='video'&&ready?caps.maxRefs:0
  const videoInput=capacity>0
  const max=local?provider.maxRefs:!ready?0:kind==='video'?frameLimit(videoMode,capacity):
    caps.maxRefs
  const videoIssue=kind==='video'&&ready&&(frameIssue(videoMode,capacity,refs.length)||
    videoProblem(model,form.video,refs.length,videoMode==='text'?undefined:videoMode))
  const [savedFrames,saveFrames]=useState(null)
  const reserve=savedFrames?.project===project.projectKey&&savedFrames?.active===videoRefs?savedFrames:null
  function selectVideoMode(id){
    if(id===videoMode&&refs.length<=max)return
    const next=switchFrames(videoRefs,reserve,frameLimit(id,capacity))
    saveFrames(next.active.length<next.all.length?{...next,project:project.projectKey}:null)
    changeVideoMode(id);setVideos(next.active);pick(false);warn('')
  }
  const frameLabel=i=>videoInput&&['first','pair'].includes(videoMode)?(i?'尾帧':'首帧'):'参考图 '+(i+1)
  const disabled=busy||reading
  const [cleared,rememberClear]=useState(null)
  useEffect(()=>{
    if(!cleared)return
    if(prompt||refs.length||cleared.kind!==kind||cleared.source!==source||cleared.model!==model?.id||cleared.videoMode!==videoMode){
      rememberClear(null);return
    }
    const timer=setTimeout(()=>rememberClear(null),8000)
    return ()=>clearTimeout(timer)
  },[cleared,kind,prompt,refs,source,model?.id,videoMode])
  function attach(items){
    if(disabled)return
    if(kind==='video'&&!max){
      collapse(false)
      warn(!ready?'请先连接视频服务':videoInput?'请先切换到支持图片的模式':'当前模型仅支持文生视频')
      return
    }
    const large=items.filter(v=>v.kind==='image'&&v.sha256&&v.byteLength>7*1024*1024)
    if(!large.length){attachIds(items.map(v=>v.id));return}
    const key=project.projectKey
    setReading(true);setProgress('正在为 '+large.length+' 张大图制作副本…')
    void (async()=>{
      try{
        const ids=[]
        for(const v of items){
          if(v.kind!=='image'||!v.sha256||v.byteLength<=7*1024*1024){ids.push(v.id);continue}
          const response=await fetch(url(v))
          if(!response.ok)throw new Error('原图读取失败：'+(label(v)||v.id))
          const copy=await makeUploadCopy(await response.blob(),{onProgress:p=>setProgress('正在压缩副本 '+Math.round(p*100)+'%')})
          if(!dock.current||projectRef.current!==key)return
          const payload=await request('/upload?name='+encodeURIComponent('参考副本-'+v.id.slice(0,6)+extensionFor(copy.type)),undefined,
            {method:'POST',headers:{'content-type':'application/octet-stream'},body:copy})
          if(!dock.current||projectRef.current!==key)return
          refresh(payload.document)
          ids.push(payload.versionId)
        }
        if(attachIds(ids))warn('大图已改用 7 MiB 以内等比副本，原图保留在素材库')
      }catch(e){warn(e.message)}
      finally{setReading(false);setProgress('')}
    })()
  }
  function attachIds(ids){
    const next=[...new Set([...refs,...ids])]
    collapse(false)
    if(next.length>max&&max){warn('当前最多使用 '+max+' 张，请减少选择或更换模型');return}
    if(next.length>(kind==='video'?5:16)){warn('超过可选参考图数量');return}
    setRefs(next);pick(false);return true
  }
  useLayoutEffect(()=>{attachRef.current=attach;return ()=>{attachRef.current=null}})
  async function shrink(){
    if(disabled||!oversized.length)return
    setReading(true)
    try{
      const next=[...refs]
      for(const v of oversized){
        const response=await fetch(url(v))
        if(!response.ok)throw Error('本地原图无法读取，请检查文件')
        const blob=await referenceCopy(await response.blob())
        if(!dock.current)return
        const result=await request('/upload?name='+encodeURIComponent('参考副本-'+v.id.slice(0,6)+(blob.type==='image/jpeg'?'.jpg':'.png')),undefined,
          {method:'POST',headers:{'content-type':'application/octet-stream'},body:blob})
        refresh(result.document)
        next[next.indexOf(v.id)]=result.versionId
      }
      setRefs(next);warn('')
    }catch(e){warn(e.message)}finally{setReading(false)}
  }
  const submit=()=>{
    if(disabled)return
    if(!ready){settings(missingKey?'connect':kind);return}
    if(videoIssue)return
    if(mask&&!caps.mask){warn('当前来源不支持局部蒙版，请先移除蒙版或选择已核验的编辑模型');return}
    if(!prompt.trim()){text.current?.focus();return}
    if(oversized.length){warn('请先制作参考副本，原图会保留');return}
    const overflow=!local&&referenceProblem(model,[...refs.map(id=>usable.find(v=>v.id===id)?.byteLength||0),mask?.byteLength||0])
    if(overflow){warn(overflow);return}
    if(refs.some(id=>!usable.some(v=>v.id===id))){warn('项目中缺少该图片版本，请从素材库重新添加');return}
    if(refs.length>max){warn(max?'已选 '+refs.length+' 张，当前模型最多支持 '+max+' 张。请移除 '+(refs.length-max)+' 张或切换模型。':kind==='image'&&!local?'参考图接口尚未核验。请到生成设置 → 模型管理，核验参数与参考图并保存。':'当前模式不接收参考图，请切换模式或移除参考图。');return}
    const issue=!local&&kind==='image'&&imageProblem(model,form.image,refs.length,mask)
    if(issue){warn(issue);return}
    execute({mode:local?'subscription':mode,provider:local?provider:null,kind,params:local?{size:'1024x1024',count:1}:form[kind],prompt:prompt.trim(),refs,maskId:mask?.id,referenceMode:videoInput&&videoMode!=='text'?videoMode:undefined,ratio})
  }
  async function upload(list){
    if(disabled||!list.length)return
    if(list.length+refs.length>max){warn('当前最多使用 '+max+' 张参考图');return}
    let ids=[...refs]
    const notes=[]
    const key=project.projectKey
    const alive=()=>Boolean(dock.current)&&projectRef.current===key
    warn('');setReading(true);setProgress('准备上传…')
    try{
      for(const f of list){
        if(!isPhoto(f))throw Error('请使用 PNG、JPEG 或 WebP 图片')
        if(!alive())return
        const plan=planPhoto(f)
        let refId=null
        if(plan.action==='original'){
          const payload=await request('/upload?name='+encodeURIComponent(f.name),undefined,{method:'POST',headers:{'content-type':'application/octet-stream'},body:f})
          if(!alive())return
          refresh(payload.document)
          if(payload.document.assetVersions.find(v=>v.id===payload.versionId)?.kind!=='image')throw Error('文件内容不是图片')
          refId=payload.versionId
        }else{
          setProgress('正在制作 7 MiB 以内副本…')
          const copy=await makeUploadCopy(f,{onProgress:p=>setProgress('正在压缩副本 '+Math.round(p*100)+'%')})
          if(!alive())return
          if(plan.keepOriginal){
            try{
              setProgress('正在保存原图素材…')
              const original=await request('/upload?name='+encodeURIComponent(f.name),undefined,{method:'POST',headers:{'content-type':'application/octet-stream'},body:f})
              if(alive())refresh(original.document)
            }catch(error){
              if(error.status!==413&&!/MiB|大小限制|413/.test(error.message))throw error
              notes.push('原图超过通道限制，仅保留副本')
            }
            if(!alive())return
          }else notes.push('原图超过 20 MiB，仅上传等比副本')
          setProgress('正在上传副本…')
          const payload=await request('/upload?name='+encodeURIComponent('参考副本-'+f.name.replace(/\.[^.]+$/,'')+extensionFor(copy.type)),undefined,
            {method:'POST',headers:{'content-type':'application/octet-stream'},body:copy})
          if(!alive())return
          refresh(payload.document)
          if(payload.document.assetVersions.find(v=>v.id===payload.versionId)?.kind!=='image')throw Error('副本内容不是图片')
          refId=payload.versionId
          notes.push('已用等比副本作参考')
        }
        if(refId&&!ids.includes(refId)){ids=[...ids,refId];setRefs(ids)}
      }
      pick(false)
      const unique=[...new Set(notes)]
      if(unique.length)warn(unique.join('；'))
    }catch(e){warn(e.message)}
    finally{setReading(false);setProgress('')}
  }
  return <div ref={dock} className={"quickdock"+(fold?" folded":expanded?" writing":"")} onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape'){if(!menu&&!inspire&&expanded)expand(false);pick(false);toggleIdeas(false)}}}>
    {fold?<button className="unfold" onClick={()=>collapse(false)}><Icon name={kind}/>展开创作栏{prompt.trim()?' · 有草稿':''}</button>:<>
    <div className="q-tabs" role="group" aria-label="创作工具">
      {[['image','image','图片'],['video','video','视频']].map(([key,icon,caption])=>
      <Tool name={icon} key={key} label={caption} disabled={disabled} aria-pressed={mode===key} onClick={()=>{setMode(key);warn('');pick(false);toggleIdeas(false)}}>{caption}</Tool>)}
      <Tool name="sound" label="语音合成" onClick={()=>settings('speech')} disabled={disabled}>{project.generation.models.speech?.some(m=>['music','sound','transcript'].includes(m.recipe?.type))?'音频':'语音'}</Tool>
      <Tool name="star" label="提示词灵感" aria-expanded={inspire} disabled={disabled} onClick={()=>{pick(false);toggleIdeas(!inspire)}}>灵感</Tool>
      <div className="source-select">
        {kind==='image'&&<>
        {first||sources.length||showChannel?<label className="source-picker" data-paid={source==='channel'}>
          <span>来源</span><select aria-label="图片来源" title={source==='channel'?channelLabel+' · '+(channel?'提交前确认费用':channelHint):provider?.experimental?'实验接口 · 账号及费用待核验':provider?.bridge?'本机桥接服务':'使用本地订阅额度'} disabled={disabled||status.checking} value={source} onChange={e=>{
          if(e.target.value==='settings'){settings('image');return}
          choose(e.target.value);pick(false);warn('')
        }}>
          {!local&&!channelReady&&!(source==='channel'&&showChannel)&&<option value={source} disabled>请选择来源</option>}
          {sources.map(p=><option key={p.id} value={'local:'+p.id}>{p.bridge?'本机桥接':'本地订阅'} · {p.name}</option>)}
          {showChannel&&<option value="channel">{model?.priceUnit?charges[model.priceUnit]||({image:'按张付费',second:'按秒付费'})[model.priceUnit]:model?.recipe?.charge&&model.recipe.charge!=='default'?charges[model.recipe.charge]:'按张付费'} · {channelLabel}{channel?'':missingKey?'（密钥未加载）':'（待配置）'}</option>}
          <option value="settings">管理生成来源…</option>
        </select></label>:<button disabled={disabled||status.checking} onClick={()=>settings('image')}>{status.checking?'检测中…':'连接图片服务'}</button>}
      </>}
        <Tool name="settings" label="管理生成来源" className="manage-source" onClick={()=>settings(kind)} disabled={disabled}>模型中心</Tool>
        <Tool name="down" label="收起创作栏" onClick={()=>{pick(false);toggleIdeas(false);collapse(true)}} disabled={disabled}/>
      </div>
    </div>
    {kind==='video'&&project.generation.channelName&&<small className="source-caption">视频来源 · {model?.priceUnit?charges[model.priceUnit]||({image:'按张付费',second:'按秒付费'})[model.priceUnit]:model?.recipe?.charge&&model.recipe.charge!=='default'?charges[model.recipe.charge]:'按秒付费'} · {project.generation.channelName}</small>}
    {kind==='video'&&ready&&<div className="frame-switch">
      {videoModes.filter(([, ,min])=>capacity>=min).map(([id,title])=>
        <button type="button" key={id} aria-pressed={videoMode===id} disabled={disabled} onClick={()=>selectVideoMode(id)}>{title}</button>)}
      <small role="status" className={videoIssue?'frame-issue':''}>
        {videoIssue||(max?refs.length+' / '+max+' 张参考图':videoInput?'仅发送文字':'当前模型仅支持文字')}
      </small>
      {reserve&&<small>暂存 {reserve.all.length-refs.length} 张 · 修改素材前切回可恢复</small>}
    </div>}
    <div className="q-fields" onDragOver={e=>{if(max&&e.dataTransfer.types.includes('Files')){e.preventDefault();e.stopPropagation()}}}
      onDrop={e=>{if(max&&e.dataTransfer.files.length){e.preventDefault();e.stopPropagation();if(!disabled)void upload(Array.from(e.dataTransfer.files))}}}>
      {max>0&&<Tool name="plus" label="添加参考图" className="refbtn" onClick={()=>{toggleIdeas(false);pick(!menu)}} disabled={disabled||refs.length>=max}><small>{videoInput&&['first','pair'].includes(videoMode)?frameLabel(Math.min(refs.length,max-1)):'参考图'}</small></Tool>}
      <textarea ref={text} aria-label="创意描述" rows={expanded?14:6} value={prompt} maxLength="4000" disabled={disabled}
        onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing)submit()}}
        onPaste={e=>{if(max&&e.clipboardData.files.length){e.preventDefault();void upload(Array.from(e.clipboardData.files))}}}
        onChange={e=>setPrompt(e.target.value)}
        placeholder={kind==='video'?videoModes.find(([id])=>id===videoMode)?.[3]:max?'描述想要的画面，或添加参考图并说明修改区域…':'写下画面构想…'} />
      <div className="writing-actions">
        <button type="button" aria-expanded={expanded} onClick={()=>{expand(!expanded);text.current?.focus()}}>{expanded?'缩小':'展开'}文案</button>
        <small>{prompt.length} / 4000</small>
        {progress&&<small className="source-caption" role="status">{progress}</small>}
      {prompt||refs.length?<button type="button" className="dock-reset" aria-label="清空文案和参考图" title="仅清空当前文案与参考图，保留节点和素材" disabled={disabled} onClick={()=>{
        rememberClear({prompt,refs,mask,kind,source,model:model?.id,videoMode})
        setPrompt('');setRefs([]);warn('');pick(false);toggleIdeas(false);text.current?.focus()
      }}><Icon name="trash" size={14}/>清空</button>:cleared&&<button type="button" className="dock-reset" aria-label="撤销清空" disabled={disabled} onClick={()=>{
        setPrompt(cleared.prompt);setRefs(cleared.refs);if(cleared.mask)field('mask',cleared.mask);rememberClear(null);text.current?.focus()
      }}>撤销清空</button>}
      </div>
    </div>
    {kind==='video'&&refs.length>0&&<div className="q-refs">
      {refs.map((id,i)=><div key={id} className="video-frame">
        <button type="button" disabled={disabled} onClick={()=>{setVideos(refs.filter(r=>r!==id));warn('')}} title={'移除'+frameLabel(i)} aria-label={'移除'+frameLabel(i)}>
          <img src={url({id})} alt={frameLabel(i)}/><span>×</span></button>
        {videoMode==='multi'&&i>0?<button type="button" className="swap-frames" disabled={disabled}
          aria-label={'前移参考图 '+(i+1)} onClick={()=>setVideos(moveEarlier(refs,i))}>← 图 {i+1}</button>:
          <small>{videoMode==='multi'?'图 1':frameLabel(i)}</small>}
      </div>)}
      {refs.length>1&&<button type="button" className="swap-frames" disabled={disabled} onClick={()=>setVideos([...refs].reverse())}>{videoMode==='pair'?'互换首尾':'反转顺序'}</button>}
    </div>}
    {kind==='image'&&refs.length>0&&<div className="q-refs">{refs.map((id,i)=><button key={id} disabled={disabled} onClick={()=>{setRefs(refs.filter(r=>r!==id));warn('')}} title={'移除'+frameLabel(i)}>
    <img src={url({id})} alt={frameLabel(i)}/><span>×</span></button>)}{refs.length>1&&<button type="button" className="swap-frames" disabled={disabled} onClick={()=>setRefs([...refs].reverse())}>反转顺序</button>}<small>{refs.length} / {max} 张参考图</small></div>}
    {kind==='image'&&!!refs.length&&(mask||caps.mask)&&<div className="q-refs">
      {caps.mask&&<button className="mask-link" disabled={disabled} onClick={()=>{
        if(versions.find(v=>v.id===refs[0])?.mediaType!=='image/png'){warn('请先将底图通过「编辑图片」另存为 PNG，再作为首张参考');return}
        warn('');paint(true)
      }}>{mask?'重新绘制':'局部重绘'}</button>}
      {mask&&<button className="mask-link" disabled={disabled} onClick={()=>field('mask',null)}>移除蒙版</button>}
      <small>{mask?'已绑定首图 · 提交会发送蒙版':'以第一张 PNG 为底图'} · 编辑仅输出 1 张</small>
    </div>}
    {painting&&<MaskEditor src={url({id:refs[0]})} close={()=>paint(false)} save={useMask}/>}
    {kind==='image'&&ready&&!max&&!local&&<small className="source-caption">暂未核验参考图 · <button className="mask-link" type="button" disabled={disabled||generating} onClick={()=>{warn('');settings({verifyImage:model.id})}}>核验当前模型</button></small>}
    {model?.recipe&&kind==='image'&&max>0&&!refs.length&&<small className="source-caption">最多参考 {max} 张{caps.mask?' · 支持蒙版':''}</small>}
    {model?.edit&&<small className="source-caption">参考图 {refs.length} / {max} · {caps.mask?'支持蒙版 · ':''}编辑输出 1 张</small>}
    {model?.field&&<small className="source-caption">可拖入或粘贴参考图 · 按添加顺序发送 · 在描述中指定画幅</small>}
    {oversized.length>0&&<small className="warn">{oversized.length} 张超过 7 MiB · 保留原图，按比例缩小 <button className="mask-link" disabled={disabled} onClick={shrink}>制作参考副本</button></small>}
    {warning&&<small className="warn" role="alert">{warning}</small>}
    {inspire&&<section className="ref-menu idea-box"><div><strong>{kind==='image'?'通用图片':'通用视频'}</strong><Tool name="close" label="关闭灵感" onClick={()=>toggleIdeas(false)}/></div>
      <small>点击追加到描述，可继续修改。不会自动生成。</small>
      {[generalIdeas[kind],ideas[kind]].flatMap((group,index)=>[
        index===1&&<div key='professional'><strong>专业 · {kind==='image'?'商品与材质':'运镜与转场'}</strong></div>,
        ...group.map(([name,body])=><button key={name} disabled={disabled||prompt.length+body.length+1>4000} onClick={()=>{
        setPrompt([prompt.trim(),body].filter(Boolean).join('\n'));toggleIdeas(false);text.current?.focus()
      }}><b>{name}</b><small>{body}</small></button>)
      ])}</section>}
    {menu&&max>0&&<RefPicker project={project.project.id} items={usable} used={refs} limit={max} url={url} label={label} preview={preview}
      frameLabel={frameLabel} disabled={disabled||reading}
      onUpload={()=>files.current?.click()} onFiles={list=>void upload(list)}
      quickAdd={selected&&usable.includes(selected)&&!refs.includes(selected.id)?{label:'使用画布选中图片',apply:()=>attach([selected])}:null}
      onClose={()=>pick(false)} onApply={items=>attach(items)}/>}
    <input ref={files} hidden type="file" multiple={max>1} accept="image/png,image/jpeg,image/webp" aria-label="选择多张参考图" onChange={e=>{void upload(Array.from(e.target.files));e.target.value=''}}/>
    <footer>
      {local?<><select aria-label="目标画幅" value={ratio} onChange={e=>setRatio(e.target.value)} disabled={disabled}>
        {ratios.map(r=><option key={r} value={r}>{r}</option>)}</select>
        <small className="source-caption"><i/>{provider.experimental?'实验接口 · 请核对费用':provider.bridge?'费用以桥接服务为准':'使用订阅额度'}</small>
        <small className="resolution-info">原生尺寸随模型 · 可放大导出</small></>:channelReady?
        <ParameterControls kind={kind} area="快捷" hasRef={!!refs.length} params={form[kind]} models={models[kind]} onParam={(k,v)=>{
          warn('')
          if(k==='modelId'){
            pick(false)
            if(kind==='video'&&!refs.length&&!frameLimit(videoMode,ability('video',models.video.find(m=>m.id===v)).maxRefs))changeVideoMode('text')
          }
          const next={...form[kind],[k]:v}
          setForm({...form,[kind]:k==='modelId'?fitParams(kind,modelFor(models,kind,next),{...next,...(kind==='image'?{count:1}:{})},!!refs.length):next})
        }} disabled={disabled}/>:
        <small>{showChannel&&(source==='channel'||kind==='video')?channelHint:kind==='video'?'连接视频服务后即可生成':status.checking?'正在检测图片来源':first?'请重新选择图片来源':'未连接 · 可导入素材并编辑'}</small>}
      <button type="button" disabled={disabled||(kind==='image'&&status.checking)||(ready&&!prompt.trim())||!!videoIssue} className="create-now" onClick={submit}>
      {!ready?'去设置':local?'生成图片':quote(kind,form[kind],model)}<Icon name="arrow" size={16}/></button>
    </footer></>}
  </div>
}

export function Preview({ editPhoto, version, url, label, close, desktop, request }) {
  const ref=useRef(null), [dimensions,setDimensions]=useState(''), [error,setError]=useState('')
  const [edge,setEdge]=useState(0), [saving,setSaving]=useState(false)
  useEffect(()=>{ref.current.showModal()},[])
  const [path,setPath]=useState('')
  async function deliver(saveLocal){
    if(saving)return
    setSaving(true);setError('');setPath('')
    try{
      const destination='/save-media?id='+encodeURIComponent(version.id)+'&edge='+edge
      if(saveLocal && edge===0){
        setPath((await request(destination,{})).path)
        return
      }
      const response=await fetch(url(version))
      if(!response.ok)throw Error('读取素材失败')
      let blob=await response.blob()
      if(edge>0){
        const source=await createImageBitmap(blob)
        const scale=edge/Math.max(source.width,source.height)
        const canvas=document.createElement('canvas')
        canvas.width=Math.max(1,Math.round(source.width*scale));canvas.height=Math.max(1,Math.round(source.height*scale))
        const ctx=canvas.getContext('2d')
        ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high'
        ctx.drawImage(source,0,0,canvas.width,canvas.height);source.close()
        blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
        if(!blob)throw Error('无法导出，请选原图')
      }
      if(saveLocal){
        setPath((await request(destination,undefined,{method:'POST',headers:{'content-type':'image/png'},body:blob})).path)
        return
      }
      const link=document.createElement('a')
      link.href=URL.createObjectURL(blob)
      link.download='canvas-'+version.id.slice(0,8)+(edge?'-'+edge:'')+'.'+(edge?'png':version.mediaType.split('/')[1].replace('mpeg','mp3'))
      document.body.append(link);link.click();link.remove()
      if(desktop)close()
      setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    }catch(e){setError(e.message)}finally{setSaving(false)}
  }
  return <dialog className="viewer" ref={ref} onCancel={close} aria-label="预览与导出">
    <header><strong>{label}</strong><span>{dimensions}</span><Tool name="close" label="关闭预览" onClick={close}/></header>
    <div>{version.kind==='image'?<img src={url(version)} alt={label} onLoad={e=>setDimensions(e.target.naturalWidth+' × '+e.target.naturalHeight)}/>:
      version.kind==='video'?<video src={url(version)} controls/>:<audio src={url(version)} controls/>}</div>
    <footer>{version.kind==='image'&&<><button className="edit-photo" disabled={saving} onClick={()=>editPhoto(version)}>编辑图片</button><select aria-label="导出尺寸" value={edge} disabled={saving} onChange={e=>{setEdge(Number(e.target.value));setPath('')}}>
      <option value="0">原始图片</option><option value="2000">长边 2000 px</option><option value="2560">长边 2560 px</option><option value="4096">长边 4096 px</option></select>
      {edge>0&&<small>等比重采样 PNG，不增加原生细节</small>}</>}
      {error&&<small className="warn">{error}</small>}
      <Tool name="download" label={desktop?"另存为":"下载素材"} disabled={saving} onClick={()=>deliver(false)}>{desktop?"另存为":"浏览器下载"}</Tool>
      <Tool name="download" label="保存到本机" className="create-now" disabled={saving} onClick={()=>deliver(true)}>{saving?'正在校验…':'保存到本机'}</Tool>
      {path&&<small role="status" className="delivery-path">已校验保存 <input aria-label="保存路径" readOnly value={path} onFocus={e=>e.target.select()}/></small>}
    </footer>
  </dialog>
}
