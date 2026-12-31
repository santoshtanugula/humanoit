import test from 'node:test'
import assert from 'node:assert/strict'
import {draftShirt} from '../../src/clothing/dress-shirt.js'
import {draftJacket} from '../../src/clothing/suit-jacket.js'
import {draftTie} from '../../src/clothing/necktie.js'
import {layTip} from '../../src/clothing/tie-collar.js'
import {tieFits,tieRanges} from '../../src/clothing/tie-settings.js'
import {meshPattern,normalizePattern} from '../../src/clothing/pattern.js'
import {createGarment,editRegion,normalizeWardrobe,packWardrobe,setFabric} from '../../src/clothing/wardrobe.js'
import {updateAnchors} from '../../src/clothing/pattern-fit.js'
import {bodyParts} from '../../src/clothing/body-parts.js'
import {displayMesh} from '../../src/clothing/loose-surface.js'
import {layerTree} from '../../src/clothing/cloth-contact.js'
import {createLoose} from '../../src/clothing/loose.js'
import {commands} from '../../src/automation/outfit-protocol.js'
import {sewnPreset} from '../../src/clothing/sewn-presets.js'
import {crossings,distance,lowerArms,openings,sizes,wearer} from './sewn-stand.mjs'

const cut=(body,frame,options)=>normalizePattern(draftTie(body,frame,options),'custom',true)
const layer=mesh=>{
  const n=mesh.positions.length/3
  return {positions:mesh.positions.slice(),indices:mesh.indices,thickness:.0015,outward:true,
    strain:new Float32Array(n),damage:new Float32Array(n),contact:new Float32Array(n)}
}
// Vertices of the simulated mesh, by panel.
const vertices=(mesh,id)=>[...mesh.panelIds.keys()].filter(i=>mesh.groups[mesh.panelIds[i]].id===id)
const point=(p,i)=>[p[3*i],p[3*i+1],p[3*i+2]]
// Draw the layers from the inside out, unsettled, as the editor does.
function dress(drafts,{body,frame}){
  const parts=bodyParts(body,{positions:frame.positions,triangles:body.triangles}),layers=[]
  return drafts.map(draft=>{
    const mesh=meshPattern(normalizePattern(draft(body,frame),'custom',true),{body,frame}),cloth=layer(mesh),view=displayMesh(cloth,mesh)
    view.sync(parts.trunk,layers.slice(),parts)
    layers.push(cloth)
    return {mesh,cloth,view,parts}
  })
}
const drawn=({mesh,view},ids)=>{
  const index=[]
  for(const {id,start,count} of mesh.groups)if(ids(id))index.push(...view.topology.subarray(4*start,4*(start+count)))
  return {positions:view.attrs.position,indices:Uint32Array.from(index)}
}
// How far the vertices of a surface stand above another one.
function gaps(surface,below,reach=.02){
  const tree=layerTree(below),list=[]
  for(const i of new Set(surface.indices)){
    if(tree.closest(...point(surface.positions,i),reach))list.push(tree.dx*tree.nx+tree.dy*tree.ny+tree.dz*tree.nz)
  }
  return list
}

test('every fit ties a closed knot over two blades and a band',()=>{
  for(const size of sizes)for(const fit of Object.values(tieFits)){
    const {body,frame}=wearer(...size),p=draftTie(body,frame,fit)
    const item=createGarment('custom',{pattern:p})
    const loaded=normalizeWardrobe(packWardrobe({items:[item],selected:item.id})).items[0]
    assert.deepEqual(loaded.pattern,normalizePattern(p,'custom',true))
    const mesh=meshPattern(loaded.pattern,{body,frame,item})
    assert.ok(mesh.positions.every(Number.isFinite))
    // Two rims of the knot, and one edge around each blade and the band.
    assert.equal(openings(mesh),5)
  }
})

test('the cut follows its settings, within their limits',()=>{
  const {body,frame}=wearer(),width=p=>{
    const x=p.panels.find(q=>q.id==='blade').points.map(q=>q.x)
    return Math.max(...x)-Math.min(...x)
  }
  const slim=draftTie(body,frame,tieFits.Slim),wide=draftTie(body,frame,tieFits.Wide)
  assert.ok(Math.abs(width(wide)-width(slim)-(tieFits.Wide.width-tieFits.Slim.width))<4)
  const tip=p=>Math.max(...p.panels.find(q=>q.id==='blade').points.map(q=>q.y))
  assert.ok(Math.abs(tip(draftTie(body,frame,{length:60}))-tip(draftTie(body,frame))-60)<1)
  const p=cut(body,frame,{width:1e4,knot:-5,dimple:NaN,extra:1})
  assert.deepEqual(p.tie,{width:tieRanges.width[1],length:0,knot:tieRanges.knot[0],dimple:tieRanges.dimple[2]})
})

