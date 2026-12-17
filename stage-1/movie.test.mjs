import assert from 'node:assert/strict'
import {readFile,readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {chromium} from 'playwright-core'
import {createStore} from './store.mjs'
import {dataRoot} from './fixtures.mjs'
import {startDevServer} from './dev.mjs'
import {validMovie} from './timeline.mjs'

const root=await dataRoot(),store=createStore(root)
const wav=Buffer.alloc(44+32000*2)
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16)
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28)
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40)
for(let i=0;i<32000;i++)wav.writeInt16LE(Math.round(Math.sin(i*Math.PI*440/8000)*1700),44+2*i)
const audio=await store.importFile('音轨 01.wav',wav)
const video=await store.importFile('动态展示.mp4',await readFile(new URL('fixtures/synthetic-clip.mp4',import.meta.url)))
const browser=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true})
const page=await browser.newPage({viewport:{width:1340,height:852}})
const raw=await page.evaluate(()=>{
  const c=document.createElement('canvas');c.width=1280;c.height=720
  const g=c.getContext('2d'),gradient=g.createLinearGradient(100,0,1280,720)
  gradient.addColorStop(0,'#102436');gradient.addColorStop(1,'#1d5162')
  g.fillStyle=gradient;g.fillRect(0,0,1280,720)
  for(let i=0;i<89;i++){
    g.strokeStyle='hsl('+(164+i*.35)+' 74% '+(72-i*.44)+'%)';g.lineWidth=2.3
    g.beginPath()
    for(let x=0;x<1300;x+=2)g.lineTo(x,430+i*2+Math.sin(x/143+i*.027)*Math.cos(x/330)*155)
    g.stroke()
  }
  g.fillStyle='#f5f8ee';g.font='bold 108px sans-serif';g.fillText('WAVE',92,210)
  g.font='24px sans-serif';g.fillText('S O U N D    S T U D I O     /     0 1',100,271)
  return c.toDataURL().split(',')[1]
})
const photo=await store.importFile('声波封面.png',Buffer.from(raw,'base64'))
const server=await startDevServer({port:0,dataRoot:root,local:[],configFile:join(root,'config.local.json')})
const btn=name=>page.getByRole('button',{name,exact:true}),field=name=>page.getByLabel(name,{exact:true})
const dialog=page.locator('.movie-editor'),errors=[]
page.on('pageerror',e=>errors.push(e.message))
page.setDefaultTimeout(6500)
try{
  await page.goto(server.url)
  await btn('短片剪辑').click()
  await field('图片或视频').selectOption(photo.versionId)
  await field('字幕').fill('聆听，每一段波形')
  async function duration(v){await field('时长（秒）').fill(v);await field('时长（秒）').blur()}
  await duration('1.2')
  await field('图片或视频').selectOption(video.versionId)
  await duration('0.7')
  await field('音频').selectOption(audio.versionId)
  await field('开始时间').fill('0.3');await field('开始时间').blur()
  await btn('保存短片').click()
  await dialog.getByText('分镜与音轨已保存').waitFor()
  await page.reload()
  await btn('短片剪辑').click()
  await dialog.getByText('分镜 · 2 / 30').waitFor()
  assert.equal(await field('开始时间').inputValue(),'0.3')
  for(const width of [390,768,1340]){
    await page.setViewportSize({width,height:852})
    assert.ok(await dialog.evaluate(d=>[d,d.querySelector('aside')].every(el=>el.scrollWidth<=el.clientWidth+1)))
  }
  await page.waitForFunction(()=>document.querySelector('#design-studio-app').shadowRoot.querySelector('.monitor canvas').getContext('2d').getImageData(40,40,1,1).data[1]>30)
  await dialog.locator('header strong').click()
  if(process.env.MOVIE_PREVIEW)await dialog.screenshot({path:process.env.MOVIE_PREVIEW,type:'jpeg',quality:92})
  await btn('预览短片').click()
  await btn('停止').click()
  await dialog.getByText('已停止').waitFor()
  const formats=await field('成片格式').locator('option').evaluateAll(o=>o.map(v=>v.value))
  assert.ok(formats.length)
  for(const type of formats){
    await field('成片格式').selectOption(type)
    await btn('导出成片').click()
    await field('成片路径').waitFor({timeout:12000})
    const file=await field('成片路径').inputValue()
    const data=await readFile(file)
    const info=await page.evaluate(async b=>{
      const bytes=Uint8Array.from(atob(b),s=>s.charCodeAt(0))
      const ctx=new AudioContext()
      const decoded=await ctx.decodeAudioData(bytes.buffer)
      const samples=decoded.getChannelData(0)
      const peak=(a,b)=>samples.slice(a*decoded.sampleRate,b*decoded.sampleRate).reduce((v,s)=>Math.max(v,Math.abs(s)),0)
      await ctx.close()
      return {seconds:decoded.duration,intro:peak(.01,.18),tone:peak(.55,.95)}
    },data.toString('base64'))
    assert.ok(info.seconds>1.6&&info.seconds<2.4&&info.intro<.002&&info.tone>.01,JSON.stringify(info))
    console.log('PASS',type,info)
  }
  assert.equal((await readdir(join(root,'exports'))).length,formats.length)
  const state=await createStore(root).read()
  const movie=state.graph.draft.movie
  assert.ok(validMovie(movie,state.assetVersions))
  assert.ok(!validMovie({...movie,tracks:[{...movie.tracks[0],id:photo.versionId}]},state.assetVersions))
  assert.deepEqual(errors,[])
  console.log('PASS',browser.version(),'390 / 768 / 1340 · reload, cancellation, encoded audio offset')
}catch(e){console.log(errors,(await dialog.allInnerTexts()).map(s=>s.slice(-290)));throw e}
finally{await browser.close();await server.close()}
