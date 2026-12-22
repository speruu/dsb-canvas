// 创作起点模板：只构造原生节点片段（newNode / fitParams 同一套契约）。
// kits.count 是 buildKit 生成的节点总数，UI 按节点数显示，不再表示分支数。
// 不导入素材、不创建 creation、不提交也不自动执行，费用仍由用户逐次确认。
import { newNode } from './model.mjs'
import { fitParams } from './capabilities.mjs'
import { uniqueId } from './compat.mjs'

const TEXT_LIMIT = 4000
const TITLE_LIMIT = 100
const X0 = 40
const Y0 = 40
const DX = 310
const DY = 230
const at = (column, row) => ({ x: X0 + column * DX, y: Y0 + row * DY })
const clamp = (value, limit = TEXT_LIMIT) => value.length > limit ? value.slice(0, limit) : value
const trim = value => typeof value === 'string' ? value.trim() : ''

export const kits = [
  {
    id: 'product',
    title: '商品三图套装',
    description: '同一份商品描述派生主图、场景图、细节图三路，各自出图、各自命名，适合电商上新首屏。',
    category: '电商',
    example: '一只白色陶瓷马克杯，杯身磨砂釉面，杯柄在右，容量 350 毫升。',
    kind: 'image',
    count: 9,
  },
  {
    id: 'product-film',
    title: '商品短片分镜',
    description: '两个镜头各自生成首帧，再用首帧驱动视频，保留独立成片名，便于分开重做。',
    category: '电商',
    example: '一只白色陶瓷马克杯放在浅色石材台面上，晨光侧照，热气轻升。',
    kind: 'video',
    count: 8,
  },
  {
    id: 'series',
    title: '统一视觉系列',
    description: '同一描述与同一风格派生三张同基调画面，只改变机位与构图，适合系列物料。',
    category: '品牌',
    example: '一只磨砂玻璃香薰蜡烛杯，浅米色蜡面，细窄木质盖。',
    kind: 'image',
    count: 9,
  },
  {
    id: 'editorial',
    title: '社媒图文与配音',
    description: '一条文案同时产出配图与旁白配音，两条链路各自命名，先模拟再决定是否付费。',
    category: '通用',
    example: '胡桃木与哑光金属拼接的桌面收纳托盘，放在玄关收纳钥匙与手表。',
    kind: 'image',
    count: 6,
  },
  {
    id: 'texture',
    title: '无缝贴图与高度图',
    description: '同一材质描述产出可平铺彩色贴图与灰度高度图，供三维或排版复用。',
    category: '通用',
    example: '浅橡木直纹，纹理细密，色差轻微，表面无大面积结疤。',
    kind: 'image',
    count: 6,
  },
]