test('the tip of the front blade reaches the waistband, and covers the tail',()=>{
  for(const size of sizes){
    const {body,frame}=wearer(...size),mesh=meshPattern(cut(body,frame),{body,frame})
    const j=name=>frame.joints[3*body.jointNames.indexOf(name)+1],band=j('thigh_l')+(j('thigh_l')-j('foot_l'))*92/850
    const low=id=>Math.min(...vertices(mesh,id).map(i=>mesh.positions[3*i+1]))
    assert.ok(Math.abs(low('blade')-band)<.045,size+' '+(low('blade')-band))
    assert.ok(low('tail')>low('blade')+.05)
  }
})

test('the tie starts close to its cut size and clear of the skin',()=>{
  const {body,frame}=wearer(),mesh=meshPattern(cut(body,frame),{body,frame}),uv=mesh.rest2d
  for(const {id,start,count} of mesh.groups){
    const ratios=[]
    for(let k=start;k<start+count;k+=3){
      const [i,j]=mesh.indices.subarray(k,k+2)
      ratios.push(distance(mesh.positions,i,j)/Math.hypot(uv[2*i]-uv[2*j],uv[2*i+1]-uv[2*j+1]))
    }
    const middle=ratios.sort((a,b)=>a-b)[ratios.length>>1]
    assert.ok(middle>.85&&middle<1.2,id+' '+middle)
  }
  const found=crossings(mesh.positions,mesh,{positions:frame.positions,indices:Uint32Array.from(body.triangles)})
  assert.ok(found.every(id=>id==='knot'),String(found))
})

test('the knot holds its shape while the wearer moves',()=>{
  const {body,frame,armStart}=wearer(),mesh=meshPattern(cut(body,frame),{body,frame})
  const knot=vertices(mesh,'knot'),pins=new Set(mesh.pins)
  assert.ok(knot.every(i=>pins.has(i)))
  // Only the fold at the top of the blades moves with it.
  const blade=vertices(mesh,'blade'),held=blade.filter(i=>pins.has(i))
  assert.ok(held.length>10&&held.length<blade.length/4)
  const moved=updateAnchors(mesh,body,lowerArms(body,frame,armStart,40),mesh.positions.slice())
  for(let n=1;n<knot.length;n+=7){
    const [a,b]=[knot[0],knot[n]]
    assert.ok(Math.abs(distance(moved,a,b)-distance(mesh.positions,a,b))<1e-4)
  }
})

test('a turned head does not stretch the knot',()=>{
  const {body,frame}=wearer(),plain=meshPattern(cut(body,frame),{body,frame}),turned={...frame,positions:frame.positions.slice()}
  const p=turned.positions,neck=frame.joints[3*body.jointNames.indexOf('neck_01')+1]
  for(let i=0;i<p.length;i+=3){
    const a=.9*Math.min(1,Math.max(0,(p[i+1]-neck+.06)/.1)),[x,z]=[p[i],p[i+2]]
    if(Math.hypot(x,z)<.09){p[i]=x*Math.cos(a)+z*Math.sin(a);p[i+2]=z*Math.cos(a)-x*Math.sin(a)}
  }
  assert.ok(p.some((v,i)=>Math.abs(v-frame.positions[i])>.01))
  const mesh=meshPattern(cut(body,frame),{body,frame:turned}),knot=vertices(mesh,'knot')
  for(const i of knot)assert.ok(Math.abs(distance(mesh.positions,knot[0],i)-distance(plain.positions,knot[0],i))<1e-5)
})

