import {cutKey,drapeKey,fitKey,readDrape,packDrape} from '../clothing/drape.js'
import {samePose} from '../clothing/rest-fit.js'
import {fittedBandKeys} from '../clothing/contact.js'
import {meshPattern} from '../clothing/pattern-mesh.js'
import {normalizePattern,updateAnchors} from '../clothing/pattern.js'
import {patternSurface,measurePattern} from '../clothing/loose.js'
import {bodyColliders} from '../clothing/cloth-contact.js'
import {armClearance} from '../clothing/dress-shirt.js'
import {jacketClearance} from '../clothing/suit-jacket.js'
import {tieClearance} from '../clothing/necktie.js'
import {bodyParts} from '../clothing/body-parts.js'
import {garmentSlot,isPullover,isTop} from '../clothing/definitions.js'
import {displayMesh} from '../clothing/loose-surface.js'
import {garmentInput,solveGarments,settlePattern} from '../clothing/nedo.js'

// A cold click can beat the editor's automatic settle. Use the same
// fitting pose and quantization as a saved bake without editing the project.
export async function patternReference({body,model,items,rebuild},{pattern,item},progress){
  const cut=cutKey(model.restPositions,pattern,undefined,fitKey(model.restPositions,body,item))
  const bands=item.type==='skirt'||item.type==='dress'?fittedBandKeys({items}):null
  const key=drapeKey(cut,item,normalizePattern(item.pattern,item.type,true),bands)
  const base=updateAnchors(pattern,body,model,pattern.positions.slice())
  const rotations=model.rotations
  let record=item.drape
  if(record?.key!==key||!samePose(record.rotations,rotations)||record.offsets.length!==base.length/3*8){
    const surface=pattern.shirt?armClearance(body,model):
      pattern.jacket?jacketClearance(body,model):pattern.tie?tieClearance(body,model):model.positions
    const packet=garmentInput(body,[surface],[{pattern,item,poses:[base]}])
    const {positions}=await settlePattern(packet,undefined,base,progress,rebuild)
    record=packDrape({key,base,rotations},positions)
  }
  const delta=readDrape(record)
  return base.map((v,i)=>v+delta[i])
}

