import {VisualPreferences} from './visual-preferences.jsx'
import {PriceSync,PriceField,VideoSizes} from './model-tools.jsx'
import {ProtocolPanel, AudioOptions} from './protocol-panel.jsx'
import {contract,modes,audioIssue} from './media-library.mjs'
import {submissionQuote,yuan} from './budget.mjs'
import {uniqueId} from './compat.mjs'
import { useEffect, useRef, useState } from 'react'
import { hostAgents } from './host-agents.mjs'
import { ability } from './capabilities.mjs'
import { Icon } from './studio.jsx'
import { endpoints, native, verifiedEndpoint, imageField, kinds, labels, sameConnection } from './capabilities.mjs'
import { validModelId } from './model.mjs'

const empty=()=>({image:[],video:[],speech:[]})
const blank={protocol:'compatible-v1',baseUrl:'',credentialEnv:'DSB_CANVAS_KEY',imageFormat:'standard',
  imagePath:endpoints.image,maxRunCny:null,concurrency:1,models:empty()}
const icons={image:'image',video:'video',speech:'sound'}
const views=[['models','assets','模型管理'],['connect','settings','服务连接'],['speech','sound','语音合成'],['preferences','star','生成偏好']]
const amount=e=>e.target.value===''?null:Number(e.target.value)

