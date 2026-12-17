import assert from 'node:assert/strict'
import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {dataRoot,sampleImage} from './fixtures.mjs'
import {configuredCLIs,invoke,agyResult,parseCapabilities} from './cli-runtime.mjs'

const root=await dataRoot(),bytes=await sampleImage(),operationId=randomUUID()
const protocol='dsb-image-v1',cap={protocol,signedIn:true,billing:'subscription',image:true,maxRefs:2}
for(const extra of [{image:false},{signedIn:false},{billing:'api'},{maxRefs:9},{protocol:'chat'}])
  assert.throws(()=>parseCapabilities(JSON.stringify({...cap,...extra})))
const events=[{event:'init',conversation_id:operationId,init:{tools:['generate_image']}},
  {event:'result',result:{status:'SUCCESS',conversation_id:operationId}}].map(e=>JSON.stringify(e))
assert.equal(agyResult(events.join('\n')),operationId)
assert.throws(()=>agyResult(events.reverse().join('\n')))
const cfg={DSB_IMAGE_CLI_TEST:process.execPath,DSB_IMAGE_CLI_BAD:'relative-path'}
let submits=0
const sources=configuredCLIs(cfg,async([file],args,cwd,input)=>{
  assert.equal(file,process.execPath)
  if(args[0]==='--dsb-capabilities')return {output:JSON.stringify(cap)}
  assert.deepEqual(args,['--dsb-generate'])
  const job=JSON.parse(input)
  assert.equal(job.operationId,operationId)
  assert.equal(job.references.length,1)
  submits++
  await writeFile(join(cwd,'result.png'),bytes)
  return {output:JSON.stringify({protocol,operationId,file:'result.png',count:1})}
})
assert.equal((await sources[0].status()).available,false)
assert.equal((await sources[1].status()).maxRefs,2)
const job={dataRoot:root,prompt:'Sample',ratio:'1:1',references:[{bytes,mediaType:'image/png'}],operationId}
assert.deepEqual((await sources[1].generate(job)).bytes,bytes)
cap.signedIn=false
await assert.rejects(sources[1].generate(job))
assert.equal(submits,1)
const example='process.stdin.pipe(process.stdout)'
const raw='input with spaces & punctuation | >'
assert.equal((await invoke([process.execPath],['-e',example],root,raw)).output,raw)
await assert.rejects(invoke([process.execPath],['-e','setInterval(()=>{},2000)'],root,'',200))
await assert.rejects(invoke([process.execPath],['-e','process.stdout.write("a".repeat(2200000))'],root))
console.log('PASS CLI status, capability loss, isolated PNG, untrusted inputs, timeout and output cap')