// The section workers supply moving attachments. Only after their overlaps
// have been blended can we integrate one continuous garment trajectory.
export async function previewCloth({body,items,model,rebuild},samples,layouts,progress,knitReady,contact){
  const parts=[],bottoms=new Set(),shells=new Set(),pullovers=new Set(),tops=new Set()
  const frames=samples.map(s=>s.positions[0].subarray(0,body.anchor.length))
  let layer=0
  for(const item of items.slice().reverse()){
    if(isPullover(item.type))pullovers.add(item.id)
    if(isTop(item))tops.add(item.id)
    if(item.pattern){
      // A free sleeve has no pins to transport it from the fitting pose.
      // Arrange around the actual arms before NeDO takes its rest lengths.
      const frame=item.pattern.shirt||item.pattern.jacket||item.pattern.tie?{...model,positions:frames[0],joints:samples[0].joints,rotations:samples[0].rotations}:model
      const pattern=meshPattern(item.pattern,{body,frame,item,layer})
      const cloth=patternSurface(pattern,item)
      const display=displayMesh(cloth,pattern)
      const slots=layouts.map(l=>l.meshes.findIndex(m=>m.id===item.id))
      if(slots.some((i,k)=>i<0||layouts[k].meshes[i].count*3!==display.attrs.position.length))
        throw Error('The pattern changed while preparing NeDO.')
      // The solved display overwrites the same slot. Save only the raw
      // particles, so changing fabric never feeds a settled pose back in.
      const poses=samples.map(s=>{
        const slot=slots[s.id]
        s.attachments??=[]
        const raw=s.attachments[slot]??=s.positions[6+slot].slice(0,cloth.positions.length)
        if(raw.length!==cloth.positions.length)throw Error('Mismatched cloth attachments.')
        return raw
      })
      parts.push({pattern,cloth,display,item,slots,poses,frame,
        under:new Set(item.pattern.jacket||item.pattern.tie?[...bottoms,...shells]:bottoms)})
    }else if(garmentSlot(item.type)==='bottom')bottoms.add(item.id)
    else if(isTop(item)||item.type==='projectGarment'||garmentSlot(item.type)==='dress')shells.add(item.id)
    // Match preview-section's collision layers, including footwear and fitted shells.
    layer++
  }
  if(!parts.length){
    if(contact){
      await knitReady
      samples.forEach((s,k)=>contact(s,k)?.())
    }
    return
  }
  const fitted=parts.filter(p=>!p.pattern.pleats&&p.pattern.pins.length)
  const share=fitted.length ? .2 : 0
  for(const [i,part] of fitted.entries()){
    part.reference=await patternReference({body,model:part.frame,items,rebuild},part,
      value=>progress?.(share*(i+value)/fitted.length))
  }
  // A jacket or a tie keeps room for the shirt below it, in motion as in a
  // still.
  // Each lies on its own cloth until the display brings them together.
  const room=({pattern})=>pattern.jacket?jacketClearance:pattern.tie?tieClearance:null
  const coats=parts.filter(room),rest=parts.filter(p=>!room(p))
  const solves=[...(rest.length?[rest]:[]),...coats.map(p=>[p])],runs=[]
  for(const [i,own] of solves.entries()){
    const clear=room(own[0]),skins=clear?samples.map((s,k)=>
      clear(body,{...model,positions:frames[k],joints:s.joints,rotations:s.rotations})):frames
    const run=await solveGarments(garmentInput(body,skins,own),undefined,
      value=>progress?.(share+(1-share)*(i+value)/solves.length),rebuild)
    own.forEach((part,j)=>{part.read=(k,out)=>run.read(j,k,out)})
    runs.push(run.stats)
  }
  // The independent solves can overlap. A coat must see the final positions
  // of any pullover under it, regardless of which service finished first.
  if(contact||coats.some(coat=>[...pullovers].some(id=>coat.under.has(id))))await knitReady
  for(let k=0;k<samples.length;k++){
    const s=samples[k],layers=[],settle=contact?.(s,k)
    const tree=bodyColliders(body,{positions:frames[k]})[0].tree
    let skin
    for(const {cloth,display,read,pattern,under,slots} of parts){
      settle?.(slots[s.id])
      read(k,cloth.positions)
      measurePattern(cloth,pattern.positions)
      if(pattern.shirt||pattern.jacket||pattern.tie){
        // Fitted pieces live in the playback layout, outside the NeDO
        // particle list. Include them in the same tuck as the still view.
        const fitted=[]
        layouts[s.id].meshes.forEach(({id,index},j)=>{
          if(under.has(id))fitted.push({positions:s.positions[6+j],indices:index,thickness:.002,
            waistband:bottoms.has(id),top:tops.has(id),pullover:pullovers.has(id)})
        })
        skin??=bodyParts(body,{positions:frames[k],triangles:body.triangles})
        display.sync(tree,layers.concat(fitted),skin)
      }else display.sync(tree,layers)
      if(settle)s.positions[6+slots[s.id]].set(display.attrs.position)
      layers.push(cloth)
    }
    // A tie and a jacket still move the shirt below it. Store every layer at the end.
    for(const {display,slots} of parts){
      const slot=slots[s.id]
      display.hide?.(body,s.joints)
      s.positions[6+slot].set(display.attrs.position)
      s.strain[slot].set(display.attrs.strain)
    }
    settle?.()
  }
  // Report one bake. It only came from the cache if every part did.
  const [stats]=runs
  if(runs.length>1){
    stats.cached=runs.every(r=>r.cached)
    stats.seconds=+runs.reduce((sum,r)=>sum+(r.seconds??0),0).toFixed(2)
  }
  return stats
}
