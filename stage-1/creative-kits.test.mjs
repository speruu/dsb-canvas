import assert from 'node:assert/strict'
import { kits, buildKit } from './creative-kits.mjs'
import { checkStructure, contracts, uuid } from './model.mjs'

// 这些片段只做本地构造，版本表为空即可校验结构。
const versions = []
const asGraph = ({ nodes, edges }) => ({ nodes, edges })

assert.ok(Array.isArray(kits) && kits.length >= 4, '至少四种实用模板')
assert.equal(kits[0].id, 'product', '首项必须是商品三图套装')

const declared = new Set()
for (const kit of kits) {
  for (const key of ['id', 'title', 'description', 'category', 'example', 'kind', 'count']) {
    assert.notEqual(kit[key], undefined, `${kit.id} 缺少 ${key}`)
  }
  assert.ok(!declared.has(kit.id), '模板 id 不应重复')
  declared.add(kit.id)
  assert.ok(['image', 'video'].includes(kit.kind), `${kit.id} 的输出种类应受支持`)
  assert.ok(Number.isInteger(kit.count) && kit.count >= 1, `${kit.id} 的 count 应为正整数`)
  assert.ok(kit.title.length <= 100 && kit.description.length > 0 && kit.example.length > 0)
}

for (const kit of kits) {
  const built = buildKit({ id: kit.id })
  assert.equal(checkStructure(asGraph(built), versions), null, `${kit.id} 应能通过现有结构校验`)
  assert.ok(built.nodes.length > 2, `${kit.id} 应为多节点模板`)
  assert.ok(built.edges.length > 0, `${kit.id} 应带连线`)

  const nodeIds = built.nodes.map(node => node.id)
  const edgeIds = built.edges.map(edge => edge.id)
  assert.equal(new Set(nodeIds).size, nodeIds.length, `${kit.id} 节点 id 应唯一`)
  assert.equal(new Set(edgeIds).size, edgeIds.length, `${kit.id} 连线 id 应唯一`)
  assert.ok([...nodeIds, ...edgeIds].every(uuid), `${kit.id} id 应为 uuid`)

  const spots = new Set(built.nodes.map(node => `${node.position.x},${node.position.y}`))
  assert.equal(spots.size, built.nodes.length, `${kit.id} 节点位置不应重叠`)
  for (const first of built.nodes) {
    for (const second of built.nodes) {
      if (first.id >= second.id) continue
      const dx = Math.abs(first.position.x - second.position.x)
      const dy = Math.abs(first.position.y - second.position.y)
      assert.ok(dx >= 230 || dy >= 200, `${kit.id} 节点间距过近`)
    }
  }

  const outputs = built.nodes.filter(node => node.kind === 'output')
  assert.ok(outputs.length >= 1, `${kit.id} 应有成品节点`)
  assert.equal(new Set(outputs.map(node => node.params.label)).size, outputs.length, `${kit.id} 输出名应相互区分`)
  assert.equal(kit.count, built.nodes.length, `${kit.id} 的 count 应等于节点总数`)

  const texts = built.nodes.filter(node => node.kind === 'text')
  assert.ok(texts.length >= 1, `${kit.id} 应有可编辑文案`)
  for (const node of built.nodes) {
    assert.ok(!['import', 'group'].includes(node.kind), `${kit.id} 不应创建导入或编组节点`)
    assert.equal(node.creation, undefined, `${kit.id} 不应写入创作条或自动提交`)
    assert.equal(node.batchIds, undefined, `${kit.id} 不应展开批量`)
    assert.ok(node.title.trim() && node.title.length <= 100)
    if (node.kind === 'text') {
      assert.ok(node.params.text.trim(), `${kit.id} 文案不应为空`)
      assert.ok(node.params.text.length <= 4000, `${kit.id} 文案不应超过 4000 字符`)
    }
    assert.equal(contracts[node.kind].validate(node.params, versions), null, `${kit.id} 的 ${node.kind} 参数应通过现有校验`)
  }
}

// 未配置模型时也要能构图：空对象与缺省两种都按模拟能力回落。
for (const kit of kits) {
  for (const models of [{}, undefined]) {
    const built = buildKit({ id: kit.id, models })
    assert.equal(checkStructure(asGraph(built), versions), null, `${kit.id} 在未配置模型时应能构图`)
    assert.equal(kit.count, built.nodes.length, `${kit.id} 的 count 在未配置模型时也应等于节点总数`)
  }
}

