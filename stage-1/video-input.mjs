export const videoModes=[
  ['text','文生视频',0,'描述主体动作、镜头运动和氛围…'],
  ['first','图生视频 · 首帧',1,'从首帧开始，描述主体动作与镜头运动…'],
  ['pair','首尾帧',2,'描述从首帧到尾帧的动作、转场与节奏…'],
  ['multi','多图参考',2,'按编号说明各图用途，例如图 1 的主体、图 2 的场景…']
]

export function frameLimit(mode,capacity){
  if(mode==='first'&&capacity>=1)return 1
  if(mode==='pair'&&capacity>=2)return 2
  if(mode==='multi'&&capacity>=2)return Math.min(5,capacity)
  return 0
}

export function frameIssue(mode,capacity,count){
  if(mode==='text')return count?'文生视频不发送图片，请切换模式或移除参考图':''
  const limit=frameLimit(mode,capacity)
  if(!limit)return capacity?'当前模型不支持所选模式，请切换模式或模型':'当前模型仅支持文生视频，请切换模式或模型'
  if(count>limit)return '当前模式最多使用 '+limit+' 张，请移除多余图片或切换模式'
  if(mode==='pair'&&count<2)return count?'请添加尾帧':'请依次添加首帧和尾帧'
  if(!count)return mode==='first'?'请添加首帧':'请添加至少一张参考图'
  return ''
}

// Only restore a trimmed selection until the user edits it or loads another draft.
export function switchFrames(refs,reserve,limit){
  const all=reserve?.active===refs?reserve.all:refs
  const active=all.slice(0,limit)
  return {active,all}
}

export function moveEarlier(refs,index){
  const next=refs.slice()
  if(index>0&&index<next.length)next.splice(index-1,0,...next.splice(index,1))
  return next
}
