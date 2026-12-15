import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { startDevServer } from './dev.mjs'
import { dataRoot, fakeGateway } from './fixtures.mjs'

// Mount the real entry against a minimal desktop panel. Never load a client installation.
const entry=await build({
  entryPoints:['plugin/desktop.mjs'],bundle:true,format:'iife',globalName:'design',
  write:false,jsx:'automatic',loader:{'.css':'text'},define:{'process.env.NODE_ENV':'"production"'},
})
const browser=await chromium.launch({channel:'chrome',headless:true})
const errors=[]
try{
  for(const variant of ['offline','channel','multiple']){
    const root=await dataRoot()
    let available=true
    const local=variant==='multiple'?['amber','blue'].map(id=>({
      id,name:id,maxRefs:id==='amber'?1:3,status:async()=>({available:id==='amber'||available}),
      generate:async()=>{throw Error('unexpected submit')},
    })):[]
    const gateway=fakeGateway()
    const server=await startDevServer({port:0,dataRoot:root,local,configFile:join(root,'config.local.json'),
      adapter:variant==='offline'?undefined:gateway.adapter})
    const page=await browser.newPage({viewport:{width:1050,height:750}})
    page.setDefaultTimeout(4500)
    page.on('pageerror',e=>errors.push(e.message))
    try{
      await page.route(server.url+'/',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`
        <style>body{margin:0}main{display:flex;flex-direction:column;height:100vh}header{display:flex;justify-content:space-between;height:42px}</style>
        <main><header><strong>设计模式</strong><button id="close">关闭</button></header></main>`}))
      await page.goto(server.url)
      await page.addScriptTag({content:entry.outputFiles[0].text})
      await page.evaluate(()=>{
        const stub={
          useRef:()=>({current:null}),useEffect:fn=>queueMicrotask(()=>{window.unmount=fn()}),
          createElement:(tag,attrs,child)=>{
            const el=document.createElement(tag)
            if(child)el.append(child)
            if(attrs?.ref)attrs.ref.current=el
            return el
          },
        }
        design.apply({get:()=>stub,slot:(spec,component)=>{
          if(spec.name!=='main')return
          const host=component()
          host.setAttribute('data-dsb-canvas','')
          document.querySelector('main').append(host)
        }})
      })
      const button=name=>page.getByRole('button',{name,exact:true})
      const project=page.locator('.project-select')
      const sources=page.getByLabel('图片来源')
      await project.waitFor()
      for(const width of [390,560,740,860,1050,1220]){
        await page.setViewportSize({width,height:750})
        const [a,b,c]=await Promise.all([project.boundingBox(),page.locator('#close').boundingBox(),page.locator('.side-actions').boundingBox()])
        assert.ok(Math.abs(a.y+a.height/2-b.y-b.height/2)<3,'single header '+JSON.stringify([width,a,b,c,await page.locator('[data-dsb-caption]').count()]))
        assert.ok(c.x+c.width<=b.x,'no overlap '+width)
      }
      if(variant==='offline'){
        await button('连接图片服务').waitFor()
        assert.equal(await sources.count(),0)
        assert.equal(await page.locator('.quickdock').getByText(/Codex/).count(),0)
        await button('使用商品摄影提示词').click()
        await button('去设置').click()
        await page.locator('.settings-panel').waitFor()
        await page.keyboard.press('Escape')
      }else{
        await sources.waitFor()
        assert.equal(await sources.inputValue(),variant==='channel'?'channel':'local:amber')
        await button('使用商品摄影提示词').click()
        if(variant==='multiple'){
          await sources.selectOption('local:blue')
          await button('生成图片').click()
          await page.getByText('用本地订阅 blue 生成 1 张图').waitFor()
          await button('取消').click()
          available=false
          await button('生成设置').click()
          await button('重新检测').click()
          await page.locator('.account-line').filter({hasText:'blue'}).getByText('未连接').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('.settings-panel').waitFor({state:'hidden'})
          assert.equal(await sources.inputValue(),'local:blue')
          await button('去设置').waitFor()
          await sources.selectOption('local:amber')
          await button('生成图片').click()
          await page.getByText('用本地订阅 amber 生成 1 张图').waitFor()
          await button('取消').click()
        }
      }
      const old=await project.innerText()
      await project.click()
      const menu=page.locator('.project-popup')
      const [trigger,box]=await Promise.all([project.boundingBox(),menu.boundingBox()])
      assert.ok(box.y>=trigger.y+trigger.height && box.y-trigger.y-trigger.height<18 && box.x<=trigger.x)
      assert.equal(await page.locator('.workspace').getAttribute('data-inspector-open'),'false')
      await page.keyboard.press('Escape')
      await menu.waitFor({state:'hidden'})
      await project.click()
      await button('新建空白项目').click()
      await page.waitForFunction(name=>document.querySelector('[data-dsb-canvas]').shadowRoot.querySelector('.project-select').innerText!==name,old)
      await project.click()
      await menu.getByText(old,{exact:true}).click()
      await project.getByText(old,{exact:true}).waitFor()
      await button('画布详情').click()
      assert.equal(await button('画布详情').getAttribute('aria-expanded'),'true')
      await button('收起详情').click()
      assert.equal(gateway.observations.visits.length,0)
      await page.evaluate(()=>window.unmount())
      assert.equal(await page.locator('[data-dsb-caption]').count(),0)
      console.log('PASS desktop navigation, source and header',variant)
    }finally{await page.close();await server.close()}
  }
  assert.deepEqual(errors,[])
}finally{await browser.close()}
