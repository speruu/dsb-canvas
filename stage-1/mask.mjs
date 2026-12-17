import { inflateSync, crc32 } from 'node:zlib'
import { failure } from './store.mjs'

// The editor emits an 8-bit RGBA PNG. Check scanlines (including PNG filters)
// so an empty, all-transparent or corrupt mask cannot reach the paid endpoint.
export function validateMask(base,mask){
  const bad=()=>{throw failure(400,'蒙版需与 PNG 底图同尺寸，并同时包含保留区和重绘区')}
  if(!Buffer.isBuffer(mask)||!Buffer.isBuffer(base)||mask.length<45||base.length<33||
    mask.length>4*1024*1024||mask.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
    !base.subarray(0,8).equals(mask.subarray(0,8))||!base.subarray(16,24).equals(mask.subarray(16,24))||
    mask.subarray(24,29).toString('hex')!=='0806000000')bad()
  const width=mask.readUInt32BE(16),height=mask.readUInt32BE(20)
  if(!width||!height||width>8192||height>8192||width*height>16000000)bad()
  const data=[]
  let off=8,done=false
  while(off+12<=mask.length){
    const n=mask.readUInt32BE(off),end=off+8+n,type=mask.toString('ascii',off+4,off+8)
    if(end+4>mask.length||crc32(mask.subarray(off+4,end))!==mask.readUInt32BE(end))bad()
    if(off===8&&(type!=='IHDR'||n!==13))bad()
    if(type==='IDAT')data.push(mask.subarray(off+8,end))
    if(type==='IEND'){done=n===0&&end+4===mask.length;break}
    off=end+4
  }
  if(!done||!data.length)bad()
  const stride=4*width+1,limit=height*stride
  let raw
  try{raw=inflateSync(Buffer.concat(data),{maxOutputLength:limit})}catch{bad()}
  if(raw.length!==limit)bad()
  let selected=false,kept=false
  for(let i=0;i<limit;i+=stride){
    const f=raw[i]
    if(f>4)bad()
    for(let j=i+4;j<i+stride;j+=4){
      const a=j>i+4?raw[j-4]:0,b=i?raw[j-stride]:0,c=i&&j>i+4?raw[j-4-stride]:0
      const da=Math.abs(b-c),db=Math.abs(a-c),dc=Math.abs(a+b-2*c)
      const p=da<=db&&da<=dc?a:db<=dc?b:c
      raw[j]+=f===1?a:f===2?b:f===3?(a+b)>>1:f===4?p:0
      if(raw[j]===0)selected=true
      if(raw[j]===255)kept=true
    }
  }
  if(!kept||!selected)bad()
}