test('the tip lies over the folds of a lap at its own length',()=>{
  // A strip down the front, and a lap with two folds across its lower end.
  const flat=[],p=[],lap=[],index=[]
  for(let j=0;j<=60;j++)for(let i=-4;i<=4;i++){flat.push(.01*i,.005*j);p.push(.01*i,1-.005*j,0)}
  for(let j=0;j<=80;j++)for(const x of [-.2,.2])lap.push(x,.87-.004*j,j?.03+.02*Math.sin(j*.35):-.02)
  for(let j=0;j<80;j++)index.push(2*j,2*j+2,2*j+1,2*j+1,2*j+2,2*j+3)
  const cloth=Float32Array.from(p),ids=[...cloth.keys()].filter(i=>i<cloth.length/3),tree=layerTree({positions:Float32Array.from(lap),indices:Uint32Array.from(index)})
  for(let pass=0;pass<2;pass++)assert.ok(layTip(cloth,ids,Float32Array.from(flat),[tree],.006))
  let along=0
  for(let j=0;j<=60;j++){
    const row=9*j
    assert.ok(Math.abs(distance(cloth,row,row+8)-.08)<.002)
    if(j)along+=distance(cloth,row+4,row-5)
    const [x,y,z]=point(cloth,row+4)
    assert.equal(tree.sweep(x,y,z+.1,0,0,-.1,0),1,'row '+j)
  }
  assert.ok(Math.abs(along-.3)<.01,String(along))
  assert.ok(Math.abs(cloth[14])<1e-3)
})

test('a shirt collar opens around the knot, and the blades lie on the shirt',()=>{
  for(const size of sizes){
    const stand=wearer(...size),[shirt,tie]=dress([draftShirt,draftTie],stand),[plain]=dress([draftShirt],stand)
    // The collar moved for the tie, and nothing else of the shirt did.
    const a=shirt.view.attrs.position,b=plain.view.attrs.position,still=new Set(drawn(shirt,id=>id!=='collar'&&id!=='buttons').indices),leaf=new Set(drawn(shirt,id=>id==='collar').indices)
    let change=0
    for(let i=0;i<a.length;i++)if(still.has(Math.floor(i/3)))assert.equal(a[i],b[i]);else if(leaf.has(Math.floor(i/3)))change=Math.max(change,Math.abs(a[i]-b[i]))
    assert.ok(change>.002)
    const front=drawn(shirt,id=>!/^(collar|buttons)/.test(id))
    for(const id of ['blade','tail'])assert.ok(Math.min(...gaps(drawn(tie,x=>x===id),front))>-.0005,size+id)
    // A button behind the tie would come through it.
    const spread=({view,mesh},n)=>{
      const from=mesh.groups.at(-1).start*4+n*(view.indices.length-4*mesh.groups.at(-1).start)/mesh.buttons.length
      return Math.hypot(...point(view.attrs.position,view.indices[from]).map((v,c)=>v-point(view.attrs.position,view.indices[from+1])[c]))
    }
    const tip=Math.min(...vertices(tie.mesh,'blade').map(i=>tie.cloth.positions[3*i+1]))
    let gone=0
    shirt.mesh.buttons.forEach((b,n)=>{
      if(!/^(front|placket)/.test(b.panel??shirt.mesh.groups[shirt.mesh.panelIds[b.index]].id))return
      const y=shirt.view.attrs.position[3*b.index+1]
      if(spread(shirt,n)===0){gone++;assert.ok(y>tip-.01)}else assert.ok(y<tip+.02)
    })
    assert.ok(gone>3)
    // The band runs below the collar.
    const index=tie.view.showing(new Uint32Array(tie.view.indices.length)),{start}=tie.mesh.groups.find(g=>g.id==='band')
    assert.equal(index[4*start],index[4*start+1])
  }
})

test('a collar that swings over the tie in motion goes beside the blade',()=>{
  const {body,frame}=wearer(),parts=bodyParts(body,{positions:frame.positions,triangles:body.triangles}),layers=[]
  const [shirt,tie]=[draftShirt,draftTie].map(draft=>{
    const mesh=meshPattern(normalizePattern(draft(body,frame),'custom',true),{body,frame}),cloth=layer(mesh),view=displayMesh(cloth,mesh)
    if(mesh.shirt)for(const i of vertices(mesh,'collar'))if(cloth.positions[3*i+2]>0)cloth.positions[3*i]+=.03
    view.sync(parts.trunk,layers.slice(),parts)
    layers.push(cloth)
    return {mesh,view}
  })
  const collar=drawn(shirt,id=>id==='collar'),blade=layerTree(drawn(tie,id=>id==='blade')),low=tie.view.attrs.position[3*tie.mesh.knot[3]+1]
  const over=[...new Set(collar.indices)].map(i=>point(collar.positions,i)).filter(([x,y,z])=>y<low-.002&&blade.sweep(x,y,z+.02,0,0,-.04,0)<1)
  assert.equal(over.length,0)
})

