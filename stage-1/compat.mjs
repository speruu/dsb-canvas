// Keep fallbacks private to the plugin. Do not patch the host's global objects.
export const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key)
export function uniqueId(){
  if(globalThis.crypto.randomUUID)return globalThis.crypto.randomUUID()
  const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6]=(bytes[6]&15)|64
  bytes[8]=(bytes[8]&63)|128
  return Array.from(bytes,(v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('')
}
export function timeoutSignal(ms){
  if(AbortSignal.timeout)return AbortSignal.timeout(ms)
  const controller=new AbortController()
  setTimeout(()=>controller.abort(),ms)
  return controller.signal
}