export function ChannelPanel({onVisualChange=()=>{},hostCatalog,assets=[],tools,field:writeDraft,request,close,refresh,onAudio,initialTab,localStatus,checkLocal}){
  const dialog=useRef(null)
  const [filterModels,filterBy]=useState('')
  const [custom,setCustom]=useState([])
  const [extras,setExtras]=useState({})
  const [transcript,setTranscript]=useState('')
  const [assetId,setAssetId]=useState('')
  const [snapshot,setSnapshot]=useState(null)
  const [name,rename]=useState('')
  const [decision,decide]=useState('')
  const [config,edit]=useState(blank)
  const [screen,go]=useState(initialTab==='speech'||initialTab==='connect'?initialTab:'models')
  const [kind,select]=useState(initialTab==='video'?'video':'image')
  const {voice,speed,line,model}=tools
  const setVoice=v=>writeDraft('voice',v), setSpeed=v=>writeDraft('speed',v), write=v=>writeDraft('line',v), pick=v=>writeDraft('model',v)
  const [suggestions,suggest]=useState([])
  const [notice,say]=useState('')
  const [busy,setBusy]=useState(false)
  const [verify,setVerify]=useState(null)
  const [catalog,index]=useState(null)
  const [unverified,setUnverified]=useState(0)
  const [search,query]=useState('')
  const [adding,setAdding]=useState(false)
  const [removing,setRemoving]=useState(null)
  const catalogPanel=useRef(null)
  const [confirmClose,ask]=useState(false)
  const [checking,setChecking]=useState(false)
  const [defaultKey,setDefaultKey]=useState(blank.credentialEnv)
  const changed=name!==(snapshot?.name||'')||JSON.stringify(snapshot?.config||{...blank,credentialEnv:defaultKey})!==JSON.stringify(config)
  const connected=sameConnection(snapshot?.config,config)
  const canRead=connected&&snapshot?.ready
  const rows=config.models[kind]
  const matchesFilter=row=>row.id.toLowerCase().includes(filterModels.trim().toLowerCase())
  const subscriptions=localStatus.sources||[]
  const speech=config.models.speech.filter(m=>m.endpoint===endpoints.speech)
  const active=model?speech.find(m=>m.id===model):speech[0]
  const sound=contract(active?.recipe)
  const mode=sound?.mode||'speech'
  const isText=mode==='transcript'
  const speechVoice=voice||(/^speech-/.test(active?.id)?'female-shaonv':'alloy')
  const candidates=suggestions.filter(m=>m.outputs.includes(kind==='speech'?'audio':kind)&&!usedIds(m.id)&&m.id.toLowerCase().includes(search.trim().toLowerCase()))
  function usedIds(id){return kinds.some(k=>config.models[k].some(m=>m.id===id))}
  const cost=submissionQuote('speech',{text:line},active)
  const audioError=isText?!assetId&&'请选择已导入的音频':audioIssue(active,{text:line,speaker:speechVoice,speed,...extras})
  const pending=kinds.flatMap(k=>config.models[k]).filter(r=>!r.endpoint).length
  const priced=kinds.every(k=>config.models[k].every(row=>row.cnyPerUnit!=null&&row.cnyPerUnit>=0))
  const items=(catalog||[]).filter(m=>m.kinds.includes(kind)&&m.id.toLowerCase().includes(search.trim().toLowerCase()))
  const used=new Set(kinds.flatMap(k=>config.models[k].map(row=>row.id)))
  const options=items.filter(m=>!used.has(m.id))
  useEffect(()=>{
    dialog.current.showModal()
    request('/settings').then(r=>{
      receive(r)
      if(!r.config&&initialTab==='channels')go('connect')
    },()=>say('渠道读取失败，请检查插件版本'))
  },[request,initialTab])
  function receive(r){
    filterBy('');setCustom([]);setExtras({});setAssetId('');setTranscript('')
    setAdding(false);setRemoving(null)
    const key=r.id==='new'?'DSB_CANVAS_'+uniqueId().slice(0,8).toUpperCase():blank.credentialEnv
    setDefaultKey(key)
    setSnapshot(r);rename(r.name||'');edit(r.config||{...blank,credentialEnv:key})
    index(null);suggest([]);setUnverified(0);query('');setVerify(null);ask(false);decide('')
  }
  async function inspect(id){
    if(busy||changed)return
    setBusy(true);say('')
    try{
      const r=await request('/settings?profile='+encodeURIComponent(id))
      receive(r)
      if(!r.config)go('connect')
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  async function manage(action){
    if(busy||!snapshot||changed)return
    setBusy(true);say('')
    try{
      const r=await request('/save-settings',{id:snapshot.id,revision:snapshot.revision,action})
      receive(r)
      if(action==='activate'){
        pick('')
        await refresh(true)
        say('已启用 '+r.name+'。提交前请核对模型与费用。')
      }else say('已移除附加渠道。')
    }catch(e){say(e.message)}finally{setBusy(false);decide('')}
  }
  function dismiss(){
    if(busy)return
    if(changed&&!confirmClose){ask(true);return}
    dialog.current?.close()
    close()
  }
  function navigate(target){decide('');setRemoving(null);go(target);say('');ask(false);setVerify(null)}
  function field(key,value){edit({...config,[key]:value});say('');ask(false)}
  function models(key,next){field('models',{...config.models,[key]:next})}
  function defaultModel(i){models(kind,[rows[i],...rows.filter((_,n)=>n!==i)])}
  function add(id){
    if(used.has(id)||!catalog?.some(m=>m.id===id&&m.kinds.includes(kind)))return
    models(kind,[...rows,{id,endpoint:verifiedEndpoint(catalog.find(m=>m.id===id),kind),recipe:catalog.find(m=>m.id===id).recipe,field:catalog.find(m=>m.id===id).field,limits:catalog.find(m=>m.id===id).limits,edit:catalog.find(m=>m.id===id).edit,cnyPerUnit:null}])
    filterBy('');query('');say('可同步价格或先保存模型。')
  }
  const requested=useRef(false)
  useEffect(()=>{
    const id=initialTab?.verifyImage
    if(!id||requested.current||!snapshot||!canRead||busy)return
    requested.current=true
    if(rows.some(row=>row.id===id))lookup(id,undefined,true)
  },[initialTab,snapshot,canRead,busy])
  async function lookup(id,filter,detail=false,section){
    if(busy||!canRead)return
    if(!id)setAdding(true)
    setBusy(true);say('')
    try{
      const {records,hidden,unverified,skipped,candidates}=await request('/model-catalog',{revision:snapshot.revision,profile:snapshot.id,id,filter,detail,section})
      suggest(candidates||[])
      if(!id)setUnverified(unverified)
      ask(false)
      const byId=new Map(records.map(m=>[m.id,m]))
      index(id?[...(catalog||[]).filter(m=>m.id!==id),...records]:records)
      const updated=empty()
      for(const k of kinds){
        updated[k]=config.models[k].map(row=>{
          const record=byId.get(row.id)
          if(!record||custom.includes(row.id)||!detail&&row.recipe)return row
          if(record.kinds.includes(k))return {...row,endpoint:verifiedEndpoint(record,k),recipe:record.recipe??(detail?undefined:row.recipe),field:record.field,edit:record.edit??(detail?undefined:row.edit),...(record.limits?{limits:{...row.limits,...record.limits}}:{})}
          if(row.endpoint)return {...row,endpoint:undefined}
          return row
        })
      }
      edit({...config,models:updated})
      if(id){
        const matches=records[0]?.kinds||[]
        if(detail&&kind==='image'&&matches.includes(kind)){
          const row=records[0]
          const max=row.recipe?.refs??row.edit?.maxRefs??row.field?.maxRefs??(row.native?5:0)
          say(max?'已核验，最多参考 '+max+' 张。请保存模型。':'未找到兼容的参考图接口，请核对模型 ID 和渠道授权。')
          return
        }
        if(detail&&matches.includes(kind)&&!records[0]?.native&&!records[0]?.limits&&!records[0]?.edit){
          say('已核对接口。服务未提供可解析的参数范围，保留现有选项。')
          return
        }
        say(!matches.length?'未确认可用的媒体生成接口，已阻止添加。':matches.includes(kind)?
          '已核验'+labels[kind]+'接口，可同步价格或先保存。':'此模型仅支持'+matches.map(k=>labels[k]).join('、')+'，请切换分类。')
      }else{
        const count=records.filter(m=>m.kinds.length).length
        say('已识别 '+count+' 个媒体模型，隐藏 '+hidden+' 项。'+(skipped?skipped+' 项查询失败。':unverified?'可输入关键词批量核验。':''))
      }
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  async function save(){
    if(busy||!snapshot)return
    if(snapshot.config&&!connected&&used.size){
      say('切换服务前请先在模型管理中移除原渠道的绑定。不会把旧模型或凭据转发到新地址。');return
    }
    setBusy(true)
    try{
      const r=await request('/save-settings',{id:snapshot.id,name:name.trim(),revision:snapshot.revision,config,manual:custom})
      receive(r)
      if(r.id===r.active){pick('');await refresh()}
      if(r.ready)go('models')
      say(r.ready?'已保存。生成前请核对用量。':'已保存。请按「服务连接」里的说明设置 API 密钥。')
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  async function create(){
    if(!verify||busy||changed||!active)return
    setBusy(true)
    try{
      const result=await request('/speech',{...extras,assetId:isText?assetId:undefined,text:isText?'':line,voice:speechVoice,speed,model:active.id,operationId:verify,confirmed:true,revision:snapshot.revision})
      if(isText){setTranscript(result.transcript);say('转写完成，可复制文本或保存为文案。')}
      else onAudio(result)
    }catch(e){say(e.message+' 本次操作已停止。')}finally{setBusy(false);setVerify(null)}
  }
  const [agents,setAgents]=useState(null)
  const [scan,scanAgain]=useState(0)
  useEffect(()=>{
    if(!hostCatalog)return
    const controller=new AbortController()
    const timer=setTimeout(()=>controller.abort(),10000)
    let active=true
    setAgents(null)
    hostAgents(globalThis.fetch,controller.signal)
      .then(list=>{if(active)setAgents(list)},()=>{if(active)setAgents({failed:true})})
    return ()=>{active=false;clearTimeout(timer);controller.abort()}
  },[hostCatalog,scan])
  const localBox=<section className="local-box">
    <div className="config-row"><b>本地订阅</b>
      <button className="text-action" disabled={busy||checking} onClick={async()=>{
        scanAgain(i=>i+1);setChecking(true);try{await checkLocal()}finally{setChecking(false)}
      }}>{checking?'检测中…':'重新检测'}</button></div>
    {subscriptions.map(p=><div className="account-line" key={p.id}>
      <i data-on={p.available}/><div><b>{p.name}</b>
      <small>{p.experimental?p.reason:p.available?ability('image',p).billing+' · '+ability('image',p).input:p.reason||'未连接'}</small></div></div>)}
    {!subscriptions.length&&<small>{localStatus.checking?'正在检测…':'暂未发现本地订阅'}</small>}
    {hostCatalog&&<details className="host-cli"><summary>DS Bot 本地 CLI · {agents?.failed?'暂不可读':agents?agents.items.length+' 项':'读取中…'}</summary>
      {agents?.failed?<p>宿主未返回列表，仍可独立检测本机订阅。</p>:agents&&<>
        {agents.items.map((row,i)=><p key={i}><b>{row.name}</b> · {row.state} · {row.codex?'画布独立核验默认订阅':'生图待核验'}</p>)}
        {!!agents.customCount&&<p>另有 {agents.customCount} 个自定义 CLI，仅统计数量。</p>}
        <p>只读查看，不切换账号。登录状态不代表图片权限。只有经过适配的来源会出现在生成菜单。</p>
      </>}
    </details>}
    <details><summary>如何添加订阅？</summary>
      <p>使用本机 CLI 登录订阅。独立登录目录和图片桥接服务可由宿主配置。兼容 dsb-image-v1 的订阅程序通过 DSB_IMAGE_CLI_别名 接入。Antigravity 实验接口需设置 DSB_AGY_CLI 和 DSB_AGY_ARTIFACTS，分别指向程序与会话产物根目录。重启后检测。登录状态不保证生图权限。</p></details>
  </section>
  const controlsDisabled=busy||!snapshot||snapshot.invalid
  const connectionStatus=!snapshot?'读取中':snapshot.invalid?'配置异常':!connected?'待连接':snapshot.ready?'密钥已加载':'缺少密钥'
  const saveDisabled=controlsDisabled||!name.trim()||!changed||config.maxRunCny==null||config.maxRunCny<0||!config.baseUrl||!config.credentialEnv
  return <dialog ref={dialog} aria-label="生成设置" className="settings-panel" onCancel={e=>{e.preventDefault();dismiss()}}>
    <header className="config-head">
      <span><Icon name="settings" size={20}/></span><strong>模型中心</strong>
      <button disabled={busy} onClick={dismiss} aria-label="关闭设置"><Icon name="close"/></button>
    </header>
    <div className="config-layout">
      <nav aria-label="生成设置分区">{views.map(([id,icon,title])=>
        <button key={id} disabled={busy} aria-pressed={screen===id} onClick={()=>navigate(id)}><Icon name={icon}/>{title}</button>)}
        {localBox}
      </nav>
      <div className="config-body" key={screen}>
      {screen!=='preferences'&&snapshot&&!snapshot.invalid&&<>
        <div className="profile-strip">
          <select aria-label="管理渠道" disabled={busy||changed||!!verify} value={snapshot.id} onChange={e=>inspect(e.target.value)}>
            {snapshot.profiles.map(p=><option key={p.id} value={p.id}>{p.name}{snapshot.active===p.id?' · 当前使用':''}</option>)}
            {snapshot.id==='new'&&<option value="new">新渠道</option>}
          </select>
          <span className="channel-state" data-ready={!!canRead}>{connectionStatus}</span>
          {snapshot.id!=='new'&&<button disabled={busy||changed||!!verify} onClick={()=>inspect('new')}>＋ 添加渠道</button>}
          {snapshot.id!==snapshot.active&&snapshot.id!=='new'&&<>
            <button disabled={busy||changed||!snapshot.ready} onClick={()=>decide('activate')}>切换到此渠道</button>
            {snapshot.id!=='primary'&&<button disabled={busy||changed} onClick={()=>decide('remove')}>移除渠道</button>}
          </>}
        </div>
        {decision&&!changed?<div className="info-box">
          {decision==='activate'?'将所有项目的自定义图片、视频和语音请求切换到「'+snapshot.name+'」。本地订阅不变，旧任务需切回原渠道取件。':'移除「'+snapshot.name+'」后，历史任务可能无法取件。环境变量与素材会保留。'}
          <button disabled={busy} onClick={()=>decide('')}>取消</button>
          <button disabled={busy} onClick={()=>manage(decision)}>{decision==='activate'?'确认切换':'确认移除'}</button>
        </div>:snapshot.id!==snapshot.active&&<p>正在编辑其他渠道。当前仍使用「{snapshot.profiles.find(p=>p.id===snapshot.active)?.name}」。</p>}
      </>}
      {screen==='preferences'?<VisualPreferences onChange={onVisualChange}/>:!snapshot?<p aria-live="polite">{notice||'正在读取渠道…'}</p>:screen==='models'?<>
        <div className="config-row model-title"><h3>生成模型</h3>
          {canRead&&<button className="sync-models" disabled={busy} onClick={()=>lookup()}>读取模型目录</button>}
        </div>
        <div className="kind-switch">{kinds.map(k=>
          <button key={k} aria-pressed={kind===k} disabled={busy} onClick={()=>{select(k);filterBy('');query('');say('');setRemoving(null)}}>
            <Icon name={icons[k]} size={16}/>{labels[k]}<span>{config.models[k].filter(m=>m.endpoint).length}</span></button>)}</div>
        {snapshot&&!canRead&&<div className="info-box">{snapshot.invalid?'原配置异常，已禁止覆盖。':!connected?'先连接渠道，再添加需要的模型。':'未加载密钥。已保存的模型仍在。'}
          <button className="text-action" onClick={()=>navigate('connect')}>检查连接</button></div>}
        <fieldset disabled={controlsDisabled}>
          {canRead&&<section className="model-add" ref={catalogPanel}>
            <button className="add-toggle" aria-expanded={adding} onClick={()=>{
              setAdding(!adding)
              if(!adding)requestAnimationFrame(()=>catalogPanel.current?.querySelector('input')?.focus())
            }}>
              <span>{adding?'收起目录':'＋ 添加'+labels[kind]+'模型'}</span>
              <small>{catalog?options.length+' 个可添加':'搜索或输入模型名称'}</small>
            </button>
            {adding&&<>
              <div className="search-id"><input aria-label="查找模型" placeholder="搜索目录或粘贴完整模型 ID" maxLength={200} value={search}
                onChange={e=>query(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&validModelId(search.trim())&&!e.nativeEvent.isComposing)lookup(search.trim())}}/>
                <button disabled={!canRead||!validModelId(search.trim())} onClick={()=>lookup(search.trim())}>核验 ID</button></div>
              {unverified>0&&search.trim().length>=2&&<button className="text-action batch-lookup"
                onClick={()=>lookup(undefined,search.trim())}>按关键词核验未分类模型（每次至多 6 个）</button>}
              {canRead&&catalog&&candidates.length>0&&<section className="candidates"><b>待核验 · {candidates.length}</b>　点击查询接口，不会生成
                <div>{candidates.slice(0,8).map(row=><button key={row.id} title={row.id} onClick={()=>lookup(row.id)}>{row.id}</button>)}</div></section>}
              {canRead&&catalog&&<div className="choices">{options.slice(0,100).map(m=>
                <button key={m.id} aria-label={'添加 '+m.id} onClick={()=>add(m.id)}><span>{m.id}</span><Icon name="plus" size={15}/></button>)}
                {!options.length&&<small>没有符合当前分类的可添加模型</small>}
                {options.length>100&&<small>仅显示前 100 项，请缩小搜索范围。</small>}</div>}
              <div className="catalog-actions">
                <small>查询目录不会生成内容</small>
                {kind!=='speech'&&canRead&&<button className="text-action" disabled={busy} onClick={()=>lookup(undefined,undefined,false,kind)}>读取{labels[kind]}专用目录</button>}
              </div>
            </>}
          </section>}
          {connected&&rows.length>0&&kind!=='speech'&&<PriceSync key={snapshot.id+kind+snapshot.revision} rows={rows} kind={kind} snapshot={snapshot} request={request}
            busy={busy} setBusy={setBusy} say={say} apply={next=>models(kind,next)}/>}
          <div className="config-row list-head"><b>已添加 · {labels[kind]}</b><small>估算单价（可稍后同步）</small></div>
          {rows.length===0&&<div className="empty-rows">尚未添加{labels[kind]}模型{kind==='image'&&subscriptions.some(p=>p.available)?'，可直接使用本地订阅':''}</div>}
          {rows.length>0&&<input type="search" className="model-filter" aria-label="筛选已添加模型" placeholder="搜索已添加的模型" value={filterModels} onChange={e=>filterBy(e.target.value)}/>}
          {!!rows.length&&!rows.some(matchesFilter)&&<p>没有匹配的模型</p>}
          {rows.map((row,i)=>matchesFilter(row)&&<div key={row.id} className="model-block"><div className="model-entry">
            <div><b title={row.id}>{row.id}</b>{row.endpoint&&row.endpoint===native[kind]&&<small className="native-tag">{kind==='video'?'首帧 · 首尾帧 · 多图':'10 种画幅 · 最多参考 5 张'}</small>}
              {kind==='image'&&row.endpoint===imageField&&<small className="native-tag">输出 1 张 · 最多参考 {row.field?.maxRefs??14} 张</small>}
              {row.recipe&&<small className="native-tag">{contract(row.recipe).title}{row.recipe.refs?' · 最多参考 '+row.recipe.refs+' 张':''}</small>}
              {!row.recipe&&row.endpoint===endpoints[kind]&&<small className="native-tag">{ability(kind,row,config.imageFormat==='task-content').input} · {ability(kind,row).billing}{row.edit?' · 编辑每次 1 张':''}</small>}
              {row.endpoint&&row.limits&&<small className="native-tag">已按接口说明限制可选参数</small>}
              <div className="row-actions">
              {!row.endpoint?<button className="check-id" disabled={!canRead} onClick={()=>lookup(row.id)}>待核验 · 检查接口</button>:
                i===rows.findIndex(m=>m.endpoint)?<small className="is-default">默认</small>:
                <button className="text-action" onClick={()=>defaultModel(i)}>设为默认</button>}
              {kind!=='speech'&&canRead&&(row.endpoint===endpoints[kind]||row.endpoint===imageField)&&<button className="text-action" onClick={()=>lookup(row.id,undefined,true)}>核验参数与参考图</button>}
              </div></div>
            <PriceField kind={kind} row={row} update={patch=>models(kind,rows.map(r=>r===row?{...r,...patch}:r))}/>
            <button aria-label={'移除 '+row.id} title="移除模型" onClick={()=>setRemoving(row.id)}><Icon name="close" size={15}/></button>
          </div>
          {kind==='video'&&row.endpoint&&<VideoSizes row={row} update={patch=>models(kind,rows.map(r=>r===row?{...r,...patch}:r))}/>}
          {row.rateTiers&&<small>分档估算 · {Object.entries(row.rateTiers).map(([size,rate])=>size+' ¥'+rate).join(' / ')} 每秒，其他按最高价</small>}
          {row.priceUnit==='ceiling'&&<small>按一次提交预留，仅用于预算估算，实际扣费以账单为准。</small>}
          {removing===row.id&&<div className="info-box remove-model">
            <span>从当前渠道移除这个模型？</span>
            <button onClick={()=>setRemoving(null)}>取消</button>
            <button onClick={()=>{models(kind,rows.filter(r=>r.id!==row.id));setRemoving(null)}}>确认移除</button>
          </div>}
          </div>)}
          <ProtocolPanel request={request} key={kind+snapshot?.id} kind={kind} rows={rows} initial={search.trim()} enabled={canRead} apply={(id,recipe)=>{
            if(used.has(id)&&!rows.some(r=>r.id===id)){say('该 ID 已用于其他分类');return false}
            const next={id,endpoint:endpoints[kind],recipe,cnyPerUnit:null}
            models(kind,rows.some(r=>r.id===id)?rows.map(r=>r.id===id?next:r):[...rows,next])
            filterBy('');setCustom(old=>[...new Set([...old,id])]);say('已应用，可同步价格或先保存模型。')
            return true
          }}/>
        </fieldset>

      </>:screen==='connect'?<>
        <h3>自定义渠道</h3>
        <p>保存连接后，在「模型管理」添加模型并同步价格。</p>
        <fieldset disabled={controlsDisabled} className="connection-form">
          <label>渠道名称<input maxLength={32} placeholder="给这个渠道起个名字" value={name} onChange={e=>{rename(e.target.value);say('');ask(false)}}/></label>
          <label>服务地址<input aria-label="接口基址" type="url" onBlur={()=>{
            if(!config.customBase&&/^https:\/\/[^/?#]+\/?$/.test(config.baseUrl))field('baseUrl',config.baseUrl.replace(/\/$/,'')+'/v1')
          }} placeholder="https://gateway.example.test/v1" value={config.baseUrl} onChange={e=>field('baseUrl',e.target.value.trim())}/></label>
          <label className="model-check"><input type="checkbox" checked={!!config.customBase} onChange={e=>field('customBase',e.target.checked)}/>使用自定义 API 根路径</label>
          <small>{config.customBase?'按填写的地址拼接模型与生成路径，支持自建 HTTPS 服务。':'只填域名时自动补全 /v1，也可直接填写带版本的地址。'}</small>
          <section className={canRead?'key-steps':'key-steps key-help'}>
            <strong>API 密钥 · {canRead?'已加载':'待设置'}</strong>
            <details key={snapshot?.id} open={!canRead}>
              <summary>{canRead?'查看密钥设置':'如何设置？'}</summary>
              <p>密钥由运行插件的设备提供。Windows 可搜索「编辑账户的环境变量」，在用户变量中点「新建」。</p>
              <code>{config.credentialEnv}</code>
              <button onClick={async()=>{try{await navigator.clipboard.writeText(config.credentialEnv);say('已复制名称')}catch{say('请选中上方名称复制')}}}>复制名称</button>
              <p>使用上方名称，值填渠道 API Key。macOS、Linux 或容器请在启动宿主的环境中设置同名变量。保存后重启宿主。</p>
              <details><summary>使用已有变量名</summary>
                <label>系统中的名称<input aria-label="系统中的名称" value={config.credentialEnv} autoComplete="off" spellCheck={false}
                  onChange={e=>{const value=e.target.value.trim();if(/^[A-Z0-9_]{0,66}$/.test(value))field('credentialEnv',value)}}/></label>
                <small>名称以 DSB_CANVAS_ 开头，此处只填名称。</small>
              </details>
            </details>
          </section>
          {canRead&&<button onClick={()=>{navigate('models');lookup()}}>测试连接 · 读取模型目录</button>}
          <div><label>单次预算（元）<input type="number" min="0" step="0.01" placeholder="必填" value={config.maxRunCny??''} onChange={e=>field('maxRunCny',amount(e))}/></label>
          <label>最大并发数<input type="number" min="1" max="16" value={config.concurrency??''} onChange={e=>field('concurrency',amount(e))}/></label></div>
          <section className="estimate-policy">
            <label className="model-check"><input type="checkbox" checked={!!config.allowUnknown}
              onChange={e=>field('allowUnknown',e.target.checked)}/>允许图片、视频按未知费用提交</label>
            <small>{config.allowUnknown?'每次提交均需勾选确认。已知费用仍受预算限制，未知部分可能超出预算。预算为零时禁用。':'默认要求可估价。没有固定报价时，可先保存模型或按次预留。'}</small>
          </section>
          <details className="connection-advanced"><summary>高级设置 · 图片协议与路径</summary>
          <label>图片协议<select value={config.imageFormat} onChange={e=>field('imageFormat',e.target.value)}><option value="standard">标准文生图</option><option value="task-content">任务取件 · 单参考图</option></select></label>
          {config.imagePath!==endpoints.image&&<button onClick={()=>field('imagePath',endpoints.image)}>切换到标准图片生成路径</button>}
          </details>
        </fieldset>
        <p>预算按保存的价格估算，实际费用以渠道账单为准。</p>
      </>:snapshot&&snapshot.id!==snapshot.active?<p>请先切换到此渠道，或选择当前使用的渠道合成语音。</p>:!snapshot?.ready||!active||changed?<><h3>语音合成</h3>
        <p>请先添加通过核验的配音模型、保存单价并确认渠道凭据可用。</p>
        <button onClick={()=>{select('speech');navigate('models')}}>管理语音模型</button></>:
        <><h3>{mode==='speech'?'语音合成':modes[mode]}</h3>
        <fieldset disabled={busy||!!verify} className="connection-form">
          <label>语音模型<select value={active.id} onChange={e=>{pick(e.target.value);setVoice('');setExtras({});setTranscript('');setAssetId('')}}>{speech.map(m=><option key={m.id}>{m.id}</option>)}</select></label>
          {mode==='speech'&&<><label>音色 ID<input value={speechVoice} onChange={e=>setVoice(e.target.value)} placeholder="输入服务商音色 ID"/></label>
          <label>语速<select value={speed} onChange={e=>setSpeed(Number(e.target.value))}>{[0.8,0.9,1,1.1,1.2].map(n=><option key={n} value={n}>{n}×</option>)}</select></label></>}
          <AudioOptions choice={active} values={extras} onChange={(key,v)=>setExtras(old=>({...old,[key]:v}))}/>
          {isText?<label>待转写音频<select aria-label="待转写音频" value={assetId} onChange={e=>{setAssetId(e.target.value);setTranscript('')}}>
            <option value="">选择已导入的 MP3 或 WAV</option>{assets.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}</select></label>:
          <label>{mode==='speech'?'配音文案':modes[mode]+'描述'}<textarea rows="8" maxLength={3000} value={line} onChange={e=>write(e.target.value)}/></label>}
        </fieldset>
        <p>{!isText&&<>{[...line].length} 字符 · {mode==='speech'?'约 '+Math.ceil([...line.trim()].length/(4*speed))+' 秒（中文估算） · ':''}{(extras.format||'mp3').toUpperCase()} · </>}{active.recipe?.charge==='ceiling'?'预算上界':'预估'} {cost===null?'未知':yuan(cost)}</p>
        {audioError&&(line||isText)&&<p className="warn">{audioError}</p>}
        {isText&&transcript&&<><textarea aria-label="转写内容" className="transcript-result" readOnly value={transcript}/>
          {!line&&transcript.length<=3000&&<button onClick={()=>{write(transcript);say('已填入文案，请切换到配音模型')}}>填入配音文案</button>}</>}
        {verify?<><p>将向 {snapshot.name}（{config.baseUrl}） 发送{isText?'所选音频':'以上文本'}并计费，请确认允许外发。</p>
          <button disabled={busy} onClick={()=>setVerify(null)}>取消</button> <button className="primary" disabled={busy} onClick={create}>确认付费提交</button></>:
          <button className="primary" disabled={busy||!!audioError||cost===null} onClick={()=>{say('');setVerify(uniqueId())}}>{mode==='speech'?'合成语音':isText?'转写音频':'生成'+modes[mode]}</button>}</>}
      </div>
    </div>
    <footer className="config-foot">
      {confirmClose?<><span>放弃未保存的设置？</span><button onClick={()=>ask(false)}>继续编辑</button><button onClick={close}>放弃更改</button></>:
        <><div role="status">{screen==='preferences'?'偏好仅保存在此设备':notice||(busy?'处理中…':!priced?'未定价模型可保存，付费前请同步价格或设置预留':pending?pending+' 个模型待核验，暂不可用':changed?'更改尚未保存':snapshot?.ready?'已检测到渠道凭据':'未连接自定义渠道')}</div>
        {screen!=='preferences'&&screen!=='speech'&&<button className="primary" disabled={saveDisabled} onClick={save}>{screen==='connect'?'保存连接':'保存模型'}</button>}</>}
    </footer>
  </dialog>
}
