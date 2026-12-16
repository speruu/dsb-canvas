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

// Use actual card sizes, not the underlying image dimensions. Group children
// keep their local coordinates when the selected parent moves.
export function layoutRoots(nodes,selected){
  return nodes.filter(n=>selected.has(n.id)&&!(n.parentId&&selected.has(n.parentId)))
}
export function arrangeBoxes(boxes,action,{columns=Math.ceil(Math.sqrt(boxes.length)),gap=24}={}){
  if(boxes.length<2||new Set(boxes.map(n=>n.parentId??null)).size!==1)return null
  const positions=new Map(boxes.map(n=>[n.id,{x:n.x,y:n.y}]))
  if(action==='grid'){
    if(!Number.isInteger(columns)||columns<1||columns>boxes.length||!Number.isInteger(gap)||gap<0||gap>999)return null
    const queue=[...boxes].sort((a,b)=>a.y-b.y||a.x-b.x)
    const ordered=[]
    // Read slightly staggered rows left to right. Repeated tidy must be stable.
    while(queue.length){
      const first=queue.shift(),row=[first]
      while(queue.length&&queue[0].y-first.y<Math.min(first.height,queue[0].height)/2)row.push(queue.shift())
      ordered.push(...row.sort((a,b)=>a.x-b.x))
    }
    const left=Math.min(...boxes.map(n=>n.x))
    const pitch=Math.max(...boxes.map(n=>n.width))+gap
    let y=Math.min(...boxes.map(n=>n.y))
    for(let i=0;i<ordered.length;i+=columns){
      const row=ordered.slice(i,i+columns)
      row.forEach((n,j)=>positions.set(n.id,{x:left+j*pitch,y}))
      y+=Math.max(...row.map(n=>n.height))+gap
    }
    return positions
  }
  const horizontal=['left','centerX','right','spaceX'].includes(action)
  const [axis,dim]=horizontal?['x','width']:['y','height']
  const start=Math.min(...boxes.map(n=>n[axis]))
  const end=Math.max(...boxes.map(n=>n[axis]+n[dim]))
  if(action==='spaceX'||action==='spaceY'){
    if(boxes.length<3)return null
    const sorted=[...boxes].sort((a,b)=>a[axis]-b[axis])
    const last=sorted.at(-1)
    const free=last[axis]+last[dim]-start-sorted.reduce((sum,n)=>sum+n[dim],0)
    const spacing=free<0?gap:free/(sorted.length-1)
    let cursor=start
    for(const n of sorted){
      positions.get(n.id)[axis]=cursor
      cursor+=n[dim]+spacing
    }
  }else{
    const fraction=({left:0,top:0,centerX:.5,centerY:.5,right:1,bottom:1})[action]
    if(fraction===undefined)return null
    for(const n of boxes)positions.get(n.id)[axis]=start+(end-start-n[dim])*fraction
  }
  return positions
}

// Find equal margins between neighbours, or continue an existing row/column.
// Only compare cards that actually share a horizontal or vertical band.
function equalGaps(fixed,axis,dim,lo,hi,crossStart,crossEnd,tolerance){
  const [other,span]=axis==='x'?['y','height']:['x','width']
  const band=fixed.filter(n=>n[other]<crossEnd&&n[other]+n[span]>crossStart)
  const before=band.filter(n=>n[axis]+n[dim]<=lo).sort((a,b)=>(b[axis]+b[dim])-(a[axis]+a[dim]))
  const after=band.filter(n=>n[axis]>=hi).sort((a,b)=>a[axis]-b[axis])
  if(before.length+after.length!==band.length)return
  const [a,b]=before,[c,d]=after
  const end=n=>n[axis]+n[dim]
  let best
  function candidate(first,second,shift,gap,ranges){
    if(Math.abs(shift)>=tolerance||gap<tolerance)return
    const min=Math.max(crossStart,first[other],second[other])
    const max=Math.min(crossEnd,first[other]+first[span],second[other]+second[span])
    if(max<=min)return
    tolerance=Math.abs(shift)
    best={shift,gap,ranges,cross:(min+max)/2}
  }
  if(a&&c){
    const gap=(c[axis]-end(a)-(hi-lo))/2
    candidate(a,c,end(a)+gap-lo,gap,[[end(a),end(a)+gap],[c[axis]-gap,c[axis]]])
  }
  if(a&&b){
    const gap=a[axis]-end(b)
    candidate(a,b,end(a)+gap-lo,gap,[[end(b),a[axis]],[end(a),end(a)+gap]])
  }
  if(c&&d){
    const gap=d[axis]-end(c)
    candidate(c,d,c[axis]-gap-hi,gap,[[c[axis]-gap,c[axis]],[end(c),d[axis]]])
  }
  return best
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
    const [cross,span]=axis==='x'?['y','height']:['x','width']
    const near=Math.min(...moving.map(n=>positions.get(n.id)[cross]))
    const far=Math.max(...moving.map(n=>positions.get(n.id)[cross]+n[span]))
    const equal=equalGaps(fixed,axis,dim,lo,hi,near,far,best)
    if(equal){
      delta[axis]=equal.shift
      guides.push({axis,gap:equal.gap,cross:equal.cross*viewport.zoom+viewport[cross],
        ranges:equal.ranges.map(pair=>pair.map(p=>p*viewport.zoom+viewport[axis]))})
    }else if(guide!==undefined)guides.push({axis,at:guide*viewport.zoom+viewport[axis]})
  }
  if(!guides.length)return null
  return {guides,positions:new Map([...positions].map(([id,p])=>[id,{x:p.x+delta.x,y:p.y+delta.y}]))}
}
