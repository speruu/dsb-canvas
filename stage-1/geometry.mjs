// Integer coordinates in the oriented source image, independent of preview scale.
export const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n))
export function frame(source,turns){
  return turns%2?{w:source.height,h:source.width}:{w:source.width,h:source.height}
}
export function preset({w,h},ratio){
  if(!ratio)return {x:0,y:0,w,h}
  const [a,b]=ratio.split(':').map(Number)
  const scale=Math.floor(Math.min(w/a,h/b))
  if(!scale)return {x:0,y:0,w,h}
  const width=a*scale,height=b*scale
  return {x:Math.floor((w-width)/2),y:Math.floor((h-height)/2),w:width,h:height}
}
export function resizeCrop(box,start,end,handle,bounds,ratio){
  const {x,y,w,h}=box
  const dx=end.x-start.x,dy=end.y-start.y
  if(handle==='move')return {...box,x:clamp(x+dx,0,bounds.w-w),y:clamp(y+dy,0,bounds.h-h)}
  const draw=handle==='draw'
  const left=draw?dx<0:handle.includes('w'),top=draw?dy<0:handle.includes('n')
  const ax=draw?start.x:left?x+w:x,ay=draw?start.y:top?y+h:y
  const maxW=left?ax:bounds.w-ax,maxH=top?ay:bounds.h-ay
  if(!maxW||!maxH)return box
  let width=clamp(draw?Math.abs(dx):w+(left?-dx:dx),1,maxW)
  let height=clamp(draw?Math.abs(dy):h+(top?-dy:dy),1,maxH)
  if(ratio){
    const [a,b]=ratio.split(':').map(Number)
    const limit=Math.floor(Math.min(maxW/a,maxH/b))
    if(!limit)return box
    const factor=clamp(Math.round((width*a+height*b)/(a*a+b*b)),1,limit)
    width=a*factor;height=b*factor
  }
  return {x:left?ax-width:ax,y:top?ay-height:ay,w:width,h:height}
}
export function transformEdit(edit,op,source){
  const {turns,flipX,flipY,box,ratio}=edit
  const {w,h}=frame(source,turns)
  if(op==='x')return {...edit,flipX:!flipX,box:{...box,x:w-box.x-box.w}}
  if(op==='y')return {...edit,flipY:!flipY,box:{...box,y:h-box.y-box.h}}
  const right=op==='right'
  return {turns:(turns+(right?1:3))%4,flipX:flipY,flipY:flipX,
    ratio:ratio?ratio.split(':').reverse().join(':'):'',
    box:{x:right?h-box.y-box.h:box.y,y:right?box.x:w-box.x-box.w,w:box.h,h:box.w}}
}
export function paint(canvas,source,edit,full=false){
  const {turns,flipX,flipY}=edit
  const bounds=frame(source,turns)
  const crop=full?preset(bounds):edit.box
  const scale=full?Math.min(1,1600/Math.max(bounds.w,bounds.h)):1
  canvas.width=Math.max(1,Math.round(crop.w*scale))
  canvas.height=Math.max(1,Math.round(crop.h*scale))
  const ctx=canvas.getContext('2d')
  if(!ctx)throw Error('当前设备无法分配图片内存，请缩小裁切区域')
  ctx.scale(canvas.width/crop.w,canvas.height/crop.h)
  ctx.translate(bounds.w/2-crop.x,bounds.h/2-crop.y)
  ctx.scale(flipX?-1:1,flipY?-1:1)
  ctx.rotate(turns*Math.PI/2)
  ctx.drawImage(source,-source.width/2,-source.height/2)
}

// Compare edges and centres at a constant on-screen tolerance. A multi-selection
// moves as one bounding rectangle. Ignore off-screen targets and nested children.
export function snapPositions(nodes,positions,viewport,screen){
  if(!positions.size||viewport.zoom<0.05)return null
  const moving=nodes.filter(n=>positions.has(n.id))
  if(!moving.length||moving.some(n=>n.parentId))return null
  const fixed=nodes.filter(n=>!positions.has(n.id)&&!n.parentId&&
    n.x<screen.x+screen.width&&n.x+n.width>screen.x&&n.y<screen.y+screen.height&&n.y+n.height>screen.y)
  const delta={x:0,y:0},guides=[]
  for(const [axis,dim] of [['x','width'],['y','height']]){
    const lo=Math.min(...moving.map(n=>positions.get(n.id)[axis]))
    const hi=Math.max(...moving.map(n=>positions.get(n.id)[axis]+n[dim]))
    let best=6/viewport.zoom,guide
    for(const n of fixed){
      for(const [from,to] of [[lo,n[axis]],[hi,n[axis]+n[dim]],[(lo+hi)/2,n[axis]+n[dim]/2],
          [lo,n[axis]+n[dim]],[hi,n[axis]]]){
        if(Math.abs(to-from)<best){best=Math.abs(to-from);delta[axis]=to-from;guide=to}
      }
    }
    if(guide!==undefined)guides.push({axis,at:guide*viewport.zoom+viewport[axis]})
  }
  if(!guides.length)return null
  return {guides,positions:new Map([...positions].map(([id,p])=>[id,{x:p.x+delta.x,y:p.y+delta.y}]))}
}
