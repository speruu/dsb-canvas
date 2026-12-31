import {useState} from 'react'
import {visualPolicy,cleanVisualPrompt} from './output-policy.mjs'

const key='canvas.visualPreferences.v1'
export function loadVisualPreferences(){
  try{return visualPolicy(JSON.parse(localStorage.getItem(key)))}catch{return visualPolicy()}
}

export function VisualPreferences({onChange}){
  const [value,set]=useState(loadVisualPreferences)
  const [error,warn]=useState(false)
  function update(next){
    set(next)
    try{localStorage.setItem(key,JSON.stringify(next));warn(false)}catch{warn(true)}
    onChange(visualPolicy(next))
  }
  const options=[['avoidMarks','避免额外水印与签名'],['preserve','保留文字与商标'],['structure','保护主体结构与内容物']]
  return <section className="visual-preferences">
    <h3>图片与视频提示词</h3>
    <p>偏好在本机自动保存，适用于画布、工作流和本地图片生成。提交前可核对完整文案。</p>
    <div className="preference-actions">
      <button onClick={()=>update(visualPolicy())}>使用原文</button>
      <button onClick={()=>update({...value,avoidMarks:true,preserve:true,structure:true})}>商品保护预设</button>
    </div>
    {options.map(([id,label])=><label key={id}><input type="checkbox" checked={value[id]} onChange={e=>update({...value,[id]:e.target.checked})}/>{label}</label>)}
    <label>每次附加的要求（可选）<textarea rows="3" maxLength={600} placeholder="例如，保持系列插画的配色一致" value={value.extra} onChange={e=>update({...value,extra:e.target.value})}/></label>
    <div className="preference-preview"><b>发送示例</b><p>{cleanVisualPrompt('你的原始提示词',value)}</p></div>
    {error&&<p role="alert">当前环境只能在本次打开期间使用这些偏好。</p>}
  </section>
}
