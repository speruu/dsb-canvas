// Only apply choices frozen at confirmation. Drafts stay editable.
export const unmarkedOutput=Object.freeze({watermark:false})
export function visualPolicy(value){
  return {
    avoidMarks:value?.avoidMarks===true,
    preserve:value?.preserve===true,
    structure:value?.structure===true,
    extra:typeof value?.extra==='string'?value.extra.trim().slice(0,600):''
  }
}
export function cleanVisualPrompt(prompt, preferences){
  if(!preferences)return prompt
  const {avoidMarks,preserve,structure,extra}=visualPolicy(preferences)
  return [prompt,
    avoidMarks&&'请勿额外添加水印、角标或签名。',
    preserve&&'保留主体和包装上原有的文字与商标。',
    structure&&'保持主体结构、朝向、比例和内容物不变。',
    extra
  ].filter(Boolean).join('\n')
}
