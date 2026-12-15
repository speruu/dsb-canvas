// Apply to outgoing visual requests only. Keep stored drafts, source assets and speech untouched.
export const unmarkedOutput=Object.freeze({watermark:false})
export function cleanVisualPrompt(prompt){
  return prompt+'\n请勿额外添加水印、角标或签名。保留主体和包装上原有的文字与商标。'
}
