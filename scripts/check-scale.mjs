import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {dataRoot,sampleImage} from '../stage-1/fixtures.mjs'
import {newNode,checkStructure} from '../stage-1/model.mjs'
import {newLayer,newSheet} from '../stage-1/sheets.mjs'
import {newShot,newTrack} from '../stage-1/timeline.mjs'
import {createStore} from '../stage-1/store.mjs'
import {exportProject,importProject} from '../stage-1/project-archive.mjs'
import {startDevServer} from '../stage-1/dev.mjs'

const root=await dataRoot(),now=()=>performance.now(),start=now()
const old=process.argv.includes('--upgrade')?(await import('../dist/baseline070/stage-1/store.mjs')).createStore:createStore
const baseline=old(root)
const {versionId:img}=await baseline.importFile('sample.png',await sampleImage())
const sheet=newSheet()
sheet.layers.push(newLayer(sheet,img))
const first={nodes:[newNode('speech',{x:50,y:30})],edges:[],sheets:[sheet]}
await baseline.save({draftSeq:0,graph:first})
const store=createStore(root)
assert.deepEqual((await store.read()).graph.draft,first)
const wav=Buffer.alloc(80);wav.write('RIFF');wav.write('WAVE',8)
const {versionId:audio}=await store.importFile('test.wav',wav)
const {versionId:video}=await store.importFile('test.mp4',await readFile(new URL('../stage-1/fixtures/synthetic-clip.mp4',import.meta.url)))
const text=newNode('text',{x:0,y:0}),image=newNode('import',{x:0,y:240})
text.params.text='Sample'
image.params.assetVersionId=img
const nodes=[text,image],edges=[]
for(let i=0;i<298;i++){
  const node=newNode(i%2?'video':'image',{x:300+i%15*240,y:Math.floor(i/15)*200})
  nodes.push(node)
  for(const [source,portId,input] of [[text,'text','prompt'],[image,'media','reference']])
    edges.push({id:randomUUID(),source:{nodeId:source.id,portId},target:{nodeId:node.id,portId:input}})
}
const sheets=Array.from({length:20},()=>{
  const page=newSheet()
  page.layers=Array.from({length:48},()=>newLayer(page,img))
  return page
})
const movie={ratio:'16:9',shots:Array.from({length:30},(_,i)=>newShot(i%2?img:video)),tracks:Array.from({length:8},()=>newTrack(audio))}
const graph={nodes,edges,sheets,movie}
const before=now()
const saved=await store.save({draftSeq:1,graph})
const save=now()-before
assert.ok(checkStructure({...graph,nodes:[...nodes,text]},saved.assetVersions))
assert.ok(checkStructure({...graph,movie:{...movie,shots:[...movie.shots,newShot(img)]}},saved.assetVersions))
const writes=await Promise.allSettled(Array.from({length:8},(_,i)=>store.save({draftSeq:2,graph:{...graph,nodes:[{...text,title:'edit '+i},...nodes.slice(1)]}})))
assert.equal(writes.filter(w=>w.status==='fulfilled').length,1)
assert.ok(writes.filter(w=>w.status==='rejected').every(w=>w.reason.status===409))
const fresh=createStore(root),reloaded=await fresh.read()
const mig=now()
const archive=await exportProject(fresh,new AbortController().signal)
const other=await dataRoot()
const imported=await importProject(createStore(other),other,new Request('http://localhost/restore',{method:'POST',body:archive.body,duplex:'half'}))
assert.deepEqual(imported.graph.draft,reloaded.graph.draft)
assert.equal(imported.revisions.length,3)
const rounded=n=>Math.round(n)
console.log('PASS upgrade / 300 nodes / 596 links / 960 layers / 30 shots / 8 tracks / stale writes rejected / archive',archive.size,'bytes',
  {saveMs:rounded(save),archiveRestoreMs:rounded(now()-mig),totalMs:rounded(now()-start)})
const server=await startDevServer({dataRoot:other,port:0,local:[],configFile:join(other,'config.local.json')})
const browser=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1366,height:820}}),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const t=now()
  await page.goto(server.url)
  await page.locator('.media-node').first().waitFor({timeout:16000})
  await page.getByRole('button',{name:'短片剪辑',exact:true}).click({timeout:10000})
  await page.getByText('分镜 · 30 / 30').waitFor({timeout:6000})
  assert.deepEqual(errors,[])
  console.log('PASS large project open and enter editor',browser.version(),rounded(now()-t),'ms')
}finally{await browser.close();await server.close()}