test('the band shows on a bare neck',()=>{
  const [{view,mesh}]=dress([draftTie],wearer()),index=view.showing(new Uint32Array(view.indices.length)),{start}=mesh.groups.find(g=>g.id==='band')
  assert.notEqual(index[4*start],index[4*start+1])
})

test('a jacket closes over the tie, and the collar points stay on the shirt',()=>{
  const [shirt,tie,jacket]=dress([draftShirt,draftTie,draftJacket],wearer())
  const fronts=drawn(jacket,id=>id.startsWith('front')),tree=layerTree(fronts)
  let covered=0
  const p=tie.view.attrs.position
  for(const i of new Set(drawn(tie,id=>id==='blade').indices)){
    const [x,y,z]=point(p,i)
    // Look out to the front from the tie, and back at it.
    if(tree.sweep(x,y,z,0,0,.08,0)<1)covered++
    assert.equal(tree.sweep(x,y,z-.0003,0,0,-.02,0),1,[x,y,z].join())
  }
  assert.ok(covered>40,'covered '+covered)
  const leaf=gaps(drawn(shirt,id=>id==='collar'),drawn(shirt,id=>/^(front|placket)/.test(id)),.004)
  assert.ok(leaf.length>5)
  assert.ok(leaf.filter(g=>g<0).length<.03*leaf.length,leaf.filter(g=>g<0).length+' of '+leaf.length)
})

// A shirt pulled in below the waist makes a fold that faces up, as it does over
// a waistband. The tie must not follow its slope out through the fronts.
for(const fold of [0,.08])test('a tie that hangs free of the chest stays behind both fronts of a jacket'+(fold?', over a fold in the shirt':''),()=>{
  const {body,frame}=wearer(),parts=bodyParts(body,{positions:frame.positions,triangles:body.triangles}),layers=[]
  const meshes=[draftShirt,draftTie,draftJacket].map(draft=>meshPattern(normalizePattern(draft(body,frame),'custom',true),{body,frame}))
  const tip=Math.min(...vertices(meshes[1],'blade').map(i=>meshes[1].positions[3*i+1]))
  const [,tie,jacket]=meshes.map(mesh=>{
    const cloth=layer(mesh),view=displayMesh(cloth,mesh),p=cloth.positions
    if(mesh.tie)for(const id of ['blade','tail'])for(const i of vertices(mesh,id))p[3*i+2]+=.02*Math.min(1,Math.max(0,(mesh.flat[2*i+1]-.12)/.12))
    if(mesh.shirt)for(let k=0;k<p.length;k+=3)if(p[k+2]>0&&p[k+1]<tip+.05)p[k+2]-=fold
    view.sync(parts.trunk,layers.slice(),parts)
    layers.push(cloth)
    return {mesh,view}
  })
  const p=tie.view.attrs.position,blade=[...new Set(drawn(tie,id=>id==='blade').indices)]
  for(const side of ['Left','Right']){
    const tree=layerTree(drawn(jacket,id=>id==='front'+side))
    const out=blade.filter(i=>tree.sweep(...point(p,i),0,0,-.05,0)<1)
    assert.equal(out.length,0,side+' '+out.length+' of '+blade.length)
  }
})

test('the hidden band of a tie does not pull down the back of a jacket',()=>{
  const wears=wearer(),plain=dress([draftShirt,draftJacket],wears).at(-1),tied=dress([draftShirt,draftTie,draftJacket],wears).at(-1)
  const [a,b]=[plain,tied].map(p=>drawn(p,id=>id.startsWith('back')))
  assert.ok(a.indices.length)
  let most=0
  for(const i of new Set(a.indices))most=Math.max(most,Math.hypot(...point(a.positions,i).map((v,c)=>v-point(b.positions,i)[c])))
  assert.ok(most<.0005,'moved '+(1000*most).toFixed(1)+' mm')
})

