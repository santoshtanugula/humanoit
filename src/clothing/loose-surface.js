import {buttonMesh,placeButtons} from './pattern-buttons.js'
import {layerTree} from './cloth-contact.js'
import {clearCovered,clearFolds,clearSkin,clearTurned,coverKnit,easeCollar,easePush,evenPush,fitSleeveEnd,jacketCanvas,
  limitLift,neighbours,partTrees,placketMargin,pressUnder,refinedParts,sleeveEnds} from './loose-cover.js'
import {weld} from './pattern-weld.js'
import {shoulderJoins} from './jacket-shading.js'
import {layTip,spreadCollar} from './tie-collar.js'

const surfaces=new WeakMap()
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i])

// Make independent shading normals on opposite sides of a fold. Union
// triangle corners around each vertex through their non-crease edges only.
// The resulting copies share positions and UVs but never solver state.
function splitFolds(triangles,count,creases,mid){
  const copies=[]
  if(!creases?.length)return {indices:triangles,copies}
  const key=(a,b)=>Math.min(a,b)*count+Math.max(a,b)
  const cuts=new Set()
  for(const [a,b] of creases){
    const h=mid(a,b)
    if(h==null)continue
    cuts.add(key(a,h));cuts.add(key(h,b))
  }
  const parent=Uint32Array.from(triangles,(_,i)=>i)
  function root(i){
    while(parent[i]!==i)i=parent[i]=parent[parent[i]]
    return i
  }
  const edge=new Map()
  for(let k=0;k<triangles.length;k+=3){
    for(let j=0;j<3;j++){
      const i=k+j,h=k+(j+1)%3
      const a=triangles[i],b=triangles[h],id=key(a,b)
      if(cuts.has(id))continue
      const first=a<b?i:h,second=a<b?h:i
      const other=edge.get(id)
      if(other){
        parent[root(first)]=root(other[0])
        parent[root(second)]=root(other[1])
        edge.delete(id)
      }else edge.set(id,[first,second])
    }
  }
  const used=new Uint8Array(count),corner=new Int32Array(triangles.length).fill(-1)
  const indices=new Uint32Array(triangles.length)
  for(let i=0;i<indices.length;i++){
    const a=triangles[i],r=root(i)
    if(corner[r]<0){
      corner[r]=used[a]?count+copies.length:a
      if(used[a])copies.push(a)
      used[a]=1
    }
    indices[i]=corner[r]
  }
  return {indices,copies}
}

// The triangles of the lapels past the roll line, and the edges around them.
function facing({groups,indices,turned}){
  const faces=[],edges=new Map()
  for(const {id,start,count} of groups)if(id.startsWith('front'))for(let k=start;k<start+count;k+=3){
    if(!(turned[indices[k]]&&turned[indices[k+1]]&&turned[indices[k+2]]))continue
    faces.push(k/3)
    for(let j=0;j<3;j++){
      const a=indices[k+j],b=indices[k+(j+1)%3],key=Math.min(a,b)+','+Math.max(a,b)
      edges.has(key)?edges.delete(key):edges.set(key,[a,b])
    }
  }
  return {faces,edges:[...edges.values()]}
}

