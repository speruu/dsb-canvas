import {revisionTier,editProfile} from './image-revisions.mjs'
import {cleanRecipe} from './media-library.mjs'
import {createHash} from 'node:crypto'
// Public revision fingerprints are suggestions only. Output and protocol evidence are separate.
const families=new Map([
  ['2a43c50c6e1571c7d59d09d31cc95fbcdebb42e5a9297cb18eb92eb80922dfec','layered'],
  ['ddfeb55414e4fd4af6e7f4be4989994b0de227801e7cbcb599736c999f0c887a','layered'],
  ['e386154c4ac2d1c8fc489533518d9ba35ae0c620941da2dc4246f17a4cd8d9dc','layered'],
  ['8b885602522aa38ee165f7fe0d7b2c25267351723ad625be75602e45b613f589','layered'],
  ['d1621cc30c8cbd9649f8b4bfb55523c8e2640638312b104b83760e6aa56d2884','pro'],
  ['7afd33153e56c2fdce202b968ae3fd4bc4ce14b97316e2b05e61e8df6b63c2a3','pro'],
  ['33aa9999f57aa999434ea223730ab8ad381bc3c2d7cc6d0fdcec50e0743c670c','pro'],
  ['9eeeb48e860a4b4a13b5a794e87032509019413971a291f9256e57a5ae506d1f','flash'],
  ['0bb323113f65fab5cd4d4596a37e625758e314cb190444d377bfb6f416ff46a3','flash'],
  ['15d851fa639e9d4015f24f6bd2fea70961498fbc18f866063c4f4a5147d979a2','flash'],
  ['a96524373c7fa40c55df037859c0ab99c3c49c181311ad655b44fa7789be5f96','small'],
  ['3fc6ce30d9ea3ac7c6e21ef3ea81cb60c39bbaecad9181c02f0cd7e3aef85cbb','small'],
  ['064403eb39f24142bc37d85a0b31dda0732b33b3a44e776ba3ade5e4fd206cdb','small'],
  ['1767655b11059f0aaf66e7556ca268d007d6d1be316be132644b768fb03a78a7','small'],
  ['68199b4ce3134fb82a657cac986374a42c443242526c2af96e5b14494e0b4bac','mask'],
  ['54a6b8550bab9c4dd2950848a9f2262f6bef4ed3bec2c8056fb2efceff46e276','mask'],
  ['2e02161d2494e3384ff7578cc8e1f88ad94bb2499418eaf45971a854d763bdca','mask'],
  ['9ba2827204791ed85334d9169cfdc7568e85f54747d31d3132d798d7dabc231b','mask'],
  ['033fed5b2016e697e68bd5c6c1081ad36fe73d89b0937f86312ea1a65a5cb4b9','mask'],
  ['525c8a572fc5e6a1587449dac6b83a31ab0fbca05d1f8986bc9d25a4ec12d6ee','mask'],
  ['434e9cdac751c74d5cefecd85474bf676dc182de60a683ce4909e98ddc8238a9','movie'],
  ['1285de2ece32d91cd6ecd2cc7c68949da678ca55c49e7e9523308d3bd86a7f6d','movie'],
  ['e1248812dbc4c4c4ceb1ca59975899d93e95ef2ab5661a8b406e66b2f21c9d7e','frames'],
  ['768d1d412a622f216092dab9e28c0779b6d4a75a08a91af174f2e0658f0fe434','frames'],
  ['b03513f07e208e32e8964422e15a3956b6705a35cd090ba239aac93402da9665','frames'],
  ['9289e391b4a13bad6425f1bac60c7579644371eb2ce3a3ec505fc713b90a9f77','frames'],
  ['0149b76c0721ec7b113cf5f0c7f1f2e1c5765c0fdb20e197ec47c445c5e82bb8','frames'],
  ['239bce31686b528fa403a3b0f6a3290ce6c827006f8640902387b1b013da5f18','short'],
  ['bfb56521dbd4b87635d88bfbc1b4b42084e19cd8236bbc51966af70736f52c14','short'],
  ['68b06c05dc5ff8cf7638c2f71faa2988f9ec6221c97238bfa564acfad4bb9a9e','short'],
  ['a963406094db13c2c22fc06c95cd2b4faaee8f8716bdb57bc5d2c72a1d0e05a7','short'],
  ['f33d8e4001ba40980646ac47da3778164d5df23783e3ca052d36c071b1a8842d','voice'],
  ['80aec36e00558e17d5d4d62364608528fd43d5b06c0b63fe4b38b332f85e2331','voice'],
  ['e5f8d8c34b29cdf7f9a7784b646c5f474a51d520bedfb055c3707e7e6a2b8712','eleven'],
  ['86e48d778aba25b320c14db1ba2424ac3a2f81409822065ff2be6c981f68857a','eleven'],
  ['1a66c8e630582d786179c55d985c83f685f1c3c8ccfd893b27e562b77e751e3f','eleven'],
  ['5180ac248203ef6982b80f85c9c585a56e4f61bb9e9adb0901421b1b55a784d8','narrate'],
])
export function familyOf(id){
  const key=id.toLowerCase().split('/').pop()
  return families.get(createHash('sha256').update(key).digest('hex'))
}

// A hint never enables a model. Aliases require explicit selection and save.
export function hint(kind,id){
  const key=id.toLowerCase().split('/').pop().replace(/(?:[-_.](?:vip|preview|latest|priority|official|relay|fastlane|hd))+$/i,'')
  const family=familyOf(id)||familyOf(key)
  const profile=editProfile(id)||editProfile(key)
  const tier=revisionTier(id)||revisionTier(key)
  let mapping
  if(kind==='image'){
    if(profile)mapping={type:'files',refs:profile.maxRefs,disableMask:!profile.mask}
    else if(tier)mapping={type:tier==='pixels'?'array':'inline'}
    else if(['flash','pro','small','layered'].includes(family))mapping={type:'parts',refs:family==='small'?3:14}
    else if(family==='mask')mapping={type:'files'}
  }else if(kind==='video'){
    if(family==='movie')mapping={type:'seconds'}
    if(family==='short')mapping={type:'clips'}
    if(family==='frames')mapping={type:'frames'}
  }else if(kind==='speech'){
    if(family==='narrate')mapping={type:'directed'}
    if(family==='voice')mapping={type:'hex'}
    if(family==='eleven')mapping={type:'voice'}
  }
  return mapping?cleanRecipe(kind,{...mapping,family}):null
}