test('hiding the tie or the jacket gives the shirt its own shape back',()=>{
  const {body,frame}=wearer(),items=['dressShirt','necktie','suitJacket'].map(id=>({...sewnPreset({id,name:id},{body,frame}),visible:true}))
  const pieces=items.map((item,i)=>createLoose(body,item,frame,{layer:i}))
  for(const p of pieces)p.group.parent={}
  const draw=()=>{
    const layers=[]
    pieces.forEach((piece,i)=>{
      piece.update(frame,items[i],0,'',layers.slice())
      if(items[i].visible)layers.push(piece.cloth)
    })
    return pieces.map(({group})=>group.children[0].geometry.attributes.position.array.slice())
  }
  // A layer notices on the next frame that a cover has come off.
  const show=(tie,jacket)=>{items[1].visible=tie;items[2].visible=jacket;draw();return draw()}
  const alone=show(false,false)[0],tied=show(true,false),suited=show(true,true)
  const same=(a,b)=>a.every((v,i)=>v===b[i])
  assert.ok(!same(tied[0],alone))
  assert.ok(!same(suited[1],tied[1]))
  const untied=show(true,false)
  assert.ok(same(untied[0],tied[0])&&same(untied[1],tied[1]))
  assert.ok(same(show(false,false)[0],alone))
  assert.ok(show(true,true).every((p,i)=>same(p,suited[i])))
  for(const p of pieces){p.group.parent=null;p.dispose()}
})

test('whole-garment dye covers the knot and both blades',()=>{
  const {body,frame}=wearer(),item=sewnPreset({id:'necktie',name:'Tie'},{body,frame})
  editRegion(item,'whole','material','color','#223344')
  setFabric(item,'whole','denim')
  for(const [id,region] of Object.entries(item.regions)){
    assert.equal(region.material.color,'#223344',id)
    assert.equal(region.fabric,'denim',id)
  }
})

test('assistants can read a tie and write it back',()=>{
  const {body,frame}=wearer(),{pattern}=sewnPreset({id:'necktie',name:'Tie'},{body,frame})
  const {pattern:schema}=commands.humanoit_read_pattern.outputSchema.shape
  assert.deepEqual(schema.parse(pattern),pattern)
  assert.throws(()=>schema.parse({...pattern,tie:{...pattern.tie,knot:1e4}}))
})

test('Dynamic solves the tie over room for a shirt and draws its band in',async t=>{
  const {previewCloth}=await import('../../src/motion/preview-cloth.js')
  const {patternSurface}=await import('../../src/clothing/loose.js')
  const {body,frame,armStart}=wearer(),pose=lowerArms(body,frame,armStart,56)
  const items=['necktie','dressShirt'].map(id=>sewnPreset({id,name:id},{body,frame})),bodies=[]
  const patterns=items.map(item=>meshPattern(item.pattern,{body,frame,item}))
  const views=patterns.map((p,i)=>displayMesh(patternSurface(p,items[i]),p))
  const layouts=[{meshes:items.map((item,i)=>({id:item.id,index:views[i].indices,count:views[i].attrs.position.length/3}))}]
  const positions=[pose.positions]
  views.forEach((view,i)=>{positions[6+i]=new Float32Array(view.attrs.position.length);positions[6+i].set(patterns[i].positions)})
  const samples=[0,1].map(()=>({id:0,positions:positions.map(p=>p.slice()),joints:pose.joints,rotations:Float32Array.of(0,0,0,1),
    strain:views.map(v=>new Float32Array(v.attrs.strain.length))}))
  for(const s of samples)for(let i=1;i<6;i++)delete s.positions[i]
  t.mock.method(globalThis,'fetch',async(url,{body})=>{
    const data=JSON.parse(body),start=Buffer.from(data.positions,'base64')
    if(data.count>1)bodies.push(data.body)
    return Response.json({result:Buffer.concat(Array(data.count).fill(start)).toString('base64'),stats:{backend:'cpu',seconds:1}})
  })
  await previewCloth({body,model:frame,items,rebuild:true},samples,layouts)
  assert.equal(bodies.length,2)
  assert.notEqual(bodies[0],bodies[1])
  const tie=samples[1].positions[6],neck=pose.joints.slice(3*body.jointNames.indexOf('neck_01')).slice(0,3)
  assert.ok(tie.every(Number.isFinite))
  for(const i of vertices(patterns[0],'band'))assert.ok(Math.hypot(...point(tie,i).map((v,c)=>v-neck[c]))<1e-5)
})
