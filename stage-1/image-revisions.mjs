import {createHash} from 'node:crypto'

// Public revision fingerprints only. No user catalog, origin, pricing or credentials.
// Generation with inline references and model-specific size tiers.
// A revision also needs account-level text+image input, image output and a matching POST route.
const tiers=new Map([
  ['2eab73b02d2e7c6d635055a8f4aea70b21ef1b139021b0af57059bdc0b59bc53','pixels'],
  ['39758a6568b8f0d954aa398997d4f586c2a385e9fa92e6d157995de194f4f1ac','pixels'],
  ['591de615b96c76cff40aa5d2f1db2c8a1fd183d17281959743170adf085f8391','large'],
  ['27450593f12309e2f777500ec47c8a79e3a58aaf82afe108f299e88ef6894c54','high'],
  [
    "a0b33f09330b955e3595d565dd8b7a86b2cb54eb2e2f5f895ca23807444800ea",
    "flex"
  ],
  [
    "6545218d596d19e9975e47e3a91406de4c91dee423a7e7a428e39f7b2e6975b9",
    "flex"
  ],
  [
    "16fc52fc1871970fbf37c30b7bb2a56c5c22dcf5317d2cac2afd16560d5c99a1",
    "fixed"
  ]
])
const digest=id=>createHash('sha256').update(id.toLowerCase()).digest('hex')
export const revisionTier=id=>tiers.get(digest(id))

// Public multipart edits families. Only use with account-bound POST evidence.
// Unknown models may still supply their own complete schema.
const png={maxRefs:16,mask:false,inlinePng:true}
const masked={maxRefs:16,mask:true}
const edits=new Map([
  ['e16e6bf7dbbfd7f4f856815b0319145f59e32d7122f87e28219adfcbd179f350',png],
  ['e5f64e6fa77562bb9de2ab0234f7c5518a5d73d950b5865ddcb3b93323e22762',png],
  ['a93b6dbd522e11dbac8eefc326408428b5bfa6339f13b1e7a944fb6ea5d5ec4d',{maxRefs:10,mask:false}],
  ['2e02161d2494e3384ff7578cc8e1f88ad94bb2499418eaf45971a854d763bdca',masked],
  ['9ba2827204791ed85334d9169cfdc7568e85f54747d31d3132d798d7dabc231b',masked],
  ['54a6b8550bab9c4dd2950848a9f2262f6bef4ed3bec2c8056fb2efceff46e276',masked],
  ['033fed5b2016e697e68bd5c6c1081ad36fe73d89b0937f86312ea1a65a5cb4b9',masked],
  ['525c8a572fc5e6a1587449dac6b83a31ab0fbca05d1f8986bc9d25a4ec12d6ee',masked]
])
export const editProfile=id=>edits.get(digest(id))
