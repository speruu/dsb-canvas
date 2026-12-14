import { useEffect, useRef, useState } from 'react'

const blank = { protocol:'compatible-v1', baseUrl:'', credentialEnv:'DSB_CANVAS_KEY', imageFormat:'standard',
  imagePath:'images/generations', maxRunCny:null, concurrency:1, models:{image:[],video:[],speech:[]} }
const types={image:'图片 · 元/张',video:'视频 · 元/秒',speech:'语音 · 元/千字符'}

export function ChannelPanel({request,close,refresh,onAudio,initialTab,localStatus,checkLocal}) {
  const dialog=useRef(null)
  const [snapshot,setSnapshot]=useState(null)
  const [config,edit]=useState(blank)
  const [speech,toggle]=useState(initialTab==='speech')
  const [voice,setVoice]=useState('alloy')
  const [line,write]=useState('')
  const [notice,say]=useState('')
  const [busy,setBusy]=useState(false)
  const [verify,setVerify]=useState(null)
  const [model,pick]=useState('')
  const active=config.models.speech.find(m=>m.id===model)??config.models.speech[0]
  const changed=JSON.stringify(snapshot?.config||blank)!==JSON.stringify(config)
  const cost=active?.cnyPerUnit!=null?Math.ceil([...line].length*active.cnyPerUnit/10)/100:null
  useEffect(()=>{
    dialog.current.showModal()
    request('/settings').then(r=>{setSnapshot(r);edit(r.config||blank)},()=>say('渠道读取失败，请检查插件版本'))
  },[request])
  const field=(key,value)=>{edit({...config,[key]:value});say('')}
  const models=(kind,rows)=>field('models',{...config.models,[kind]:rows})
  async function save(){
    if(busy)return
    setBusy(true)
    try{
      const r=await request('/save-settings',{revision:snapshot.revision,config})
      setSnapshot(r);edit(r.config);await refresh()
      say(r.ready?'已保存。请在实际提交时核对报价。':'已保存，尚未检测到凭据。请配置专用环境变量并重启宿主。')
    }catch(e){say(e.message)}finally{setBusy(false)}
  }
  async function create(){
    if(!verify||busy)return
    setBusy(true)
    try{
      const result=await request('/speech',{text:line,voice,model:active.id,operationId:verify,confirmed:true,revision:snapshot.revision})
      onAudio(result)
    }catch(e){say(e.message+' 本次操作已停止。')}finally{setBusy(false);setVerify(null)}
  }
  return <dialog ref={dialog} aria-label="生成设置" className="settings-panel"
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <header><strong>生成设置</strong><button disabled={busy} onClick={close} aria-label="关闭设置">×</button></header>
    <div className="settings-tabs"><button aria-pressed={!speech} onClick={()=>{toggle(false);setVerify(null)}} disabled={busy}>订阅与渠道</button>
    <button aria-pressed={speech} disabled={busy} onClick={()=>toggle(true)}>语音合成</button></div>
    {!speech?<><section className="subscription-box"><div><strong>本地订阅</strong>
      {localStatus.sources?.map(p=><p key={p.id}>{p.name} · {p.available?'已登录':p.reason||'未连接'}</p>)}
      {!localStatus.sources?.length&&<p>{localStatus.reason||(localStatus.checking?'正在检测本机登录状态':'未发现可用适配器')}</p>}</div>
      <button disabled={busy} onClick={checkLocal}>重新检测</button></section>
      <details><summary>如何连接图片服务？</summary><p>已支持的本地订阅会在上方列出。使用 Codex 时，安装官方 CLI，运行 codex login 并选择订阅账户。其他服务需要对应适配器。支持兼容接口的服务也可在下方配置，费用单独结算。没有服务仍可导入素材、编辑和导出。</p></details>
      <h3>自定义渠道 <small>可选</small></h3>
      <p>使用兼容接口。只填写专用环境变量名，凭据由宿主提供。保存时不会请求模型。填好实际单价后再使用，估算不等于账单。</p>
      <fieldset disabled={busy||!snapshot||snapshot.invalid}>
      <label>接口基址<input type="url" placeholder="https://gateway.example.com/v1" value={config.baseUrl} onChange={e=>field('baseUrl',e.target.value.trim())}/></label>
      <label>凭据变量名<input autoComplete="off" value={config.credentialEnv} onChange={e=>field('credentialEnv',e.target.value.trim())}/></label>
      <label>单次预算上限（元）<input type="number" min="0" step="0.01" placeholder="必填" value={config.maxRunCny??''} onChange={e=>field('maxRunCny',e.target.value===''?null:Number(e.target.value))}/></label>
      <label>图片协议<select value={config.imageFormat} onChange={e=>field('imageFormat',e.target.value)}><option value="standard">标准文生图</option><option value="task-content">任务取件 · 单参考图</option></select></label>
      {Object.entries(types).map(([kind,caption])=>{
        const rows=config.models[kind]
        return <div className="model-block" key={kind}><div><b>{caption}</b><button onClick={()=>models(kind,rows.concat({id:'',cnyPerUnit:null}))}>＋ 添加模型</button></div>
        {rows.map((row,i)=><div key={i}><input aria-label={kind+'模型'+i} placeholder="模型 ID" value={row.id} onChange={e=>models(kind,rows.map((m,k)=>k===i?{...m,id:e.target.value}:m))}/>
          <input type="number" min="0" aria-label={kind+'单价'+i} placeholder="单价" value={row.cnyPerUnit??''} onChange={e=>models(kind,rows.map((m,k)=>k===i?{...m,cnyPerUnit:e.target.value===''?null:Number(e.target.value)}:m))}/>
          <button aria-label="移除此模型" onClick={()=>models(kind,rows.filter((_,k)=>k!==i))}>×</button></div>)}</div>
      })}
      </fieldset>
      {snapshot?.invalid&&<p>现有配置无效，请先在本机核查原文件。此处不会覆盖。</p>}
      <footer><small>{snapshot?.ready?'已检测到凭据':'未检测到渠道凭据'}</small><button className="primary" disabled={!snapshot||busy||!changed||snapshot.invalid} onClick={save}>保存渠道</button></footer>
    </>:!snapshot?.ready||!active||changed?<section><p>先保存支持语音的渠道、音色对应的模型与单价，并确认凭据可用。</p><button onClick={()=>toggle(false)}>配置渠道</button></section>:
    <><fieldset disabled={busy||!!verify}>
      <label>语音模型<select value={active.id} onChange={e=>pick(e.target.value)}>{config.models.speech.map(m=><option key={m.id}>{m.id}</option>)}</select></label>
      <label>音色 ID<input value={voice} onChange={e=>setVoice(e.target.value)}/></label>
      <label>配音文案<textarea rows="6" maxLength={3000} value={line} onChange={e=>write(e.target.value)}/></label>
    </fieldset>
    <p>{[...line].length} 字符 · 预估 ¥{cost??'未知'} · MP3</p>
    {verify?<><p>将向 {config.baseUrl} 发送以上文本并计费，确认素材可外发后再提交。</p>
      <button disabled={busy} onClick={()=>setVerify(null)}>取消</button> <button className="primary" disabled={busy} onClick={create}>确认付费提交</button></>:
      <button className="primary" disabled={busy||!line.trim()||cost===null} onClick={()=>{say('');setVerify(crypto.randomUUID())}}>合成语音</button>}</>}
    {notice&&<p role="status">{notice}</p>}
  </dialog>
}
