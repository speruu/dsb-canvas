// Public reference rates only. Never apply channel or group multipliers.
const units = new Map()
for (const [unit, names] of Object.entries({
  image: ['image', 'images', '张', '每张'],
  second: ['second', 'seconds', 'sec', 's', '秒', '每秒'],
  call: ['call', 'request', '次', '每次'],
  minute: ['minute', 'minutes', 'min', '分钟', '每分钟'],
  '1k_chars': ['1k_chars', '1k_characters', '1000_chars', '1000_characters', '千字符', '每千字符']
})) for (const name of names) units.set(name, unit)

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const own = (obj, key) => Object.hasOwn(obj, key)
const label = x => typeof x === 'string' && x.length <= 40 ? x.trim().toLowerCase() : ''
const unitOf = x => units.get(label(x).replace(/^per[ _]/, '').replaceAll(' ', '_'))
const currencyOf = x => {
  const code = label(x)
  if (code === 'rmb' || code === 'cny' || code === '人民币') return 'CNY'
  if (code === 'usd') return 'USD'
}

function amount(value) {
  if (typeof value === 'string' && value.length <= 32 && /^\d+(?:\.\d+)?$/.test(value.trim()))
    value = Number(value)
  return Number.isFinite(value) && value > 0 && value <= 1e6 ? value : undefined
}

const ids = ['id', 'model', 'model_id', 'modelId', 'model_name']
const containers = ['data', 'models', 'pricing', 'prices']
const currencies = ['currency', 'currency_code', 'price_currency', 'priceCurrency']
const billing = ['unit', 'price_unit', 'billing_unit', 'priceUnit', 'billingUnit', 'per']
const prices = ['rate', 'amount', 'price', 'unit_price', 'unitPrice', 'model_price']
const variable = /dynamic|^resolution$|^duration$|graduated|volume_?pricing|tier|range|variant|token|slab|ladder|prices|rates|price_?(list|by|table)|(?:min|max|base|starting|input|output|discount|group|resolution)_?(?:price|rate)/i

function zero(value) {
  return value === 0 || (typeof value === 'string' && value.length <= 32 && /^0+(\.0+)?$/.test(value))
}

// A malformed declaration vetoes the whole row, even alongside a valid field.
function quote(row, parents) {
  const layers = [...parents, row]
  for (const key of ['pricing', 'price']) {
    if (own(row, key) && record(row[key])) layers.push(row[key])
    else if (key === 'pricing' && own(row, key)) return null
  }
  const values = new Map()
  function put(key, value) {
    if (value === undefined || (values.has(key) && values.get(key) !== value)) return false
    values.set(key, value)
    return true
  }
  function add(value, unit, currency) {
    return put('rate', amount(value)) && (!unit || put('unit', unit)) &&
      (!currency || put('currency', currency))
  }
  for (const layer of layers) {
    const parent = parents.includes(layer)
    if (layer !== row && !parent && ids.some(k => own(layer,k))) return null
    if (layer !== row && own(layer,'kind') && layer.kind !== row.kind) return null
    const keys = Object.keys(layer)
    if (keys.length > 128) return null
    for (const key of keys) {
      const value = layer[key]
      if (key.length > 80 || (variable.test(key) && !(parent && containers.includes(key)))) return null
      if (currencies.includes(key)) {
        if (!put('currency', currencyOf(value))) return null
      } else if (billing.includes(key)) {
        if (!put('unit', unitOf(value))) return null
      } else if (key === 'quota_type') {
        if ((value !== 1 && value !== '1') || !own(layer, 'model_price') ||
            !put('unit', 'call') || !put('currency', 'USD')) return null
      } else if (prices.includes(key)) {
        if (parent) return null
        if (key === 'price' && layer === row && record(value)) continue
        if (!add(value)) return null
      } else if (!parent) {
        if (layer === row.pricing && ['prompt', 'completion', 'request'].includes(key) &&
            own(layer, 'image') && zero(value)) continue
        if (['prompt', 'completion'].includes(key) || (layer === row && units.has(key))) return null
        const match = /^(?:price|rate|cny|usd)_per_(.+)$/.exec(key)
        if (match) {
          const unit = units.get(match[1])
          if (!unit || !add(value, unit, currencyOf(key.split('_')[0]))) return null
        } else if (layer === row.pricing && units.has(key)) {
          // OpenRouter reports pricing.image in USD unless explicitly denominated.
          if (!add(value, units.get(key))) return null
        } else if (/^(?:price|rate)_per|^(?:price|rate)_?(?:type|mode)|^pricing_?(?:type|mode)|^unit_?type/i.test(key)) {
          return null
        }
      }
    }
  }
  if (!values.has('currency') && own(row, 'pricing') && record(row.pricing) && own(row.pricing, 'image'))
    values.set('currency', 'USD')
  return values.size === 3 ? Object.fromEntries(values) : null
}

