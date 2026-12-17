import {uniqueId} from './compat.mjs'
// Artboards are part of the saved graph, separate from executable workflow nodes.
// The allow-list also applies to imported project archives.
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).every(k=>keys.split(' ').includes(k))
const between=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max
const color=v=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)
const base='id kind x y width height locked'
export const maxPage=8192
export function pageSize(w,h){
  return between(w,64,maxPage)&&between(h,64,maxPage)&&w*h<=16000000
}
export function validSheets(sheets,versions){
  if(sheets===undefined)return true
  if(!Array.isArray(sheets)||sheets.length>20)return false
  const ids=new Set()
  function unique(id){
    if(typeof id!=='string'||!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)||ids.has(id))return false
    ids.add(id);return true
  }
  return sheets.every(s=>exact(s,'id name width height background layers')&&unique(s.id)&&typeof s.name==='string'&&
    s.name.length<=48&&pageSize(s.width,s.height)&&(color(s.background)||s.background==='transparent')&&
    Array.isArray(s.layers)&&s.layers.length<=64&&s.layers.every(l=>{
      if(!l||!unique(l.id)||!between(l.x,-32768,32768)||!between(l.y,-32768,32768)||
         !between(l.width,1,32768)||!between(l.height,1,32768)||typeof l.locked!=='boolean')return false
      if(l.kind==='image')return exact(l,base+' assetVersionId fit')&&['contain','cover'].includes(l.fit)&&
        versions.some(v=>v.id===l.assetVersionId&&v.kind==='image'&&!!v.sha256)
      return l.kind==='text'&&exact(l,base+' text color size bold align face')&&typeof l.text==='string'&&
        l.text.length<=1000&&color(l.color)&&between(l.size,6,1024)&&typeof l.bold==='boolean'&&
        ['left','center','right'].includes(l.align)&&['sans-serif','serif','monospace'].includes(l.face)
    }))&&JSON.stringify(sheets).length<=240000
}

const id=()=>uniqueId()
export const presets=[['商品主图',2000,2000],['场景图',2000,1500],['详情页',1464,2400],['横幅',1464,600],['竖版',1080,1920]]
export function newSheet(index=0){
  const [name,width,height]=presets[index]
  return {id:id(),name,width,height,background:'#ffffff',layers:[]}
}
export function newLayer(sheet,assetVersionId,text){
  const width=Math.round(sheet.width*.84),height=Math.round(sheet.height*(assetVersionId ? .84 : .24))
  const base={id:id(),width,height,x:Math.round((sheet.width-width)/2),y:Math.round((sheet.height-height)/2),locked:false}
  return assetVersionId?{...base,kind:'image',assetVersionId,fit:'contain'}:
    {...base,kind:'text',text:(text||'输入标题').slice(0,1000),color:'#282844',size:Math.max(12,Math.round(sheet.width/18)),bold:true,align:'center',face:'sans-serif'}
}
export function resizePage(sheet,width,height){
  const x=width/sheet.width,y=height/sheet.height
  const scale=(n,r)=>Math.min(32768,Math.max(-32768,Math.round(n*r)))
  return {...sheet,width,height,layers:sheet.layers.map(l=>({...l,x:scale(l.x,x),y:scale(l.y,y),
    width:Math.max(1,scale(l.width,x)),height:Math.max(1,scale(l.height,y)),
    ...(l.kind==='text'?{size:Math.min(1024,Math.max(6,scale(l.size,Math.min(x,y))))}:{})}))}
}

function drawText(ctx,l){
  ctx.fillStyle=l.color
  ctx.font=(l.bold?'bold ':'')+l.size+'px '+l.face
  ctx.textAlign=l.align
  ctx.textBaseline='top'
  const x=l.align==='left'?0:l.align==='center'?l.width/2:l.width
  let y=0
  for(const block of l.text.split('\n')){
    let line=''
    for(const ch of block){
      if(line&&ctx.measureText(line+ch).width>l.width){
        ctx.fillText(line,x,y);line='';y+=l.size*1.3
      }
      line+=ch
    }
    ctx.fillText(line,x,y);y+=l.size*1.3
  }
}
export function paintSheet(canvas,sheet,images,preview=false){
  const ratio=preview?Math.min(1,1650/Math.max(sheet.width,sheet.height)):1
  canvas.width=Math.round(sheet.width*ratio);canvas.height=Math.round(sheet.height*ratio)
  const ctx=canvas.getContext('2d')
  if(!ctx)throw Error('画板内存不足')
  ctx.scale(canvas.width/sheet.width,canvas.height/sheet.height)
  ctx.imageSmoothingQuality='high'
  if(sheet.background!=='transparent'){
    ctx.fillStyle=sheet.background;ctx.fillRect(0,0,sheet.width,sheet.height)
  }
  for(const l of sheet.layers){
    ctx.save()
    ctx.translate(l.x,l.y);ctx.beginPath();ctx.rect(0,0,l.width,l.height);ctx.clip()
    if(l.kind==='text')drawText(ctx,l)
    else{
      const img=images.get(l.assetVersionId)
      if(!img)throw Error('素材尚未加载')
      const scale=(l.fit==='cover'?Math.max:Math.min)(l.width/img.naturalWidth,l.height/img.naturalHeight)
      const w=img.naturalWidth*scale,h=img.naturalHeight*scale
      ctx.drawImage(img,(l.width-w)/2,(l.height-h)/2,w,h)
    }
    ctx.restore()
  }
}
