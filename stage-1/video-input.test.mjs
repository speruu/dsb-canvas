import assert from 'node:assert/strict'
import {videoModes,frameLimit,frameIssue,switchFrames,moveEarlier} from './video-input.mjs'

for(const capacity of [0,1,2,5]){
  const available=videoModes.filter(([, ,min])=>capacity>=min).map(([mode])=>mode)
  assert.deepEqual(available,capacity===0?['text']:capacity===1?['text','first']:['text','first','pair','multi'])
  assert.equal(frameLimit('multi',capacity),capacity<2?0:capacity)
  assert.equal(frameLimit('pair',capacity),capacity<2?0:2)
  assert.equal(frameLimit('first',capacity),capacity?1:0)
}
assert.ok(frameIssue('text',5,1))
assert.ok(frameIssue('pair',1,2))
assert.match(frameIssue('pair',5,1),/尾帧/)
assert.equal(frameIssue('pair',5,2),'')
assert.ok(frameIssue('multi',2,3))
assert.equal(frameIssue('multi',2,1),'')
const refs=['a','b','c']
const pair=switchFrames(refs,null,2)
assert.deepEqual(pair.active,['a','b'])
const text=switchFrames(pair.active,pair,0)
assert.deepEqual(text.active,[])
assert.deepEqual(switchFrames(text.active,text,5).active,refs)
assert.deepEqual(switchFrames(moveEarlier(pair.active,1),pair,5).active,['b','a'])
assert.deepEqual(switchFrames([],text,5).active,[])
assert.deepEqual(moveEarlier(refs,2),['a','c','b'])
assert.deepEqual(refs,['a','b','c'])