const builders = {
  product({ kit, text, add, wire }) {
    const roles = [
      ['主图', '主图：纯白背景，三分之四正面角度，完整呈现轮廓，主体居中约占画面 85%，无道具、无附加文字。'],
      ['场景', '场景图：浅色石材台面，柔和窗光从左侧进入，右侧留白，真实接触阴影，产品结构与比例保持不变。'],
      ['细节', '细节图：近距离特写材质与工艺，均匀漫射光，背景干净，不改颜色、不加文字。'],
    ]
    roles.forEach(([name, role], row) => {
      const source = add('text', 0, row, `${name}文案`, { text: text(role) })
      const image = add('image', 1, row, `${name}生成`, { count: 1 })
      const output = add('output', 2, row, `${name}成品`, { label: `${kit.title} · ${name}` })
      wire(source, 'text', image, 'prompt')
      wire(image, 'image', output, 'media')
    })
  },

  'product-film'({ kit, text, add, wire }) {
    const shots = [
      ['镜头一', '镜头一：正面特写缓慢推近，晨光侧照，热气轻轻上升，主体稳定不形变。'],
      ['镜头二', '镜头二：从产品侧面横移，环境轻微虚化，收在整体轮廓，光线与色温保持一致。'],
    ]
    shots.forEach(([name, role], row) => {
      const script = add('text', 0, row, `${name}分镜`, { text: text(role) })
      const still = add('image', 1, row, `${name}首帧`, { count: 1 })
      const video = add('video', 2, row, `${name}生成`, { duration: 6, resolution: '720p', aspectRatio: '16:9' })
      const output = add('output', 3, row, `${name}成片`, { label: `${kit.title} · ${name}` })
      wire(script, 'text', still, 'prompt')
      wire(script, 'text', video, 'prompt')
      wire(still, 'image', video, 'reference')
      wire(video, 'video', output, 'media')
    })
  },

  series({ kit, text, add, wire }) {
    const roles = [
      ['系列一', '画面一：正面平视，主体居中，留白均衡。'],
      ['系列二', '画面二：45 度侧视，构图偏右，背景更简洁。'],
      ['系列三', '画面三：局部特写，突出材质纹理与边缘细节。'],
    ]
    roles.forEach(([name, role], row) => {
      const source = add('text', 0, row, `${name}文案`, {
        text: text(`${role}同系列保持同一光线方向、同一色温与同一背景色阶，只改变机位。`),
      })
      const image = add('image', 1, row, `${name}画面`, { count: 1 })
      const output = add('output', 2, row, `${name}成品`, { label: `${kit.title} · ${name}` })
      wire(source, 'text', image, 'prompt')
      wire(image, 'image', output, 'media')
    })
  },

  editorial({ kit, text, add, wire }) {
    const copy = add('text', 0, 0, '图文文案', {
      text: text('配图文案：一句主标题加两句短说明，写清卖点与使用场景，不使用夸张承诺。'),
    })
    const image = add('image', 1, 0, '配图生成', { count: 1 })
    const picture = add('output', 2, 0, '图文成品', { label: `${kit.title} · 配图` })
    wire(copy, 'text', image, 'prompt')
    wire(image, 'image', picture, 'media')

    const voice = add('text', 0, 1, '配音文案', {
      text: text('旁白：不超过三句，语速平缓，先说明使用场景，再落到产品本身。'),
    })
    const speech = add('speech', 1, 1, '配音生成', { voice: 'demo-female', format: 'mp3' })
    const audio = add('output', 2, 1, '配音成品', { label: `${kit.title} · 配音` })
    wire(voice, 'text', speech, 'text')
    wire(speech, 'audio', audio, 'media')
  },

  texture({ kit, text, add, wire }) {
    const maps = [
      ['无缝贴图', '输出可平铺的彩色贴图，四边连续，避免明显重复斑块与高光。'],
      ['高度图', '输出纯灰度高度图，凸处浅、凹处深，四边可衔接，去掉颜色、光照与投影。'],
    ]
    maps.forEach(([name, role], row) => {
      const source = add('text', 0, row, `${name}描述`, { text: text(role) })
      const image = add('image', 1, row, `${name}生成`, { count: 1 })
      const output = add('output', 2, row, `${name}成品`, { label: `${kit.title} · ${name}` })
      wire(source, 'text', image, 'prompt')
      wire(image, 'image', output, 'media')
    })
  },
}

// 只返回原生片段 { nodes, edges }，调用方决定是否并入当前图并保存。
export function buildKit({ id, brief, style, models } = {}) {
  const kit = kits.find(item => item.id === id)
  if (!kit) throw new Error(`未知的创作起点：${String(id)}`)
  if (brief !== undefined && brief !== null && typeof brief !== 'string') throw new TypeError('简报必须是文本')
  if (style !== undefined && style !== null && typeof style !== 'string') throw new TypeError('风格必须是文本')

  const base = trim(brief) || kit.example
  const tone = trim(style)
  const toneLine = tone ? `统一风格：${tone}` : ''
  const text = role => clamp([base, role, toneLine].filter(Boolean).join('\n'))

  const nodes = []
  const edges = []
  const add = (kind, column, row, title, params = {}) => {
    const node = newNode(kind, at(column, row))
    node.title = clamp(title, TITLE_LIMIT)
    node.params = { ...node.params, ...params }
    nodes.push(node)
    return node
  }
  const wire = (from, port, to, input) => edges.push({
    id: uniqueId(),
    source: { nodeId: from.id, portId: port },
    target: { nodeId: to.id, portId: input },
  })

  builders[kit.id]({ kit, text, add, wire })

  const modelsOf = kind => Array.isArray(models?.[kind]) ? models[kind] : []
  for (const node of nodes) {
    if (node.kind !== 'image' && node.kind !== 'video') continue
    const hasReference = edges.some(edge => edge.target.nodeId === node.id &&
      (edge.target.portId === 'reference' || edge.target.portId === 'mask'))
    node.params = fitParams(node.kind, modelsOf(node.kind)[0], node.params, hasReference)
  }
  return { nodes, edges }
}
