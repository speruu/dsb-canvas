import {useState} from 'react'
import {templates,authTypes,cleanRecipe,contract,charges,modelOptions} from './media-library.mjs'
import {validModelId} from './model.mjs'

export function ProtocolPanel({kind,rows,initial,apply,enabled,request}){
  const [id,setId]=useState(initial||'')
  const [spec,change]=useState(null)
  const [notice,setNotice]=useState('')
  const row=rows.find(r=>r.id===id)
  const recipe=spec||row?.recipe
  const base=templates[recipe?.type]
  const field=(name,value)=>change({...recipe,[name]:value})
  const clean=cleanRecipe(kind,recipe)
  const invalidPathId=recipe?.type==='parts'&&id&&!/^[\w.-]+$/.test(id)
  const available=Object.entries(templates).filter(([,t])=>t.kind===kind)
  return <details className="protocol-tools">
    <summary>高级适配 · 别名与自定义接口</summary>
    <p>用于目录不完整或模型改名的渠道。按服务商文档选择，保存后仅作用于当前渠道的这个 ID。不会试发生成请求。</p>
    <div className="protocol-fields">
      {rows.length>0&&<label>已添加的模型<select aria-label="选择适配模型" value={row?.id||''} onChange={e=>{setId(e.target.value);change(null);setNotice('')}}>
        <option value="">新模型</option>{rows.map(r=><option key={r.id}>{r.id}</option>)}</select></label>}
      <label>模型 ID<input aria-label="适配模型 ID" value={id} maxLength={200} list="current-model-ids"
        onChange={e=>{setId(e.target.value.trim());change(null);setNotice('')}} placeholder="完整名称或渠道别名"/></label>
      <datalist id="current-model-ids">{rows.map(r=><option key={r.id} value={r.id}/>)}</datalist>
      <button type="button" disabled={!validModelId(id)} onClick={async e=>{
        const el=e.currentTarget
        try{
          const {recipe}=await request('/suggest-template',{id,kind})
          if(!el.isConnected||el.closest('details').querySelector('input').value!==id)return
          if(recipe)change(recipe)
          setNotice(recipe?'已匹配名称。请核对实际协议、路径与参数后再应用。':'没有唯一匹配的模板，请按渠道文档选择。')
        }catch{setNotice('无法匹配，请手动选择。')}
      }}>按名称推荐</button>
      <label>协议模板<select aria-label="协议模板" value={recipe?.type||''} onChange={e=>change({type:e.target.value})}>
        <option value="">选择协议</option>{available.map(([k,t])=><option key={k} value={k}>{t.title}</option>)}
      </select></label>
      {base&&<>
        <label>相对路径<input aria-label="接口相对路径" value={recipe.path??base.path} maxLength={140} onChange={e=>field('path',e.target.value)}/></label>
        {recipe.type==='framesV2'&&<label>服务路径前缀<input value={recipe.variant||''} maxLength={32} onChange={e=>field('variant',e.target.value)}/></label>}
        <label>鉴权<select value={recipe.auth||'bearer'} onChange={e=>field('auth',e.target.value)}>
          {Object.entries(authTypes).map(([key,label])=><option value={key} key={key}>{label}</option>)}</select></label>
        {!!base.maxRefs&&<label>参考图上限<input aria-label="参考图上限" type="number" min={0} max={base.maxRefs} value={recipe.refs??base.maxRefs} onChange={e=>field('refs',Number(e.target.value))}/></label>}
        {base.tiers&&<label>尺寸档位<select aria-label="尺寸档位" value={(recipe.tiers||contract(recipe).tiers).join(',')} onChange={e=>field('tiers',e.target.value.split(','))}>
          {['1K','1K,2K,4K','512px,1K,2K,4K','1K,2K,4K,8K'].map(v=><option key={v} value={v}>{v.replaceAll(',',' / ')}</option>)}</select></label>}
        {['ratio','pictureTask','unified','inline','array'].includes(recipe.type)&&<label>参考字段<select value={recipe.field||(recipe.type==='unified'?'input_references':'image')} onChange={e=>field('field',e.target.value)}>
          {['image','images','image_urls','input_references'].map(f=><option key={f}>{f}</option>)}</select></label>}
        {base.mask&&<label>蒙版<select value={recipe.disableMask?'off':'on'} onChange={e=>field('disableMask',e.target.value==='off')}><option value="on">支持</option><option value="off">不支持</option></select></label>}
        {kind==='video'&&['standard','framesV2'].includes(recipe.type)&&<label>视频声音<select value={recipe.disableAudio?'off':recipe.audio?'on':'default'}
          onChange={e=>change({...recipe,audio:e.target.value==='on',disableAudio:e.target.value==='off'})}>
          <option value="default">跟随渠道声明</option><option value="on">支持 generate_audio</option><option value="off">不支持</option></select></label>}
        {base.audio&&<label>视频声音<select value={recipe.disableAudio?'off':'on'} onChange={e=>field('disableAudio',e.target.value==='off')}><option value="on">可调</option><option value="off">不支持</option></select></label>}
        <label>计费单位<select aria-label="计费单位" value={recipe.charge||clean?.charge||'default'} onChange={e=>field('charge',e.target.value)}>
          {Object.entries(charges).filter(([k])=>k==='minute'?kind==='video':k!=='default'||!base.mode||base.mode==='speech').map(([k,t])=>
            <option value={k} key={k}>{k==='default'?{image:'按张',video:'按秒',speech:'按千字符'}[kind]:t}</option>)}</select></label>
      </>}
    </div>
    {clean&&kind==='video'&&<p>分辨率 · {modelOptions({recipe:clean,limits:row?.limits,extraResolutions:row?.extraResolutions}).resolution.join(' / ')||'规格不兼容'}
      {['seconds','dimensions'].includes(clean.type)?'（按像素尺寸发送）':'（按所选值原样发送）'}</p>}
    {notice&&<p>{notice}</p>}
    {invalidPathId&&<p className="warn">原生图文的模型 ID 不能包含路径。带前缀的别名请按渠道文档选择其他协议。</p>}
    {base&&!clean&&<p className="warn">请核对上限和生成路径。仅支持当前渠道下的相对接口路径。</p>}
    {clean&&<p>确认渠道支持以上接口后再应用。请重新填写单价，按量计费不确定时填写单次预算上界。</p>}
    <button type="button" disabled={!enabled||!clean||!!invalidPathId||!validModelId(id)} onClick={e=>{
      if(apply(id,clean)){e.currentTarget.closest('details').open=false;change(null)}
    }}>确认应用模板</button>
  </details>
}

