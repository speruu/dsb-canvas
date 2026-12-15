import assert from 'node:assert/strict'
import {access,readFile,writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {dataRoot,sampleImage} from './fixtures.mjs'
import {createProjectCatalog} from './store.mjs'
import {startDevServer} from './dev.mjs'
import {chromium} from 'playwright-core'

const root=await dataRoot(),cat=createProjectCatalog(root)
const original=await cat.open()
await original.store.importFile('sample.png',await sampleImage())
await writeFile(join(root,'studio-draft.json'),'{}')
await mkdir(join(root,'exports'))
for(const path of ['config.local.json','exports/keep.txt'])await writeFile(join(root,path),'{}')
const add=async()=> (await cat.change({action:'new'})).project
const a=await add(),b=await add()
await a.store.importFile('test.png',await sampleImage())
const trash=projectKey=>cat.change({action:'trash',projectKey})
const remove=(targets,confirmed=true,action='purge')=>cat.change({action,targets,confirmed})
await assert.rejects(remove([b.key]),{status:409})
await trash('default');await trash(a.key)
await assert.rejects(remove([a.key],false),{status:409})
await assert.rejects(remove([a.key],true,'emptyTrash'),{status:409})
await assert.rejects(remove(['../outside']),{status:409})
await assert.rejects(remove([a.key,a.key],true,'emptyTrash'),{status:409})
await access(join(a.folder,'document.json'))
await remove([a.key])
await assert.rejects(access(a.folder),{code:'ENOENT'})
await assert.rejects(cat.change({action:'restore',projectKey:a.key}),{status:404})
const c=await add()
await trash(c.key)
await remove([c.key,'default'],true,'emptyTrash')
const reopened=await createProjectCatalog(root).open()
assert.equal(reopened.key,b.key)
assert.equal(reopened.recycled.length,0)
assert.equal(reopened.projects[0].name,'项目 3')
for(const path of ['config.local.json','exports/keep.txt'])assert.equal(await readFile(join(root,path),'utf8'),'{}')
for(const path of ['document.json','studio-draft.json','blobs'])await assert.rejects(access(join(root,path)),{code:'ENOENT'})
await access(join(b.folder,'document.json'))
console.log('PASS purge, stale list, active project, restart, shared root, exports and config')

const tmp=await dataRoot(),catalog=createProjectCatalog(tmp)
const test=(await catalog.change({action:'new'})).project
await catalog.change({action:'trash',projectKey:'default'})
const next=(await catalog.change({action:'new'})).project
await catalog.change({action:'trash',projectKey:test.key})
const server=await startDevServer({port:0,dataRoot:tmp,configFile:join(tmp,'config.local.json'),local:[]})
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const page=await browser.newPage()
  page.setDefaultTimeout(5500)
  const click=name=>page.getByRole('button',{name,exact:true}).click()
  const recycle=async count=>{await page.locator('.project-select').click();await click('回收站 '+count)}
  await page.goto(server.url)
  await recycle(2)
  await click('彻底删除 项目 2')
  await click('取消')
  await access(join(test.folder,'document.json'))
  await click('彻底删除 项目 2')
  await click('确认彻底删除')
  await page.getByText('项目已彻底删除',{exact:true}).waitFor()
  await recycle(1)
  await click('清空回收站')
  await click('确认清空')
  await page.getByText('回收站已清空',{exact:true}).waitFor()
  await recycle(0)
  await page.getByText('回收站为空',{exact:true}).waitFor()
  await access(join(next.folder,'document.json'))
  console.log('PASS bin confirmation, cancel, single and all via UI')
}finally{await browser.close();await server.close()}