// 可见的简报与风格必须真实进入每条可编辑文案。
for (const kit of kits) {
  const injected = buildKit({ id: kit.id, brief: '可见简报内容', style: '可见风格' })
  const texts = injected.nodes.filter(node => node.kind === 'text')
  assert.ok(texts.length >= 1, `${kit.id} 应有可编辑文案`)
  for (const node of texts) {
    assert.ok(node.params.text.includes('可见简报内容'), `${kit.id} 简报应进入提示`)
    assert.ok(node.params.text.includes('统一风格：可见风格'), `${kit.id} 风格应进入提示`)
  }
  assert.equal(checkStructure(asGraph(injected), versions), null, `${kit.id} 注入后仍应通过校验`)
}

const brief = '测试商品：黑色磨砂保温杯，容量 500 毫升'
const product = buildKit({ id: 'product', brief })
const productTexts = product.nodes.filter(node => node.kind === 'text')
assert.equal(productTexts.length, 3, '商品三图应有三份文案')
for (const node of productTexts) assert.ok(node.params.text.startsWith(brief), '三路应共用同一份商品描述')
assert.equal(product.nodes.filter(node => node.kind === 'image').length, 3, '主图、场景、细节三路')
assert.equal(new Set(product.nodes.filter(node => node.kind === 'output').map(node => node.params.label)).size, 3)

const fallback = buildKit({ id: 'product', brief: '   ' })
for (const node of fallback.nodes.filter(item => item.kind === 'text')) {
  assert.ok(node.params.text.includes(kits[0].example), '空简报应回落到示例')
}

const styled = buildKit({ id: 'product', brief: '一只杯子', style: '冷灰极简' })
for (const node of styled.nodes.filter(item => item.kind === 'text')) {
  assert.ok(node.params.text.includes('统一风格：冷灰极简'), '非空风格应注入文案')
}
const unstyled = buildKit({ id: 'product', brief: '一只杯子', style: '  ' })
for (const node of unstyled.nodes.filter(item => item.kind === 'text')) {
  assert.ok(!node.params.text.includes('统一风格'), '空风格不应注入')
}

const long = buildKit({ id: 'series', brief: '长'.repeat(5000), style: '极简' })
for (const node of long.nodes.filter(item => item.kind === 'text')) {
  assert.ok(node.params.text.length <= 4000, '超长简报应截断到 4000 字符')
}
assert.equal(checkStructure(asGraph(long), versions), null, '截断后仍应通过校验')

assert.equal(checkStructure(asGraph(buildKit({ id: 'product', models: {} })), versions), null, '空模型应回落到模拟')
assert.equal(checkStructure(asGraph(buildKit({ id: 'product', models: undefined })), versions), null, '缺省模型应可用')
const fitted = buildKit({ id: 'series', models: { image: [{ id: 'demo-image', limits: { size: ['1536x1024'], count: [1] } }] } })
assert.ok(fitted.nodes.filter(node => node.kind === 'image').every(node => node.params.size === '1536x1024'), '应按模型限位适配参数')
assert.equal(checkStructure(asGraph(fitted), versions), null, '适配后仍应通过校验')

const film = buildKit({ id: 'product-film' })
assert.ok(film.edges.some(edge => {
  const from = film.nodes.find(node => node.id === edge.source.nodeId)
  const to = film.nodes.find(node => node.id === edge.target.nodeId)
  return from.kind === 'image' && to.kind === 'video' && edge.target.portId === 'reference'
}), '分镜应由首帧驱动视频')

const editorial = buildKit({ id: 'editorial' })
assert.ok(editorial.edges.some(edge => {
  const to = editorial.nodes.find(node => node.id === edge.target.nodeId)
  return to.kind === 'speech' && edge.target.portId === 'text'
}), '配音应接在文本后面')

const first = buildKit({ id: 'product' })
const second = buildKit({ id: 'product' })
const every = new Set([...first.nodes, ...first.edges, ...second.nodes, ...second.edges].map(item => item.id))
assert.equal(every.size, first.nodes.length + first.edges.length + second.nodes.length + second.edges.length, '两次构建的 id 不应重复')

assert.throws(() => buildKit({ id: 'missing' }), /未知的创作起点/)
assert.throws(() => buildKit({ id: 'product', brief: 42 }), /简报必须是文本/)
assert.throws(() => buildKit({ id: 'product', style: {} }), /风格必须是文本/)

const left = buildKit({ id: 'product' })
const right = buildKit({ id: 'editorial' })
const merged = { nodes: [...left.nodes, ...right.nodes], edges: [...left.edges, ...right.edges] }
assert.equal(checkStructure(merged, versions), null, '多个模板应能并入同一张图')

console.log(`PASS creative kits: ${kits.length} 个模板，${kits.map(kit => `${kit.id}(${kit.count})`).join(' ')}`)
console.log('PASS 商品三图共用描述、空简报回落、空风格不注入、超长截断、空模型、模型限位与 id 唯一')
