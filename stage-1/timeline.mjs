import {own} from './compat.mjs'
export const formats={'16:9':[1280,720],'9:16':[720,1280],'1:1':[1080,1080]}
export const lengthOf=t=>Math.round(t.shots.reduce((n,s)=>n+s.seconds,0)*100)/100
export const emptyMovie=()=>({ratio:'16:9',shots:[],tracks:[]})
export const newShot=id=>({id,seconds:3,trim:0,fit:'contain',volume:100,caption:'',fade:false})
export const newTrack=id=>({id,start:0,trim:0,volume:80})
const within=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join(' ')===keys
export function validMovie(m,versions){
  if(m===undefined)return true
  if(!exact(m,'ratio shots tracks')||typeof m.ratio!=='string'||!own(formats,m.ratio)||
    !Array.isArray(m.shots)||m.shots.length>30||!Array.isArray(m.tracks)||m.tracks.length>8)return false
  const byId=new Map(versions.filter(v=>v.sha256).map(v=>[v.id,v.kind]))
  const good=x=>within(x.volume,0,100)&&within(x.trim,0,3600)
  return m.shots.every(s=>exact(s,'caption fade fit id seconds trim volume')&&good(s)&&
    ['image','video'].includes(byId.get(s.id))&&within(s.seconds,.25,30)&&
    typeof s.caption==='string'&&s.caption.length<=80&&typeof s.fade==='boolean'&&['contain','cover'].includes(s.fit))&&
    lengthOf(m)<=120&&m.tracks.every(t=>exact(t,'id start trim volume')&&good(t)&&
      byId.get(t.id)==='audio'&&within(t.start,0,120))
}
