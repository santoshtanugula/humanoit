import {createGarment} from './wardrobe.js'
import {draftShirt} from './dress-shirt.js'
import {draftJacket} from './suit-jacket.js'
import {draftTie} from './necktie.js'

// Library garments cut to the measurements of their wearer. The result is
// a normal sewn layer, open to pattern, fabric and region edits.
const poplin={shader:'woven',color:'#dde1e7',roughness:.85,weaveContrast:.035,weaveNormalStrength:.32,weaveTiling:18}
const cloth={weight:125,bend:34,warp:92,weft:88,shear:60,damping:43}
// A fused interlining keeps these parts crisp.
const crisp={physical:{weight:170,bend:100,warp:100,weft:100,shear:100}}
// A fine suiting weave keeps its dye variation when the individual threads
// get too small to resolve. The fronts carry canvas beneath the lapels.
const worsted={shader:'fineWoven',color:'#2a3144',roughness:.92,yarnPitch:.43,weaveContrast:.17,
  weaveNormalStrength:.4,dyeVariation:.22,specularStrength:.18,fiberNap:.13}
const frontCanvas={physical:{weight:285,bend:91,warp:98,weft:97,shear:90,damping:51}}
const canvas={physical:{weight:290,bend:96,warp:100,weft:100,shear:100}}
const silk={shader:'satin',color:'#511222',roughness:.5}
const presets={
  dressShirt:{
    baseCoverage:'top',draft:draftShirt,
    regions:{whole:{material:poplin,physical:cloth},
      ...Object.fromEntries(['collar','collarStand','cuffLeft','cuffRight','placket'].map(id=>[id,crisp]))}
  },
  suitJacket:{
    draft:draftJacket,
    regions:{whole:{material:worsted,physical:{weight:270,bend:72,warp:96,weft:94,shear:78,damping:48}},
      frontLeft:frontCanvas,frontRight:frontCanvas,collar:canvas,buttons:{material:{color:'#1b1a1c',roughness:.34}}}
  },
  // Silk folded over a wool lining, with more body than a single layer.
  necktie:{
    draft:draftTie,
    regions:{whole:{material:silk,physical:{weight:340,bend:78,warp:96,weft:96,shear:80,damping:55}},
      knot:{physical:{weight:60,bend:100,warp:100,weft:100,shear:100}}}
  }
}

export function sewnPreset({id,name},wearer){
  if(!wearer?.body||!wearer.frame)throw Error('Load a character before adding this garment.')
  const {draft,regions,baseCoverage}=presets[id]
  return createGarment('custom',{name,preset:id,baseCoverage,regions,pattern:draft(wearer.body,wearer.frame)})
}
export const sewnRegions=item=>
  createGarment('custom',{id:item.id,pattern:item.pattern,regions:presets[item.preset].regions}).regions