// The simulation mesh is intentionally coarser than skin. A long edge can
// connect two nonpenetrating samples through a convex body. Refine the
// display surface once and limit the added sample against the same collider.
// Never feed these extra vertices back into the sewing or damage model.
export function displayMesh(cloth,pattern){
  const {indices,positions}=cloth
  const base=positions.length/3,edges=[],ids=new Map()
  const refined=new Uint32Array(indices.length*4)
  function mid(i,j){
    const key=Math.min(i,j)*base+Math.max(i,j)
    if(ids.has(key))return ids.get(key)
    const id=base+edges.length/2
    edges.push(i,j);ids.set(key,id)
    return id
  }
  for(let k=0;k<indices.length;k+=3){
    const a=indices[k],b=indices[k+1],c=indices[k+2]
    const ab=mid(a,b),bc=mid(b,c),ca=mid(c,a)
    refined.set([a,ab,ca,b,bc,ab,c,ca,bc,ab,bc,ca],4*k)
  }
  const shared=base+edges.length/2
  const lapels=pattern.turned?facing(pattern):null
  const folds=splitFolds(refined,shared,lapels?.edges??pattern.creases,(i,j)=>ids.get(Math.min(i,j)*base+Math.max(i,j)))
  // The facing of a lapel has its own right side. Draw it towards the light.
  if(lapels)for(const t of lapels.faces)for(let k=12*t;k<12*t+12;k+=3)
    [folds.indices[k+1],folds.indices[k+2]]=[folds.indices[k+2],folds.indices[k+1]]
  // Buttons are appended after every cloth vertex and stay out of the
  // collision shell and the solver.
  const sewn=shared+folds.copies.length,buttons=pattern.buttons?.length?buttonMesh(pattern.buttons,sewn):null
  const count=sewn+(buttons?.count??0)
  const rendered=new Float32Array(3*count)
  const output=rendered.subarray(0,3*shared)
  function expand(out,n){
    for(let i=0,k=shared*n;i<folds.copies.length;i++){
      const a=folds.copies[i]*n
      for(let j=0;j<n;j++)out[k++]=out[a+j]
    }
  }
  function sample(src,n,out=new Float32Array(n*count)){
    out.set(src)
    for(let i=0,k=base*n;i<edges.length;i+=2){
      const a=edges[i]*n,b=edges[i+1]*n
      for(let j=0;j<n;j++)out[k++]=(src[a+j]+src[b+j])*.5
    }
    if(out!==output)expand(out,n)
    return out
  }
  const uv=sample(pattern.uv,2)
  const drawn=folds.indices.length
  const append=list=>{
    if(!buttons)return list
    const all=new Uint32Array(drawn+buttons.indices.length)
    all.set(list);all.set(buttons.indices,drawn)
    return all
  }
  if(buttons)uv.set(buttons.uv,2*sewn)
  const attrs={position:rendered,normal:new Float32Array(rendered.length)}
  if(pattern.topstitch)attrs.edgeDistance=sample(pattern.topstitch,1)
  // Keep the waist binding parallel to the cut even with a scalloped hem.
  if(pattern.pleats){
    const depth=Float32Array.from({length:base},(_,i)=>Math.abs(pattern.rest2d[2*i+1]))
    attrs.edgeDistance=sample(depth,1)
  }
  for(const key of ['strain','damage','contact'])attrs[key]=new Float32Array(count)

  const shell={positions:output,indices:refined},coverId={}
  const layerNormals=new Float32Array(output.length)
  let cached,dirty,torso,side,links,split,open,tuck,collar,cuffs,placket,ends,sewnTo,held,last,canvas
  let support,free,shirt,trunkFaces,visible,flat
  // Buttons of a shirt out of sight behind its tie.
  const behind=new Set()
  // Trousers or a skirt that the tip of a tie can reach.
  let lap=[]
  function collisionTree(){
    if(!cached)cached=layerTree(shell)
    else if(dirty)cached.refit()
    dirty=false
    return cached
  }
  function sync(tree,layers=[],parts=null,pose){
    dirty=true
    const source=pattern.armRoom||pattern.jacket?joined():positions
    if(tree&&pattern.jacket){
      links??=neighbours(pattern,edges,refined)
      canvas??=jacketCanvas(pattern,links)
      canvas(source,cloth.pinned)
    }
    sample(source,3,output)
    for(const key of ['strain','damage','contact'])sample(cloth[key],1,attrs[key])
    if(tree){
      const knot=pattern.tie?output.slice():null
      clearBody(tree,parts)
      if(knot)for(let i=0;i<shared;i++)if(panel(i)==='knot')output.set(knot.subarray(3*i,3*i+3),3*i)
    }
    const waistbands=pattern.shirt&&tree?layers.filter(layer=>layer.waistband):[]
    const tucked=waistbands.length?tuckInto(waistbands,output,torso??=torsoFaces(),parts?.trunk??tree):null
    const before=pattern.jacket&&layers.length?output.slice():null
    if(before){
      const opaque=cloth.opaque!==false
      const shirts=layers.filter(l=>surfaces.get(l)?.settle)
      const from=[before,...layers.map(l=>surfaces.get(l)?.loose()??l.positions)]
      const thickness=[cloth.thickness,...layers.map(l=>l.thickness)]
      // Duplicate coats successively press the same shirt. Keep each
      // result with the coat that produced it. Only the live editor has
      // a versioned skin snapshot. Playback still requires the last owner.
      const key=l=>surfaces.get(l)??l
      const current=pose?last?.pose===pose&&last.version===pose.version&&
        layers.every((l,i)=>last.order.get(key(l))?.index===i):
        !last?.pose&&shirts.every(l=>surfaces.get(l).settled(coverId))
      if(current&&last?.output&&last.opaque===opaque&&same(thickness,last.thickness)&&
        from.every((p,i)=>same(p,last.from[i]))){
        for(const l of shirts)surfaces.get(l).settle(null,null,last.order?.get(key(l)).shirt)
        output.set(last.output)
        return finish(null)
      }
      last={opaque,thickness,from:from.map(p=>p.slice()),pose,version:pose?.version,
        order:pose&&new WeakMap(layers.map((l,index)=>[key(l),{index}]))}
      layers=layers.filter(l=>!shirts.includes(l))
      if(shirts.length){
        split??=parting()
        links??=neighbours(pattern,edges,refined)
        ends??=sleeveEnds(links,split.of.map((on,i)=>on===2?half(i):0))
        for(const shirt of shirts){
          const inner=surfaces.get(shirt),bands=inner.wrists?.(),gap=Math.max(.003,shirt.thickness+cloth.thickness)+.001
          if(bands)ends.forEach((sleeve,i)=>fitSleeveEnd(output,sleeve,inner.loose(),bands[i],gap))
        }
        before.set(output)
        clearSkin(output,split.of,parts??{trunk:tree},.0058,collars())
        easePush(before,output,links,8)
      }
      for(const l of shirts){
        const inner=surfaces.get(l)
        const shirt=inner.settle({coverId,opaque,pose,inner:partTrees(split.inner),sheets:partTrees(split.sheets)},parts??{trunk:tree})
        if(pose)last.order.get(inner).shirt=shirt
        clearCovered(output,split.of,inner.trees(),Math.max(.002,l.thickness+cloth.thickness)+.0008,collars(),half)
      }
    }
    if(pattern.tie)layers=wearTie(layers)
    // The nearest face of a rolled knit can be the inside of its turn.
    // Locate the outer fold from the jacket instead, including on the arms.
    const bulky=before&&tree&&layers.some(l=>l.pullover)
    const near=pattern.shirt?layers.filter(l=>!l.waistband):bulky?layers.filter(l=>!l.pullover):layers
    clearInnerLayers(near,output,cloth.thickness,refined,layerNormals,pattern.shirt||pattern.jacket||pattern.tie?tree:null,pattern.jacket)
    if(before){
      links??=neighbours(pattern,edges,refined)
      split??=parting()
      const inner=layers.map(drawnTree)
      // A fastener on the shirt beneath the pullover can still be the
      // outermost point on a shoulder. Include all the tops in that check.
      const knit=bulky?{skin:tree,over:split.over,sleeves:inner.filter((_,i)=>layers[i].top||layers[i].pullover)}:null
      const fold=(margin,reach)=>inner.length&&clearFolds(output,split.of,refined,links,inner,margin,knit,reach)
      fold(.0035+cloth.thickness)
      easePush(before,output,links)
      // A narrow crest can come through again once the slope is rounded off.
      // Only check close by once the sleeve has made room for the knit.
      before.set(output)
      fold(.0035,knit ? .012 : undefined)
      easePush(before,output,links,knit?undefined:8)
      if(knit){
        support??={positions:output.slice(),indices:refined}
        support.positions.set(output)
        if(coverKnit(drawnTree(support),output,links,knit,collar,.0035+cloth.thickness))
          easePush(support.positions,output,links,8)
      }
      before.set(output)
      // One front lies over the other. Lift a lapel off its own front only, or
      // the lower one would come out through the upper.
      const leaf=v=>collar[v]&&links.rim[links.of[v]],down=new Set()
      for(const [i,faces] of (split.halves??=halves(split.inner.trunk)).entries())
        if(faces.length)clearTurned(output,split.over,v=>half(v)===i,drawnTree({positions:output,indices:faces}),.0022,leaf,down)
      easeCollar(before,output,links,collar,{down,over:split.over})
      easePush(before,output,links,8)
      if(knit){
        before.set(output)
        // The knit is the source of the lift. Only a different layer can
        // stop it, or a rolled edge would trap the coat inside its lining.
        const barriers=inner.filter((_,i)=>!layers[i].pullover)
        if(limitLift(last.from[0],output,tree,barriers))easePush(before,output,links,4)
      }
    }
    tuck=tucked;open=null
    if(pattern.shirt){free=output.slice();behind.clear()}
    finish(tucked)
    if(before)last.output=output.slice()
  }
  // Saved seams can differ in the last bit. Join them exactly, or a pale
  // layer below glints through a dark one.
  function joined(){
    sewnTo??=weld(pattern).groups.filter(ids=>ids.length>1)
    const p=positions.slice()
    for(const [first,...rest] of sewnTo)for(const i of rest)p.copyWithin(3*i,3*first,3*first+3)
    return p
  }
  function finish(hidden){
    expand(rendered,3)
    if(buttons)placeButtons(pattern.buttons,output,rendered.subarray(3*sewn),cloth.thickness,hidden)
  }
  // Drawn faces and vertices of the trunk and the arms. Faces turned over the
  // front of a jacket do not cover anything.
  const collars=()=>collar??=sample(Float32Array.from(pattern.panelIds,id=>Number(/^collar/.test(pattern.groups[id].id))),1,new Float32Array(count))
  function parting(){
    side??=sides()
    return refinedParts(shell,base,edges,side,pattern.turned,collars())
  }
  const panel=i=>pattern.groups[pattern.panelIds[i<base?i:edges[2*(i-base)]]].id
  const half=i=>/Left(?:-|$)/.test(panel(i))?1:/Right(?:-|$)/.test(panel(i))?2:0
  // A cuff and its join to the sleeve stay round under the jacket. Include
  // the duplicates along its sewn seam, even across the two pattern pieces.
  function wrists(){
    if(ends)return ends
    links??=neighbours(pattern,edges,refined)
    cuffs=new Uint8Array(shared)
    placket=placketMargin(pattern,links,edges)
    for(let i=0;i<shared;i++)if(/^cuff/.test(panel(i)))cuffs[links.of[i]]=half(i)
    for(let i=0;i<shared;i++)cuffs[i]=cuffs[links.of[i]]
    return ends=sleeveEnds(links,cuffs)
  }
  // The faces below a turned collar, and below the left and the right lapel.
  function halves({indices}){
    const list=[[],[],[]]
    for(let k=0;k<indices.length;k+=3){
      const face=indices.subarray(k,k+3),h=half(face[0])
      list[0].push(...face);if(h)list[h].push(...face)
    }
    return list.map(l=>Uint32Array.from(l))
  }
  // The drawn faces of a shirt without its collar.
  function chest(){
    if(!trunkFaces){
      const list=[]
      for(const {id,start,count} of pattern.groups)if(!id.startsWith('collar'))for(let i=4*start;i<4*(start+count);i++)list.push(refined[i])
      trunkFaces=Uint32Array.from(list)
    }
    return drawnTree({positions:output,indices:trunkFaces})
  }
  // The tail of a shirt crumples inside the waistband. Nothing lies on it.
  const tucked=face=>!!tuck?.(trunkFaces[face])
  // Open the collar beside the knot of a tie. Start from its own shape again
  // each time the tie moves.
  function part(lay){
    if(!free)return
    output.set(free);open=null;dirty=true
    links??=neighbours(pattern,edges,refined)
    spreadCollar(output,i=>panel(i)==='collar',lay(),links,chest())
  }
  // Cloth lies flat over the buttons. Leave those out, as in a waistband.
  function button(tie){
    const tree=chest()
    behind.clear()
    for(const {index} of pattern.buttons??[]){
      const p=output.subarray(3*index,3*index+3)
      if(!tree.closest(...p,.01))continue
      const [x,y,z]=[tree.nx*.06,tree.ny*.06,tree.nz*.06]
      if(tie.sweep(p[0]+x,p[1]+y,p[2]+z,-x,-y,-z,0)<1)behind.add(index)
    }
    finish(unseen)
    surface.onSettle?.()
  }
  const unseen=i=>behind.has(i)||!!tuck?.(i)
  // The collar of the shirt goes over the band and around the knot, and both
  // blades lie on its front.
  function wearTie(layers){
    lap=layers.filter(l=>l.waistband&&surfaces.has(l))
    shirt=layers.map(l=>surfaces.get(l)).findLast(l=>l?.part)
    links??=neighbours(pattern,edges,refined)
    if(!shirt){
      layBlades([26,6])
      return layers.filter(l=>!lap.includes(l))
    }
    shirt.part(()=>{
      layBlades([26,6])
      const front=pattern.groups.filter(g=>g.id==='knot'||g.id==='blade')
        .flatMap(({start,count})=>Array.from(refined.subarray(4*start,4*(start+count))))
      return {marks:pattern.knot,positions:output,tree:drawnTree({positions:output,indices:Uint32Array.from(front)})}
    })
    dirty=true
    shirt.button(collisionTree())
    return layers.filter(l=>surfaces.get(l)!==shirt&&!lap.includes(l))
  }
  function layBlades(rounds){
    const tree=shirt?.chest(),blades=Uint8Array.from({length:shared},(_,i)=>+/^(blade|tail)$/.test(panel(i)))
    if(tree)for(const passes of rounds){
      const before=output.slice()
      for(let i=0;i<shared;i++){
        const id=panel(i),k=3*i,margin=id==='tail'?.003:.0058
        if(!blades[i])continue
        for(let pass=0;pass<3;pass++){
          if(!tree.closest(output[k],output[k+1],output[k+2],.05)||shirt.tucked(tree.face))break
          const gap=tree.dx*tree.nx+tree.dy*tree.ny+tree.dz*tree.nz
          if(gap>=margin)break
          const depth=margin-gap
          output[k]+=tree.nx*depth;output[k+1]+=tree.ny*depth;output[k+2]+=tree.nz*depth
        }
      }
      easePush(before,output,links,passes)
    }
    if(lap.length){
      const trees=lap.map(drawnTree)
      flat??=sample(pattern.flat,2)
      for(const [id,margin] of [['tail',.003],['blade',.006]]){
        const ids=Array.from({length:shared},(_,i)=>i).filter(i=>panel(i)===id)
        for(let pass=0;pass<2;pass++)layTip(output,ids,flat,trees,margin)
      }
    }
  }
  // What a tie lies on: the shirt, or the body where the shirt is tucked in or
  // folds over the waistband and faces up or down.
  function below(shirt,body){
    const cloth=shirt.chest()
    return {closest(...at){
      const skin=!!body?.closest(...at),on=cloth.closest(...at)&&!shirt.tucked(cloth.face)&&
        (!skin||cloth.nx*body.nx+cloth.ny*body.ny+cloth.nz*body.nz>.8)?cloth:skin?body:null
      if(on)for(const key of ['dx','dy','dz','nx','ny','nz'])this[key]=on[key]
      return !!on
    }}
  }
  // Lie flat under a coat. Start from the free shape each time it moves.
  function settle(cover,skin,saved){
    if(open)output.set(open)
    else{
      open=output.slice()
      if(held&&!same(open,held.open))held=null
    }
    // A settling stack asks again on every frame. Keep the last answer.
    const coat=cover?.sheets.trunk.positions
    if(saved)held=saved
    if(!cover||!cover.pose&&held&&held.coverId===cover.coverId&&held.opaque===cover.opaque&&
      held.thickness===cloth.thickness&&same(coat,held.coat)){
      output.set(held.output)
      dirty=true
      finish(saved?i=>unseen(i)||held.under[i]:held.hidden)
      return surface.onSettle?.()
    }
    split??=parting();links??=neighbours(pattern,edges,refined)
    if(shirt)skin={trunk:below(shirt,skin.trunk),arms:null}
    let under=pressUnder(output,split.of,cover,skin,cloth.thickness,links,collars(),cuffs,placket,!!pattern.tie)
    dirty=true
    if(pattern.tie){
      evenPush(open,output,links,()=>false,60)
      layBlades([8])
      // What keeps the tip off a lap can lift it out through the coat again.
      const before=output.slice()
      under=pressUnder(output,split.of,cover,skin,cloth.thickness,links,collars(),cuffs,placket,true)
      evenPush(before,output,links,()=>false,4)
    }
    held={open,coverId:cover.coverId,opaque:cover.opaque,thickness:cloth.thickness,coat:coat.slice(),
      output:output.slice(),hidden:i=>unseen(i)||under[i],under}
    finish(held.hidden)
    surface.onSettle?.()
    return held
  }
  // The faces to draw. Leave out cloth that lies on the skin below a coat.
  function showing(out){
    out.set(surface.indices)
    // The collar of a shirt covers the band of a tie.
    if(shirt)for(const {id,start,count} of pattern.groups)if(id==='band')out.fill(refined[4*start],4*start,4*(start+count))
    if(!open||!held?.opaque)return out
    for(let k=0;k<refined.length;k+=3)
      if(held.under[refined[k]]===2&&held.under[refined[k+1]]===2&&held.under[refined[k+2]]===2)out[k+1]=out[k+2]=out[k]
    return out
  }
  // Playback has one index for all of its frames. Draw the same cloth in to
  // the spine and the arm bones there, except where a visible face needs it.
  // Its folds would otherwise span the armpit, where a coat lifts away.
  function hide(body,joints){
    const joint=name=>Array.from({length:3},(_,i)=>joints[3*body.jointNames.indexOf(name)+i])
    // The band of a tie goes into the neck when a shirt covers it.
    if(shirt){
      const neck=joint('neck_01')
      for(let i=0;i<shared;i++)if(panel(i)==='band')output.set(neck,3*i)
      expand(rendered,3)
    }
    if(!open||!held?.opaque)return
    const arm=side=>['upperarm','lowerarm','hand'].map(name=>joint(name+side))
    const bones={trunk:[joint('pelvis'),joint('neck_01')],left:arm('_l'),right:arm('_r')}
    const keep=new Uint8Array(shared)
    for(let k=0;k<refined.length;k+=3){
      const t=refined.subarray(k,k+3)
      if(t.some(i=>held.under[i]!==2))for(const i of t)keep[i]=1
    }
    const at=(i,line,from)=>{
      const spans=line.slice(1).map((b,j)=>Math.hypot(...b.map((v,c)=>v-line[j][c]))),whole=spans.reduce((a,b)=>a+b,0)
      if(!whole||spans.includes(0))return
      let near=Infinity,along=0,start=0
      spans.forEach((length,j)=>{
        const a=line[j],b=line[j+1]
        let t=0
        for(let c=0;c<3;c++)t+=(output[3*i+c]-a[c])*(b[c]-a[c])/length**2
        t=Math.min(1,Math.max(0,t))
        const d=Math.hypot(...a.map((v,c)=>output[3*i+c]-v-t*(b[c]-v)))
        if(d<near){near=d;along=start+t*length}
        start+=length
      })
      // The armhole hangs below the shoulder. Gather that part at the joint.
      let rest=whole*Math.max(0,(along/whole-from)/(1-from)),j=0
      while(j<spans.length-1&&rest>spans[j])rest-=spans[j++]
      for(let c=0;c<3;c++)output[3*i+c]=line[j][c]+rest/spans[j]*(line[j+1][c]-line[j][c])
    }
    const to=(i,p)=>Math.hypot(...p.map((v,c)=>output[3*i+c]-v))
    for(let i=0;i<shared;i++)if(!keep[i]){
      if(split.of[i]===3)at(i,to(i,bones.left[0])<to(i,bones.right[0])?bones.left:bones.right,.4)
      else if(split.of[i]===2)at(i,half(i)===2?bones.right:bones.left,.4)
      else at(i,bones.trunk,0)
    }
    expand(rendered,3)
  }
  // The band of a tie lies inside the collar of the shirt, which already keeps
  // a coat off it. Clearing it again would pull the neck of the coat down.
  function trees(){
    if(shirt&&!visible)visible=Uint32Array.from(pattern.groups.filter(g=>g.id!=='band')
      .flatMap(({start,count})=>Array.from(refined.subarray(4*start,4*(start+count)))))
    return shirt?{trunk:drawnTree({positions:output,indices:visible})}:{...partTrees(split.all),cuffs}
  }
  const loose=()=>open??output
  function torsoFaces(){
    const faces=[],tops=[]
    for(const {id,start,count} of pattern.groups)if(/^(front|back|placket)/.test(id)){
      let top=indices[start]
      for(let i=start;i<start+count;i++)if(pattern.rest2d[2*indices[i]+1]>pattern.rest2d[2*top+1])top=indices[i]
      tops.push(top)
      for(let i=4*start;i<4*(start+count);i++)faces.push(refined[i])
    }
    return {faces:Uint32Array.from(faces),vertices:Uint32Array.from(new Set(faces)),tops}
  }
  // 1 for the trunk, 2 for a sleeve and 3 for a point sewn to both.
  function sides(){
    const of=Uint8Array.from(pattern.panelIds,id=>/^(sleeve|cuff|underSleeve)/.test(pattern.groups[id].id)?2:1)
    for(const ids of weld(pattern).groups){
      const all=ids.reduce((sum,i)=>sum|of[i],0)
      for(const i of ids)of[i]=all
    }
    return of
  }
  function clearBody(body,parts){
    let tree=body
    const lift=(k,margin,reach=.015)=>{
      if(!tree.closest(output[k],output[k+1],output[k+2],Math.max(reach,margin)))return
      const {dx,dy,dz,nx,ny,nz}=tree
      const gap=dx*nx+dy*ny+dz*nz
      if(gap>=margin)return
      const depth=margin-gap
      output[k]+=depth*nx
      output[k+1]+=depth*ny
      output[k+2]+=depth*nz
    }
    // A shirt settles with extra room between the arm and the ribs. Bring its
    // own particles back over the skin that is drawn there.
    const roomy=pattern.armRoom||pattern.trousers,room=roomy?.002:0,deep=roomy?.03:.015
    const apart=pattern.armRoom&&parts?.trunk&&parts.arms?side??=sides():null
    const clear=(k,margin,on)=>{
      if(!apart)return lift(k,margin,deep)
      for(let pass=on===3?2:1;pass--;){
        if(on&1){tree=parts.trunk;lift(k,margin,deep)}
        if(on&2){tree=parts.arms;lift(k,margin,deep)}
      }
    }
    if(roomy)for(let k=0;k<3*base;k+=3)clear(k,cloth.thickness+room,apart?.[k/3])
    for(let i=0,k=3*base;i<edges.length;i+=2,k+=3){
      const a=edges[i]*3,b=edges[i+1]*3
      for(let j=0;j<3;j++)output[k+j]=(output[a+j]+output[b+j])*.5
      const x=positions[a]-positions[b],y=positions[a+1]-positions[b+1],z=positions[a+2]-positions[b+2]
      clear(k,cloth.thickness+Math.min(.005,(x*x+y*y+z*z)*1.1)+room,apart?apart[edges[i]]|apart[edges[i+1]]:0)
    }
  }
  const grain=pattern.grain?sample(pattern.grain,3):null
  const surface={attrs,uv,grain,indices:append(folds.indices),topology:append(refined),sync,collisionTree,loose,
    ...((pattern.shirt||pattern.tie)&&{settle,trees,showing,hide,settled:id=>held?.coverId===id}),
    ...(pattern.shirt&&{wrists,part,button,chest,tucked})}
  if(pattern.jacket){
    links=neighbours(pattern,edges,refined)
    surface.shoulderJoins=shoulderJoins(pattern,edges,links.of)
  }
  surfaces.set(cloth,surface)
  return surface
}

