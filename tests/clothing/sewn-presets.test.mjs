import test from 'node:test'
import assert from 'node:assert/strict'
import {addGarmentPreset,garmentPresets,presetRegions,wearGarmentPreset} from '../../src/clothing/atelier.js'
import {layerType} from '../../src/clothing/definitions.js'
import {addGarment,createWardrobe,resetRegion} from '../../src/clothing/wardrobe.js'
import {dressForm} from '../../scripts/clothing-cards/form.mjs'
import {templateOptions} from './project-geometry-fixture.mjs'

test('every sewn preset layers as its table entry says',()=>{
  const sewn=garmentPresets.filter(p=>p.sewn)
  assert.ok(sewn.length)
  for(const p of sewn)assert.equal(layerType({type:p.type,preset:p.id}),p.sewn,p.id)
  assert.equal(layerType({type:'custom',preset:'constructor'}),'custom')
})

test('a reset dress shirt and an imported top hide each other, and a repeated click needs no wearer',()=>{
  const wearer=dressForm()
  const top=w=>addGarment(w,'projectGarment',{...templateOptions('projectGarment'),baseCoverage:'top'})
  const s={look:{}},shirt=wearGarmentPreset(s,'dressShirt',wearer)
  resetRegion(shirt,'whole',presetRegions(shirt))
  const own=top(s.wardrobe)
  assert.deepEqual([shirt.visible,own.visible],[false,true])
  assert.equal(wearGarmentPreset(s,'dressShirt'),shirt)
  assert.deepEqual([shirt.visible,own.visible],[true,false])
  assert.equal(s.wardrobe.items.length,2)

  const other={look:{},wardrobe:createWardrobe()},first=top(other.wardrobe)
  addGarmentPreset(other,'dressShirt',wearer)
  assert.equal(first.visible,false)
})

test('the preset needs a wearer and takes the place of another top',()=>{
  const {body,frame}=dressForm(),state={look:{},wardrobe:createWardrobe()}
  assert.throws(()=>addGarmentPreset(state,'dressShirt'),/Load a character/)
  assert.equal(state.wardrobe.items.length,0)
  const skirt=addGarmentPreset(state,'pleats'),tops=['sandTop','longTee','tourTee'].map(id=>addGarmentPreset(state,id))
  const shirt=addGarmentPreset(state,'dressShirt',{body,frame})
  assert.deepEqual([skirt,shirt,...tops].map(i=>i.visible),[true,true,false,false,false])
  for(const id of ['sandTop','sweater','hoodie','motoJacket','checkShirt']){
    shirt.visible=true
    addGarmentPreset(state,id)
    assert.equal(shirt.visible,false,id)
  }
  assert.equal(presetRegions(shirt).collar.physical.bend,shirt.regions.collar.physical.bend)
})

test('the suit jacket goes over a shirt and swaps with other coats',()=>{
  const {body,frame}=dressForm(),state={look:{},wardrobe:createWardrobe()}
  const shirt=addGarmentPreset(state,'dressShirt',{body,frame}),suit=addGarmentPreset(state,'suitJacket',{body,frame})
  assert.deepEqual(state.wardrobe.items.map(i=>[i.preset,i.visible]),[['suitJacket',true],['dressShirt',true]])
  addGarmentPreset(state,'motoJacket')
  assert.equal(suit.visible,false)
  assert.equal(presetRegions(suit).collar.physical.bend,suit.regions.collar.physical.bend)
  const reverse={look:{},wardrobe:createWardrobe()}
  addGarmentPreset(reverse,'suitJacket',{body,frame})
  addGarmentPreset(reverse,'dressShirt',{body,frame})
  assert.deepEqual(reverse.wardrobe.items.map(i=>[i.preset,i.visible]),[['suitJacket',true],['dressShirt',true]])
})

test('the tie goes between the shirt and the jacket, whatever comes first',()=>{
  const {body,frame}=dressForm()
  for(const order of [['dressShirt','suitJacket','necktie'],['necktie','suitJacket','dressShirt']]){
    const state={look:{},wardrobe:createWardrobe()}
    for(const id of order)addGarmentPreset(state,id,{body,frame})
    assert.deepEqual(state.wardrobe.items.map(i=>[i.preset,i.visible]),[['suitJacket',true],['necktie',true],['dressShirt',true]])
  }
})
