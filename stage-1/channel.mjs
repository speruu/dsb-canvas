import { validVideoResolution } from './media-library.mjs'
import {familyOf} from './families.mjs'
import { cleanRecipe } from './media-library.mjs'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { revisionTier } from './image-revisions.mjs'
import { allowedRoute, imageField, imageProfile, cleanLimits, cleanEdit } from './capabilities.mjs'
import { validModelId } from './model.mjs'

const emptyModels = Object.freeze({ image: Object.freeze([]), video: Object.freeze([]), speech: Object.freeze([]) })
export const defaultConcurrency = 2
const disabled = state => ({ state, models: emptyModels, concurrency: defaultConcurrency, maxRunCny: null })
const kinds = ['image', 'video', 'speech']
const record = value => value && typeof value === 'object' && !Array.isArray(value)
export const fingerprint = value => createHash('sha256').update(value).digest('hex').slice(0, 32)

export function parseChannel(value) {
  if (!record(value)) return disabled('config_invalid')
  if (!Object.keys(value).length) return disabled('channel_missing')
  if (value.protocol !== 'compatible-v1' || typeof value.baseUrl !== 'string' ||
      typeof value.credentialEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.credentialEnv) ||
      !record(value.models) || Object.keys(value.models).some(kind => !kinds.includes(kind))) return disabled('config_invalid')
  let base
  try { base = new URL(value.baseUrl) } catch { return disabled('config_invalid') }
  const pathname = base.pathname.replace(/\/$/, '')
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash ||
      !(value.customBase===true ? /^(?:\/[A-Za-z0-9._~-]+)*$/.test(pathname) : /\/v(?:1(?:beta)?|2|3)$/.test(pathname))) return disabled('config_invalid')
  const imagePath = value.imagePath ?? 'images/generations'
  const imageFormat = value.imageFormat ?? 'standard'
  const concurrency = value.concurrency ?? defaultConcurrency
  const maxRunCny = value.maxRunCny ?? null
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16 ||
      (maxRunCny !== null && (!Number.isFinite(maxRunCny) || maxRunCny < 0 ||
        maxRunCny > Number.MAX_SAFE_INTEGER / 100 || !/^\d+(?:\.\d{1,2})?$/.test(String(maxRunCny)))))
    return disabled('config_invalid')
  if (!['standard', 'task-content'].includes(imageFormat) || typeof imagePath !== 'string' ||
      !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(imagePath)) return disabled('config_invalid')
  const models = {}
  for (const kind of kinds) {
    const entries = value.models[kind] ?? []
    if (!Array.isArray(entries) || entries.length > 100 || entries.some(entry => !record(entry) || !validModelId(entry.id) ||
        (entry.cnyPerUnit != null && (!Number.isFinite(entry.cnyPerUnit) || entry.cnyPerUnit < 0 || entry.cnyPerUnit > Number.MAX_SAFE_INTEGER / 15))))
      return disabled('config_invalid')
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) return disabled('config_invalid')
    models[kind] = entries.map(({ id, cnyPerUnit, endpoint, limits, edit, recipe, priceUnit, extraResolutions, rateTiers }) => {
      const family=familyOf(id)
      const migration=kind==='image'&&endpoint==='generateContent'&&/^[\w.-]+$/.test(id)&&['flash','pro','small','layered'].includes(family)&&pathname==='/v1'
        ?{type:'parts',path:'v1beta/models/{model}:generateContent',family,refs:family==='small'?3:14}:undefined
      const chosen=cleanRecipe(kind,recipe||migration)
      if(recipe&&!chosen)return {id,cnyPerUnit:null}
      const bounds=cleanLimits(kind,limits)
      const spec=kind==='image'&&endpoint==='images/generations'&&cleanEdit(edit)
      const units = kind==='video' ? ['second','minute','call','ceiling'] : kind==='image' ? ['image','call','ceiling'] : ['1k_chars','call']
      const extra = kind==='video' && Array.isArray(extraResolutions)
        ? [...new Set(extraResolutions.filter(validVideoResolution))].slice(0,16) : []
      const tiers = kind==='video' && priceUnit==='second' && record(rateTiers)
        ? Object.fromEntries(Object.entries(rateTiers).filter(([k,v])=>validVideoResolution(k)&&Number.isFinite(v)&&v>0&&v<=cnyPerUnit)) : {}
      return { id, ...(Object.keys(tiers).length?{rateTiers:tiers}:{}), ...(units.includes(priceUnit)?{priceUnit}:{}), ...(extra.length?{extraResolutions:extra}:{}), ...(chosen?{recipe:chosen}:{}), ...(kind==='image'&&endpoint===imageField&&revisionTier(id)?{field:imageProfile(revisionTier(id))}:{}), cnyPerUnit:cnyPerUnit??null,...(spec?{edit:spec}:{}), ...(bounds?{limits:bounds}:{}),
        ...(allowedRoute(kind,endpoint)&&(endpoint!==imageField||revisionTier(id))?{endpoint}:{}) }
    })
  }
  // A new connection can be saved before the first read-only model lookup.
  const baseUrl = base.origin + pathname
  return { state: 'configured', baseUrl, ...(value.customBase===true?{customBase:true}:{}), ...(value.allowUnknown===true?{allowUnknown:true}:{}), credentialEnv: value.credentialEnv, imagePath, imageFormat, models, concurrency, maxRunCny,
    channelId: fingerprint(baseUrl) }
}

export async function loadChannel(file) {
  try {
    return parseChannel(JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')))
  } catch (error) {
    return disabled(error.code === 'ENOENT' ? 'channel_missing' : 'config_invalid')
  }
}