function drawnTree(layer){
  const surface=layer.outward?surfaces.get(layer):null
  if(surface)return surface.collisionTree()
  const tree=layerTree(layer)
  tree.refit()
  return tree
}

// Check against the layer that will be drawn, including the extra curvature
// between its particles. A loose hem has a finite edge. Never project points
// that only cross its plane outside the garment.
// A shirt also clears a fitted piece underneath. Those panels can
// fold back on themselves, so only accept a face turned away from the skin.
function clearInnerLayers(layers,positions,thickness,indices,near,skin,hangs){
  for(const layer of layers){
    const surface=layer.outward?surfaces.get(layer):null
    if(!surface&&(!skin||!layer.indices?.length))continue
    const tree=drawnTree(layer)
    // Two faceted surfaces need room for folds between samples.
    const margin=Math.max(.002,layer.thickness+thickness)+.0015
    near.fill(0)
    for(let k=0;k<positions.length;k+=3){
      for(let pass=0;pass<3;pass++){
        if(!tree.closest(positions[k],positions[k+1],positions[k+2],.04))break
        const {nx,ny,nz,dx,dy,dz}=tree
        if(!surface&&(!skin.closest(positions[k],positions[k+1],positions[k+2],.1)||nx*skin.nx+ny*skin.ny+nz*skin.nz<.3))break
        const gap=nx*dx+ny*dy+nz*dz
        const lateral=dx*dx+dy*dy+dz*dz-gap*gap
        if(lateral>margin*margin||gap>margin+.006)break
        near[k]=nx;near[k+1]=ny;near[k+2]=nz
        if(gap>margin-.00001)break
        // Hanging cloth goes straight out over a waistband that leans away
        // from the body. Following its slope would pile it up on the edge.
        const level=hangs&&Math.abs(ny)<.5,depth=(margin-gap)/(level?1-ny*ny:1)
        positions[k]+=nx*depth
        if(!level)positions[k+1]+=ny*depth
        positions[k+2]+=nz*depth
      }
    }
    clearCreases(tree,positions,indices,near)
  }
}