export function AudioOptions({choice,values,onChange}){
  const info=contract(choice?.recipe)
  if(!info)return null
  return <>
    {info.formats?.length>1&&<label>输出格式<select aria-label="音频格式" value={values.format??'mp3'} onChange={e=>onChange('format',e.target.value)}>
      {info.formats.map(f=><option key={f} value={f}>{f.toUpperCase()}</option>)}</select></label>}
    {info.emotion&&<label>情绪<select aria-label="配音情绪" value={values.emotion||'default'} onChange={e=>onChange('emotion',e.target.value)}>
      {Object.entries({default:'自动',happy:'高兴',sad:'悲伤',angry:'生气',fearful:'害怕',disgusted:'厌恶',surprised:'惊讶',neutral:'中性',calm:'平静'}).map(([k,l])=><option value={k} key={k}>{l}</option>)}</select></label>}
    {info.similarity&&<label>音色相似度<input type="range" min={0} max={1} step={.05} value={values.similarity??.75} onChange={e=>onChange('similarity',Number(e.target.value))}/></label>}
    {(info.instructions||info.mode==='music')&&<label>{info.mode==='music'?'歌词（留空生成纯音乐）':'朗读方式'}<textarea rows={3} maxLength={1000} value={values.style||''} onChange={e=>onChange('style',e.target.value)}/></label>}
  </>
}