export function priceOffers(payload, models) {
  if (!Array.isArray(models) || models.length > 10000) return []
  const wanted = new Map()
  for (const model of models) {
    const { id, kind } = model ?? {}
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(id) ||
        !['image', 'video', 'speech'].includes(kind)) continue
    if (!wanted.has(id)) wanted.set(id, new Set())
    wanted.get(id).add(kind)
  }
  const found = new Map()
  function read(row, parents, key) {
    const names = record(row) ? ids.filter(k => own(row, k) &&
      !(k === 'id' && Number.isSafeInteger(row.id) && own(row,'model_name'))).map(k => row[k]) : []
    if (key !== undefined) names.push(key)
    for (const id of new Set(names)) {
      if (!wanted.has(id)) continue
      const next = record(row) && names.every(name => name === id) ? quote(row, parents) : null
      for (const kind of wanted.get(id)) {
        if (record(row) && own(row,'kind') && row.kind !== kind) continue
        const pair = kind + ':' + id
        const prev = found.get(pair)
        if (prev === undefined) found.set(pair, next)
        else if (!next || !prev || prev.rate !== next.rate || prev.unit !== next.unit ||
                 prev.currency !== next.currency) found.set(pair, null)
      }
    }
  }

  // Reject oversized catalogs as a whole. A truncated tail could contain conflicts.
  let remaining = 10000
  function visit(node, parents) {
    if (Array.isArray(node)) {
      if ((remaining -= node.length) < 0) return false
      for (const row of node) read(row, parents)
      return true
    }
    if (!record(node) || parents.length > 3) return false
    if (ids.some(k => own(node, k) && typeof node[k] === 'string')) {
      read(node, parents)
      return true
    }
    const nested = containers.filter(k => own(node, k))
    if (nested.length && Object.keys(node).length > 128) return false
    if (nested.length) return nested.every(k => visit(node[k], [...parents, node]))
    const keys = Object.keys(node)
    if (keys.some(k => !wanted.has(k) && (currencies.includes(k) || billing.includes(k) || variable.test(k)))) return false
    if ((remaining -= keys.length) < 0) return false
    for (const key of keys) if (wanted.has(key)) read(node[key], parents, key)
    return true
  }
  if (!visit(payload, [])) return []
  const result = []
  for (const [id, kinds] of wanted) {
    for (const kind of kinds) {
      const offer = found.get(kind + ':' + id)
      if (!offer) continue
      const unit = offer.unit
      if (unit === 'call' || (kind === 'image' && unit === 'image') ||
          (kind === 'video' && ['second', 'minute'].includes(unit)) ||
          (kind === 'speech' && unit === '1k_chars')) result.push({ id, kind, ...offer })
    }
  }
  return result
}

// Root-relative only. No encoded separators, traversal, query, fragment or authority.
export function validPublicPath(path) {
  return typeof path === 'string' && path.length <= 200 &&
    /^(?:\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*){1,12}\/?$/.test(path)
}

function csvRows(text) {
  const fail = () => { throw new Error('请检查 CSV 表头、引号和每行列数。') }
  const cell = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n?|\n|$)/y
  const rows = []
  let header, fields = []
  while (cell.lastIndex < text.length) {
    const match = cell.exec(text)
    if (!match || fields.length >= 128) fail()
    fields.push(match[1] === undefined ? match[2] : match[1].replaceAll('""','"'))
    if (match[3] === ',' && cell.lastIndex < text.length) {
      continue
    }
    if (match[3] === ',') fields.push('')
    if (!header) {
      header = fields.map(k => k.trim())
      if (!header.some(k => ids.includes(k)) || header.some(k => !k || k.length > 80) ||
          new Set(header.map(k => k.toLowerCase())).size !== header.length) fail()
    } else if (fields.length !== 1 || fields[0] !== '') {
      if (fields.length !== header.length || rows.length >= 10000) fail()
      rows.push(Object.fromEntries(header.map((k,i) => [k,fields[i]])))
    }
    fields = []
  }
  if (!rows.length) fail()
  return rows
}

export function parsePriceTable(text, models) {
  if (typeof text !== 'string' || text.length > 4*1024*1024)
    throw new Error('价表过大或格式无效。')
  text = text.trimStart()
  if (!text) throw new Error('请粘贴 JSON 或 CSV 价表。')
  let data
  if (text.startsWith('[') || text.startsWith('{')) {
    try { data = JSON.parse(text) }
    catch { throw new Error('JSON 格式有误，请检查引号和逗号。') }
  } else data = csvRows(text)
  return priceOffers(data, models)
}