// Fitted bottoms are cut close to the skin, with no room for a shirt hem over
// their pockets, flies and pleats. Tuck it in. Come from outside, square to the
// skin, and flatten the cloth wherever a face of the bottoms is passed.
const reach=.12,blouse=.028,tail=.02
function tuckInto(layers,p,{faces,vertices,tops},skin){
  const trees=layers.map(drawnTree),far=new Float32Array(p.length/3).fill(blouse)
  const enters=(x,y,z,dx,dy,dz)=>trees.some(t=>t.sweep(x+dx,y+dy,z+dz,-1.5*dx,-1.5*dy,-1.5*dz,0)<1)
  // Share the space between skin and waistband evenly. It can be a few
  // millimeters at the front of trousers and almost none on tight shorts.
  const low=new Float32Array(p.length/3)
  let any=false
  for(const i of vertices){
    const k=3*i
    if(!skin.closest(p[k],p[k+1],p[k+2],reach))continue
    const {nx,ny,nz}=skin
    // Between the legs the skin faces sideways. Look from the front and back.
    let gap=0
    for(const t of trees)gap=Math.max(gap,reach*(1-t.sweep(p[k]-skin.dx+nx*reach,p[k+1]-skin.dy+ny*reach,p[k+2]-skin.dz+nz*reach,-nx*reach,-ny*reach,-nz*reach,0)))
    if(gap||enters(p[k],p[k+1],p[k+2],0,0,nz<0?-reach:reach)){
      far[i]=0;any=true
      low[i]=gap?Math.max(.0004,Math.min(.003,.3*gap-.0005)):.001
    }
  }
  if(!any)return null
  // Seated, the hem can reach past the legs of short shorts. Whatever the
  // waistband cuts off from the shoulders is inside them too.
  const hangs=new Uint8Array(far.length)
  for(const i of tops)if(far[i])hangs[i]=1
  for(let changed=true;changed;){
    changed=false
    for(let k=0;k<faces.length;k+=3){
      if(!(hangs[faces[k]]|hangs[faces[k+1]]|hangs[faces[k+2]]))continue
      for(let j=k;j<k+3;j++)if(far[faces[j]]&&!hangs[faces[j]])hangs[faces[j]]=changed=1
    }
  }
  for(const i of vertices)if(far[i]&&!hangs[i]){far[i]=0;low[i]=.001}
  const lengths=new Float32Array(faces.length)
  for(let k=0;k<faces.length;k++){
    const a=3*faces[k],b=3*faces[k-k%3+(k+1)%3]
    lengths[k]=Math.hypot(p[a]-p[b],p[a+1]-p[b+1],p[a+2]-p[b+2])
  }
  // Distance along the cloth from the marked points, and where it came from.
  const spread=(distance,limit,carry)=>{
    for(let changed=true,pass=0;changed&&pass<200;pass++){
      changed=false
      for(let k=0;k<faces.length;k++){
        let a=faces[k],b=faces[k-k%3+(k+1)%3]
        if(distance[a]>distance[b])[a,b]=[b,a]
        const d=distance[a]+lengths[k]
        if(d>=limit||d>=distance[b]-1e-7)continue
        distance[b]=d;changed=true
        carry(a,b)
      }
    }
  }
  const under=Float32Array.from(far,v=>v?0:Infinity),from=Int32Array.from(under,(_,i)=>i)
  // Bring the cloth in gradually above the waistband, so it slips behind the
  // edge instead of crossing it.
  spread(far,blouse,(a,b)=>low[b]=low[a])
  for(const i of vertices)if(far[i]<blouse){
    const k=3*i
    if(!skin.closest(p[k],p[k+1],p[k+2],reach))continue
    const {nx,ny,nz,dx,dy,dz}=skin,t=far[i]/blouse,out=t*t*(3-2*t),lift=low[i]*(1-out)
    p[k]+=nx*lift-dx*(1-out);p[k+1]+=ny*lift-dy*(1-out);p[k+2]+=nz*lift-dz*(1-out)
  }
  // Only a short tail stays under the waistband. Gather the rest behind it.
  spread(under,Infinity,(a,b)=>from[b]=under[b]>tail?from[a]:b)
  for(const i of vertices)if(from[i]!==i)p.copyWithin(3*i,3*from[i],3*from[i]+3)
  // A button half behind the edge would sit in the waistband.
  return i=>far[i]<.006
}

// A triangle can straddle a sharp fold even when all three points clear it.
// Only probe centroids where the nearby inner normals diverge significantly.
function clearCreases(tree,p,indices,near){
  for(let i=0;i<indices.length;i+=3){
    const a=3*indices[i],b=3*indices[i+1],c=3*indices[i+2]
    const x=near[a]+near[b]+near[c]
    const y=near[a+1]+near[b+1]+near[c+1]
    const z=near[a+2]+near[b+2]+near[c+2]
    const length2=x*x+y*y+z*z
    if(length2<.5||length2>8.5)continue
    if(!tree.closest((p[a]+p[b]+p[c])/3,(p[a+1]+p[b+1]+p[c+1])/3,(p[a+2]+p[b+2]+p[c+2])/3,.004))continue
    const {dx,dy,dz,nx,ny,nz}=tree
    const gap=nx*dx+ny*dy+nz*dz
    const along=x*nx+y*ny+z*nz
    if(gap>=.0006||along<=.5)continue
    const amount=Math.min(.0015,(.0006-gap)/along)
    for(const k of [a,b,c]){
      p[k]+=amount*x
      p[k+1]+=amount*y
      p[k+2]+=amount*z
    }
  }
}

