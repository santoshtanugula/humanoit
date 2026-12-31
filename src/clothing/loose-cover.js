import {Vector3} from 'three'
import {normals,topology} from '../math/mesh.js'
import {layerTree} from './cloth-contact.js'
import {weld} from './pattern-weld.js'

// A jacket is draped on its own, with room for a shirt. Drawn together, the
// shirt lies flat under it, and the jacket gives way only where it must.

// Edges between drawn vertices, with sewn copies counted once, and the
// vertices along the free edges of the cloth.
export function neighbours(pattern,edges,refined){
  const {map,groups}=weld(pattern),base=map.length,shared=base+edges.length/2
  const of=new Uint32Array(shared),between=new Map(),seen=new Map(),list=[]
  map.forEach((id,i)=>{of[i]=groups[id][0]})
  for(let i=0,id=base;i<edges.length;i+=2,id++){
    const a=of[edges[i]],b=of[edges[i+1]],key=Math.min(a,b)*base+Math.max(a,b)
    if(!between.has(key))between.set(key,id)
    of[id]=between.get(key)
  }
  for(let k=0;k<refined.length;k++){
    const a=of[refined[k]],b=of[refined[k-k%3+(k+1)%3]],key=Math.min(a,b)*shared+Math.max(a,b)
    if(a===b)continue
    seen.set(key,(seen.get(key)??0)+1)
    if(seen.get(key)===1)list.push(a,b)
  }
  const rim=new Uint8Array(shared),boundary=[]
  for(const [key,uses] of seen)if(uses===1){
    const a=Math.floor(key/shared),b=key%shared
    rim[a]=rim[b]=1;boundary.push(a,b)
  }
  return {of,rim,boundary,edges:Uint32Array.from(list)}
}

// Smooth the canvas across the shoulder seams and over short pinches.
// Work along the surface normal so the cut, grain and seams do not crawl.
// Stop before the lapel roll, cuff, buttons, pins and free edges.
export function jacketCanvas(pattern,{of,rim}){
  const n=pattern.panelIds.length,index=pattern.indices.map(i=>of[i])
  const {offsets,neighbors}=topology(n,index),fixed=new Uint8Array(n)
  let weight=new Float32Array(n)
  for(let i=0;i<n;i++){
    const j=of[i],panel=pattern.groups[pattern.panelIds[i]].id
    if(rim[j]||pattern.turned[i]||panel.startsWith('collar'))fixed[j]=1
    if(/^(front|back|side)(Left|Right)/.test(panel))weight[j]=.8
  }
  for(const i of pattern.pins)fixed[of[i]]=1
  for(const {index:i} of pattern.buttons??[])fixed[of[i]]=1
  const sleeves=[]
  for(let k=0;k<index.length;k+=3){
    const panel=pattern.groups[pattern.panelIds[pattern.indices[k]]].id
    if(/^(sleeve|underSleeve)(Left|Right)/.test(panel))sleeves.push(k)
  }
  // Carry the canvas into the first few rows of each sleeve cap.
  for(let pass=0;pass<4;pass++)weight=weight.map((value,i)=>{
    if(fixed[i])return 0
    for(let k=offsets[i];k<offsets[i+1];k++)value=Math.max(value,weight[neighbors[k]]*.72)
    return value
  })
  const normal=new Float32Array(3*n),move=new Float32Array(n)
  const a=new Vector3(),b=new Vector3(),c=new Vector3(),face=new Vector3(),out=new Vector3(),v=new Vector3()
  const area=()=>face.subVectors(b,a).cross(v.subVectors(c,a))
  // A compressed elbow can fold one triangle backwards across its longest
  // edge. Only move its apex if the sewn neighbourhood faces the other
  // way and its centre restores the orientation. Ordinary folds stay put.
  function unfold(p,pinned){
    let changed=false
    for(const k of sleeves){
      const i=index[k],j=index[k+1],l=index[k+2]
      if(fixed[i]||fixed[j]||fixed[l])continue
      a.fromArray(p,3*i);b.fromArray(p,3*j);c.fromArray(p,3*l)
      out.fromArray(normal,3*i).add(v.fromArray(normal,3*j)).add(v.fromArray(normal,3*l))
      const reverse=-area().dot(out)
      if(reverse<=face.length())continue
      const ab=a.distanceToSquared(b),bc=b.distanceToSquared(c),ca=c.distanceToSquared(a)
      const id=bc>=ab&&bc>=ca?i:ca>=ab?j:l
      if(pinned?.[id])continue
      const tip=id===i?a:id===j?b:c
      tip.set(0,0,0)
      for(let e=offsets[id];e<offsets[id+1];e++)tip.add(v.fromArray(p,3*neighbors[e]))
      tip.divideScalar(offsets[id+1]-offsets[id])
      if(area().dot(out)<=0)continue
      tip.toArray(p,3*id);changed=true
    }
    return changed
  }
  return (p,pinned)=>{
    normals(p,index,normal)
    if(unfold(p,pinned))normals(p,index,normal)
    for(let pass=0;pass<5;pass++){
      for(let i=0;i<n;i++)if(weight[i]){
        const a=3*i,count=offsets[i+1]-offsets[i]
        let bend=0,size=0
        for(let k=offsets[i];k<offsets[i+1];k++){
          const b=3*neighbors[k],x=p[b]-p[a],y=p[b+1]-p[a+1],z=p[b+2]-p[a+2]
          bend+=x*normal[a]+y*normal[a+1]+z*normal[a+2]
          size+=x*x+y*y+z*z
        }
        // Leave broad curves alone. The tolerance scales with the square
        // of edge length, so finer panel spacing keeps the same curvature.
        move[i]=weight[i]*Math.sign(bend)*clamp((Math.abs(bend)-size/.5)/(count||1),0,.002)
      }
      for(let i=0;i<n;i++)if(move[i]&&!pinned?.[i]){
        for(let k=3*i;k<3*i+3;k++)p[k]+=move[i]*normal[k]
      }
    }
    for(let i=0;i<n;i++)if(of[i]!==i)p.copyWithin(3*i,3*of[i],3*of[i]+3)
  }
}

// Trace only closed sleeve openings. A split, unsewn or cropped custom
// panel can have more than one boundary and must keep the artist's shape.
export function sleeveEnds({of,boundary},sides){
  return [1,2].map(side=>{
    const next=new Map(),ids=[]
    for(let i=0;i<of.length;i++)if(sides[i]===side)ids.push(i)
    for(let e=0;e<boundary.length;e++){
      const i=boundary[e],j=boundary[e^1]
      if(sides[i]===side&&sides[j]===side)next.set(i,[...next.get(i)??[],j])
    }
    if(next.size<6||[...next.values()].some(pair=>pair.length!==2))return
    const ring=[]
    let v=next.keys().next().value
    while(next.has(v)){
      const [a,b]=next.get(v)
      next.delete(v)
      const prev=ring.at(-1)
      ring.push(v)
      v=a===prev?b:a
    }
    if(!next.size&&v===ring[0])return {ring,ids}
  })
}

// The two independent solves can put the wrist in opposite sides of its
// cuff and coat. A nearest-face push can then send adjacent stitches to
// opposite sides of the wrist. Fit the opening as a loop first, retaining
// its circumference and the rotation that least moves the sewn edge.
export function fitSleeveEnd(p,sleeve,q,cuff,gap){
  if(!sleeve||!cuff)return
  const loop=(x,ids)=>{
    const points=ids.map(i=>new Vector3().fromArray(x,3*i))
    const center=points.reduce((v,a)=>v.add(a),new Vector3()).divideScalar(points.length)
    let length=0
    const arc=points.map((a,i)=>{
      const s=length
      length+=a.distanceTo(points[(i+1)%points.length])
      return s
    })
    return {points,center,arc,length}
  }
  const outer=loop(p,sleeve.ring),inner=loop(q,cuff.ring)
  if(!outer.length||!inner.length)return
  const v=new Vector3(),axis=new Vector3()
  for(const i of cuff.ids)axis.add(v.fromArray(q,3*i).sub(inner.center))
  axis.normalize()
  const offset=outer.center.clone().sub(inner.center),depth=offset.dot(axis)
  let height=0,radius=0
  for(const i of cuff.ids){
    v.fromArray(q,3*i).sub(inner.center)
    height=Math.max(height,v.dot(axis))
    radius=Math.max(radius,v.projectOnPlane(axis).length())
  }
  const room=radius+gap,r=Math.max(room,outer.length/(2*Math.PI))
  offset.addScaledVector(axis,-depth)
  if(!height||depth<0||depth>height||offset.length()>r+radius)return
  const center=inner.center.addScaledVector(axis,depth).add(offset.clampLength(0,r-room))
  const u=new Vector3(),w=new Vector3()
  const angles=outer.arc.map(s=>2*Math.PI*s/outer.length)
  outer.points.forEach((point,i)=>{
    v.subVectors(point,outer.center)
    u.addScaledVector(v,Math.cos(angles[i]))
    w.addScaledVector(v,Math.sin(angles[i]))
  })
  if(v.crossVectors(u,w).dot(axis)<0)axis.negate()
  u.add(w.cross(axis)).projectOnPlane(axis).normalize()
  if(!u.lengthSq())return
  w.crossVectors(axis,u)
  let need=0
  const move=outer.points.map((point,i)=>{
    const out=u.clone().multiplyScalar(Math.cos(angles[i])).addScaledVector(w,Math.sin(angles[i]))
    need=Math.max(need,room-v.subVectors(point,center).dot(out))
    return out.multiplyScalar(r).add(center).sub(point)
  })
  if(!need)return
  // Fade along the sleeve, including both sides of each seam. Distances
  // are to the original opening, so the answer is independent of order.
  const share=Math.min(1,need/.005,depth/.008,(height-depth)/.008),fall=2.5*r
  const shift=new Vector3()
  for(const i of sleeve.ids){
    v.fromArray(p,3*i)
    if(v.distanceToSquared(outer.center)>(fall+2*r)**2)continue
    let sum=0,near=Infinity
    shift.set(0,0,0)
    for(let j=0;j<move.length;j++){
      const d=v.distanceToSquared(outer.points[j]),weight=1/(d+1e-7)**1.5
      near=Math.min(near,d)
      shift.addScaledVector(move[j],weight);sum+=weight
    }
    const t=Math.min(1,Math.sqrt(near)/fall)
    v.addScaledVector(shift,share*(1-t*t*(3-2*t))/sum).toArray(p,3*i)
  }
}

// Vertices are 1 on the trunk, 2 on an arm and 3 on a seam between them.
export function refinedParts({positions,indices},base,edges,side,turned,collar){
  const of=new Uint8Array(positions.length/3),over=new Uint8Array(of.length)
  of.set(side)
  if(turned)over.set(turned)
  for(let i=0,id=base;i<edges.length;i+=2,id++){
    const a=edges[i],b=edges[i+1]
    of[id]=side[a]&side[b]||side[a]|side[b]
    over[id]=turned?Math.max(turned[a],turned[b]):0
  }
  const all={trunk:[],arms:[]},inner={trunk:[],arms:[]}
  for(let k=0;k<indices.length;k+=3){
    const [a,b,c]=indices.subarray(k,k+3),part=of[a]&of[b]&of[c]&2?'arms':'trunk'
    all[part].push(a,b,c)
    // The stand of a collar faces the neck. It covers nothing either.
    if(!(over[a]|over[b]|over[c])&&!(collar[a]&&collar[b]&&collar[c]))inner[part].push(a,b,c)
  }
  const surface=list=>({positions,indices:Uint32Array.from(list)})
  // Both sides of every sheet, for looking out from the skin.
  const reverse=list=>list.map((_,i)=>list[i-i%3+2-i%3])
  const both=lists=>({trunk:surface(lists.trunk),arms:surface(lists.arms)})
  return {of,over,all:both(all),inner:both(inner),sheets:both({trunk:all.trunk.concat(all.arms),arms:reverse(all.trunk.concat(all.arms))})}
}
export function partTrees(parts){
  const tree=part=>{
    if(!part.indices.length)return null
    const tree=layerTree(part)
    tree.refit()
    return tree
  }
  return {trunk:tree(parts.trunk),arms:tree(parts.arms)}
}
const each=(on,trees,visit)=>{
  if(on&1&&trees.trunk)visit(trees.trunk)
  if(on&2&&trees.arms)visit(trees.arms)
}

const clamp=(v,a,b)=>Math.min(b,Math.max(a,v))
const gapOf=t=>t.dx*t.nx+t.dy*t.ny+t.dz*t.nz
const beside=(t,gap)=>t.dx*t.dx+t.dy*t.dy+t.dz*t.dz-gap*gap

// At a lapel edge two adjacent rays from the neck can see different
// sheets, or one can miss the coat entirely. Let the pressure fall off
// along the folded shirt collar instead of stretching a single stitch.
export function easeCollar(before,p,links,collar,leaf){
  const {edges}=links
  const pairs=links.collar??=edges.filter((i,k)=>collar[i]&&collar[edges[k^1]])
  if(!pairs.length)return
  const n=collar.length,depth=new Float32Array(n),from=new Uint32Array(n),fall=new Float32Array(pairs.length/2)
  const delta=i=>p[i]-before[i]
  for(let i=0;i<n;i++)if(collar[i]){
    const k=3*i
    depth[i]=Math.hypot(delta(k),delta(k+1),delta(k+2));from[i]=i
  }
  for(let k=0;k<pairs.length;k+=2){
    const a=3*pairs[k],b=3*pairs[k+1]
    fall[k/2]=.6*Math.hypot(before[a]-before[b],before[a+1]-before[b+1],before[a+2]-before[b+2])
  }
  for(let changed=true,pass=0;changed&&pass<12;pass++){
    changed=false
    for(let k=0;k<pairs.length;k+=2){
      let a=pairs[k],b=pairs[k+1]
      if(depth[a]<depth[b])[a,b]=[b,a]
      // Pulling down just the rim hinges the collar a stitch in from the
      // edge. Carry its fall across the leaf at 1 in 5, up to the roll.
      const laid=leaf?.down.has(from[a])
      if(laid&&leaf.over[b]<=1)continue
      const d=depth[a]-fall[k/2]/(laid?3:1)
      if(d<=depth[b]+1e-7)continue
      depth[b]=d;from[b]=from[a];changed=true
    }
  }
  const direction=new Vector3(),own=new Vector3()
  for(let i=0;i<n;i++)if(collar[i]&&from[i]!==i){
    const k=3*i,a=3*from[i]
    direction.set(delta(a),delta(a+1),delta(a+2)).normalize()
    own.set(delta(k),delta(k+1),delta(k+2))
    // An opposing lift is needed to clear the support below this point.
    if(leaf?.down.has(from[i])&&own.dot(direction)<0)continue
    own.addScaledVector(direction,depth[i]-own.dot(direction))
    p[k]=before[k]+own.x;p[k+1]=before[k+1]+own.y;p[k+2]=before[k+2]+own.z
  }
}

// Oblique views through the V reach across the placket onto the shirt
// fronts. Keep the part of each flat front nearer its placket seam than
// its side or armhole. A fixed number of stitches shrinks with spacing.
export function placketMargin({groups,panelIds,seams,rest2d:p},{of},edges){
  const keep=new Uint8Array(of.length)
  const fronts=groups.map(({id})=>/^front(Left|Right)(-|$)/.test(id)?{opening:[],side:[]}:null)
  const panel=i=>groups[panelIds[i]].id
  const placket=i=>/^placket(-|$)/.test(panel(i))
  function edge(i,j){
    const front=fronts[panelIds[i]]
    if(!front)return
    if(placket(j))front.opening.push(i)
    else if(/^(back|sleeve|underSleeve)/.test(panel(j)))front.side.push(i)
  }
  for(const [a,b] of seams)if(of[a]===of[b]){edge(a,b);edge(b,a)}
  function distance(i,seam){
    let d=Infinity
    for(const j of seam)d=Math.min(d,(p[2*i]-p[2*j])**2+(p[2*i+1]-p[2*j+1])**2)
    return d
  }
  for(let i=0;i<panelIds.length;i++){
    const front=fronts[panelIds[i]]
    if(placket(i)||front?.opening.length&&distance(i,front.opening)<=distance(i,front.side))keep[of[i]]=1
  }
  for(let k=0,i=panelIds.length;k<edges.length;k+=2,i++)
    if(keep[of[edges[k]]]||keep[of[edges[k+1]]])keep[of[i]]=1
  return keep
}

// Bring covered cloth inside the coat, but never closer than the skin allows.
// Returns 1 for the vertices below the coat and 2 for those out of sight.
export function pressUnder(p,of,{inner:cover,sheets,opaque=true},skin,thickness,links,collar,cuffs,placket,flat=false){
  const before=p.slice(),under=new Uint8Array(of.length),room=flat?.0045:.003,swing=.1
  const move=(k,t,d)=>{p[k]+=t.nx*d;p[k+1]+=t.ny*d;p[k+2]+=t.nz*d}
  const inside=i=>{
    const k=3*i
    for(let pass=0;pass<2;pass++)each(of[i],cover,t=>{
      if(!t.closest(p[k],p[k+1],p[k+2],.04))return
      const gap=gapOf(t),past=Math.sqrt(Math.max(0,beside(t,gap)))
      // Ease the cloth in just outside an edge of the coat.
      const share=1-past/.009
      if(share<=0)return
      if(share===1&&gap>-.03||past<.003)under[i]=1
      // A stiff cuff keeps its cross-section. The coat has to clear it
      // instead. Still mark a covered button so it cannot pierce the sleeve.
      if(!cuffs?.[i]&&gap>-room)move(k,t,share*share*(-room-gap))
    })
  }
  const outside=i=>{
    const k=3*i
    each(of[i],skin,t=>{
      if(!t.closest(p[k],p[k+1],p[k+2],.03))return
      const gap=gapOf(t)
      if(gap<thickness+.0006)move(k,t,thickness+.0006-gap)
    })
  }
  // A shirt collar and the coat collar both fold over. Which face is nearest
  // says little there, so look out from the neck for the first sheet instead.
  // Take the cloth in gradually above the edge of the coat. A tie hangs free
  // below the chest, and must not end up between the two fronts.
  const look=flat?.1:.05,first=(x,y,z,{nx,ny,nz},look=.05)=>
    look*Math.min(...Object.values(sheets).map(s=>s.sweep(x,y,z,nx*look,ny*look,nz*look,0)))
  const tuck=i=>{
    const k=3*i,t=skin.trunk
    if(!t?.closest(p[k],p[k+1],p[k+2],look+.01))return
    const {nx,ny,nz}=t,out=gapOf(t),x=p[k]-t.dx,y=p[k+1]-t.dy,z=p[k+2]-t.dz
    let to=out
    for(const down of [0,.004,.008,.012]){
      const far=first(x,y-down,z,{nx,ny,nz})
      if(far>=look)continue
      if(!down)under[i]=1
      to=Math.min(to,far-room+.7*down)
    }
    if(to<out)move(k,{nx,ny,nz},Math.max(to,thickness+.0006)-out)
  }
  for(let i=0;i<of.length;i++)collar[i]||flat?tuck(i):inside(i)
  easeCollar(before,p,links,collar)
  easePush(before,p,links,3)
  for(let i=0;i<of.length;i++)outside(i)
  // A sheer coat still presses on the shirt, but the fabric and buttons
  // remain visible through it, including in motion.
  if(!opaque)under.fill(0)
  // A tie shows through the whole V, up to the edge of the fronts. Leave out
  // only what lies well inside of them.
  else if(flat)for(let i=0;i<of.length;i++)under[i]&&=deep(i)?2:1
  else sink()
  return under

  function deep(i){
    const k=3*i,t=skin.trunk,inset=.03
    if(!t?.closest(p[k],p[k+1],p[k+2],look+.01))return false
    const n=[t.nx,t.ny,t.nz],at=[p[k]-t.dx,p[k+1]-t.dy,p[k+2]-t.dz]
    const wide=Math.hypot(n[0],n[2])||1,side=[n[2]/wide,0,-n[0]/wide]
    const up=[n[1]*side[2],n[2]*side[0]-n[0]*side[2],-n[1]*side[0]]
    return [side,up].every(d=>[-inset,inset].every(s=>
      first(...at.map((v,c)=>v+s*d[c]+.0005*n[c]),{nx:n[0],ny:n[1],nz:n[2]},look)<look))
  }

  // Cloth that nobody can see lies on the skin. It cannot show in the folds
  // of an armpit then. Keep a margin around every opening of the coat.
  function sink(){
    const keep=i=>cuffs?.[i]||collar[i]
    let seen=Uint8Array.from(of,(sides,i)=>{
      if(links.of[i]!==i)return 0
      // The skin normal near a wrist can point into the side of the coat,
      // and a folded collar sees its own lapel. Never collapse either band
      // onto skin or bones in patches. Keep the continuous contact shape.
      if(keep(i))return 1
      const k=3*i
      let open=1
      each(sides,skin,t=>{
        if(!t.closest(p[k],p[k+1],p[k+2],.2))return
        // A sleeve can hang a hand's width below the arm.
        const far=Math.max(look,.02+1.6*Math.hypot(t.dx,t.dy,t.dz))
        const from=[p[k]-t.dx+t.nx*.0005,p[k+1]-t.dy+t.ny*.0005,p[k+2]-t.dz+t.nz*.0005]
        // A swinging sleeve hangs lower still. Only its inside counts there,
        // as the side of the coat can be just as near to a bare wrist.
        if(first(...from,t,far)<far||sides===2&&sheets.arms.sweep(...from,t.nx*swing,t.ny*swing,t.nz*swing,0)<1)open=0
      })
      return open
    })
    seen=keepOpenings(seen)
    for(let i=0;i<of.length;i++)if(keep(i))seen[links.of[i]]=1
    for(let ring=0;ring<4;ring++){
      const next=seen.slice()
      for(let k=0;k<links.edges.length;k+=2){
        const a=links.edges[k],b=links.edges[k+1]
        if(seen[a])next[b]=1
        if(seen[b])next[a]=1
      }
      seen=next
    }
    for(let i=0;i<of.length;i++)if(!seen[links.of[i]]){
      const k=3*i
      let best=null,near=Infinity
      each(of[i],skin,t=>{
        if(!t.closest(p[k],p[k+1],p[k+2],.06))return
        const gap=Math.abs(gapOf(t))
        if(gap<near){near=gap;best=[.0008-gapOf(t),t.nx,t.ny,t.nz]}
      })
      if(best)for(let j=0;j<3;j++)p[k+j]+=best[0]*best[j+1]
      // From an angle the placket still shows down the V even where both
      // lapels cover it along the skin normal. Retain this strip, pressed
      // flat so it cannot raise the underlap over the coat's top button.
      under[i]=placket?.[links.of[i]]?1:2
    }
  }

  // In a deep fold the coat can lie closer than the skin, and the cloth there
  // looks uncovered. An opening of the coat shows a collar, a cuff or a hem.
  function keepOpenings(seen){
    const real=seen.map((open,i)=>open&links.rim[i]),next=[...real.keys()].filter(i=>real[i])
    const around=new Map()
    for(let k=0;k<links.edges.length;k++){
      const i=links.edges[k],j=links.edges[k^1]
      if(seen[i]&&seen[j])around.has(i)?around.get(i).push(j):around.set(i,[j])
    }
    while(next.length)for(const j of around.get(next.pop())??[])if(!real[j]){real[j]=1;next.push(j)}
    return real
  }
}
// Keep the lapels and the collar leaf on top of the cloth they turn over.
export function clearTurned(p,over,on,tree,margin,leaf,down){
  for(let i=0;i<over.length;i++)if(over[i]>1&&on(i)){
    const k=3*i,edge=leaf?.(i)
    if(!tree.closest(p[k],p[k+1],p[k+2],edge?.028:.012))continue
    const gap=gapOf(tree),past=beside(tree,gap)
    let d=margin-gap
    if(gap>=margin){
      // The free leaf should lie on the shoulder and upper back. Draw it
      // down to its support, leaving the roll and the lapel opening free.
      if(!edge||gap<=2*margin)continue
      d=Math.max(-.012,2*margin-gap)*clamp((.028-gap)/.008,0,1)*clamp(1-past/.006**2,0,1)
      if(d<0)down?.add(i)
    }else if(gap<-.012||past>margin*margin)continue
    p[k]+=tree.nx*d;p[k+1]+=tree.ny*d;p[k+2]+=tree.nz*d
  }
}
// Leave room for the shirt between the coat and the skin.
export function clearSkin(p,of,skin,margin,skip){
  for(let i=0;i<of.length;i++)if(!skip[i])each(of[i],skin,t=>{
    const k=3*i
    if(!t.closest(p[k],p[k+1],p[k+2],.02))return
    const d=margin-gapOf(t)
    if(d>0){p[k]+=t.nx*d;p[k+1]+=t.ny*d;p[k+2]+=t.nz*d}
  })
}
// A fold of the trousers can stand up through the body of the coat. The nearest
// point then lies on its side. Look in from outside the coat for its crest.
export function clearFolds(p,sides,indices,{of,edges},trees,margin,knit,reach=.035){
  const n=of.length,face=[0,0,0]
  let normal=new Float32Array(3*n)
  for(let k=0;k<indices.length;k+=3){
    const [a,b,c]=[3*indices[k],3*indices[k+1],3*indices[k+2]]
    for(let j=0;j<3;j++){
      const u=(j+1)%3,v=(j+2)%3
      face[j]=(p[b+u]-p[a+u])*(p[c+v]-p[a+v])-(p[b+v]-p[a+v])*(p[c+u]-p[a+u])
    }
    for(let e=k;e<k+3;e++)for(let j=0;j<3;j++)normal[3*of[indices[e]]+j]+=face[j]
  }
  for(let pass=0;pass<4;pass++){
    const next=normal.slice()
    for(let k=0;k<edges.length;k+=2)for(let j=0;j<3;j++){
      next[3*edges[k]+j]+=normal[3*edges[k+1]+j];next[3*edges[k+1]+j]+=normal[3*edges[k]+j]
    }
    normal=next
  }
  for(let i=0;i<n;i++)if(sides[i]===1||knit){
    const k=3*i,m=3*of[i],l=Math.hypot(normal[m],normal[m+1],normal[m+2])
    if(!l)continue
    let x=normal[m]/l*reach,y=normal[m+1]/l*reach,z=normal[m+2]/l*reach
    // The cloth normal reverses over the roll of a lapel. The doubled knit
    // underneath must lift both the front and its facing away from the chest.
    if(knit?.over[i]&&knit.skin.closest(p[k],p[k+1],p[k+2],.1)){
      const {nx,ny,nz}=knit.skin
      x=nx*reach;y=ny*reach;z=nz*reach
    }
    // Sleeves cover pullovers, never trousers. Look the same distance
    // through the stack so a second layer cannot extend the probe to the arm.
    // For knit, include crests just inside the jacket. Otherwise a point
    // that clears by a fraction of a millimetre gets no margin at all.
    const scale=knit?1+margin/reach:1
    let lift=0
    for(const tree of sides[i]===1?trees:knit.sleeves){
      const hit=tree.sweep(p[k]+x,p[k+1]+y,p[k+2]+z,-x*scale,-y*scale,-z*scale,0)
      if(hit<1)lift=Math.max(lift,knit?(1-hit)*scale:1-hit+margin/reach)
    }
    p[k]+=x*lift;p[k+1]+=y*lift;p[k+2]+=z*lift
  }
}

// A fine rib can pass between the samples of a coarser coat, especially
// in a crease at the armhole. Check from the inside too. Read the same
// coat for every sample, then lift the three corners of the supporting face.
export function coverKnit(coat,p,{of,rim},{skin,over,sleeves},collar,margin){
  const lift=new Float32Array(of.length),t=coat.triangles
  const free=i=>over[i]||collar[i]||rim[of[i]]
  let changed=false
  for(const {positions:q} of sleeves)for(let k=0;k<q.length;k+=3){
    if(!coat.closest(q[k],q[k+1],q[k+2],.018))continue
    const gap=gapOf(coat),d=gap+margin
    if(d<=0||beside(coat,gap)>.004**2)continue
    const {face,dx,dy,dz,nx,ny,nz}=coat
    if(free(t[face])||free(t[face+1])||free(t[face+2]))continue
    const x=q[k]-dx,y=q[k+1]-dy,z=q[k+2]-dz
    // Ignore the far wall of the sleeve, and knit already covered by
    // another panel. Leave space between the sleeve and the ribs.
    if(!skin.closest(x,y,z,.12)||nx*skin.nx+ny*skin.ny+nz*skin.nz<0)continue
    if(coat.sweep(q[k],q[k+1],q[k+2],.11*skin.nx,.11*skin.ny,.11*skin.nz,0,null,'edge')<1)continue
    if(skin.sweep(x,y,z,.065*nx,.065*ny,.065*nz,0)<1)continue
    for(let j=face;j<face+3;j++){
      const i=t[j],a=3*i
      if(lift[i]>=d)continue
      lift[i]=d;changed=true
      p[a]=coat.positions[a]+d*nx
      p[a+1]=coat.positions[a+1]+d*ny
      p[a+2]=coat.positions[a+2]+d*nz
    }
  }
  return changed
}

// Even a smooth outward lift can cross the narrow gap between an arm
// and the ribs. A sleeve can also run into a waistband before it reaches
// the hip. Stop just short of the first surface along the actual move.
export function limitLift(before,p,skin,barriers){
  let changed=false
  for(let k=0;k<p.length;k+=3){
    const x=p[k]-before[k],y=p[k+1]-before[k+1],z=p[k+2]-before[k+2]
    const distance=Math.hypot(x,y,z)
    if(distance<.0001)continue
    const scale=1+.004/distance
    const sweep=tree=>tree.sweep(before[k],before[k+1],before[k+2],x*scale,y*scale,z*scale,.003)*scale
    let hit=sweep(skin),block=1
    for(const tree of barriers)block=Math.min(block,sweep(tree))
    // A snap has an underside. On the way out from the shoulder, cross
    // it to clear the top of the snap. Only stop on approach to the body.
    if(block<hit&&block<1&&skin.closest(p[k],p[k+1],p[k+2],.12)&&
      x*skin.nx+y*skin.ny+z*skin.nz<=0)hit=block
    if(hit>=1)continue
    p[k]=before[k]+x*hit;p[k+1]=before[k+1]+y*hit;p[k+2]=before[k+2]+z*hit
    changed=true
  }
  return changed
}
// Lift the coat off whatever still stands out below it.
export function clearCovered(p,of,trees,margin,skip,half){
  for(let i=0;i<of.length;i++)if(!skip[i]){
    const k=3*i
    for(let pass=0;pass<2;pass++)each(of[i],trees,t=>{
      // The cuff and sleeve are solved separately and can swing to opposite
      // sides of the same wrist. Only extend the reach for that wrist's cuff.
      const sleeve=t===trees.arms&&trees.cuffs
      if(!t.closest(p[k],p[k+1],p[k+2],sleeve?.04:.012))return
      const cuff=sleeve&&trees.cuffs[t.triangles[t.face]]
      if(cuff&&cuff!==half(i))return
      const gap=gapOf(t)
      if(gap>=margin||!cuff&&gap<-.012||beside(t,gap)>margin*margin)return
      const d=margin-gap
      p[k]+=t.nx*d;p[k+1]+=t.ny*d;p[k+2]+=t.nz*d
    })
  }
}

// Lined cloth moves as a whole. Share a push evenly instead of creasing where
// it is strongest, and leave out what lies out of sight.
export function evenPush(before,p,{of,edges},skip,passes){
  const n=of.length,push=new Float32Array(3*n),sum=new Float32Array(3*n),count=new Float32Array(n)
  for(let i=0;i<n;i++)if(of[i]===i&&!skip(i))for(let c=0;c<3;c++)push[3*i+c]=p[3*i+c]-before[3*i+c]
  while(passes--){
    sum.set(push);count.fill(1)
    for(let k=0;k<edges.length;k+=2){
      const i=edges[k],j=edges[k+1]
      if(skip(i)||skip(j))continue
      count[i]++;count[j]++
      for(let c=0;c<3;c++){sum[3*i+c]+=push[3*j+c];sum[3*j+c]+=push[3*i+c]}
    }
    for(let i=0;i<n;i++)for(let c=0;c<3;c++)push[3*i+c]=sum[3*i+c]/count[i]
  }
  for(let i=0;i<n;i++)if(!skip(of[i]))for(let c=0;c<3;c++)p[3*i+c]=before[3*i+c]+push[3*of[i]+c]
}

// Stiff cloth bridges a waistband or a cuff below it. Spread each push over
// the cloth around it, so the edge of an inner layer does not print through.
// A waistband that stands well off the body needs a longer slope than a cuff.
export function easePush(before,p,{of,edges},passes){
  const n=of.length,push=new Float32Array(3*n),sum=new Float32Array(3*n),count=new Uint16Array(n)
  for(let i=0;i<n;i++){
    const a=3*i,b=3*of[i],x=p[a]-before[a],y=p[a+1]-before[a+1],z=p[a+2]-before[a+2]
    if(x*x+y*y+z*z<=push[b]**2+push[b+1]**2+push[b+2]**2)continue
    push[b]=x;push[b+1]=y;push[b+2]=z
  }
  let most=0
  for(let k=0;k<3*n;k+=3)most=Math.max(most,push[k]**2+push[k+1]**2+push[k+2]**2)
  // Round off a high crest at the end, and start it higher to allow for that.
  const reach=clamp(Math.sqrt(most)/.006,1,5),free=passes==null?Math.round(2*(reach-1)):0
  passes??=Math.round(26*reach)
  if(free)for(let k=0;k<3*n;k+=3){
    const size=Math.hypot(push[k],push[k+1],push[k+2]),more=1+.006*clamp((size-.003)/.007,0,1)/(size||1)
    push[k]*=more;push[k+1]*=more;push[k+2]*=more
  }
  const least=push.slice()
  for(const i of edges)count[i]++
  while(passes--){
    sum.fill(0)
    for(let k=0;k<edges.length;k+=2){
      const a=3*edges[k],b=3*edges[k+1]
      for(let j=0;j<3;j++){sum[a+j]+=push[b+j];sum[b+j]+=push[a+j]}
    }
    for(let i=0;i<n;i++)if(count[i]){
      const k=3*i,c=.98/count[i]
      let x=sum[k]*c,y=sum[k+1]*c,z=sum[k+2]*c
      const [u,v,w]=[least[k],least[k+1],least[k+2]],need=u*u+v*v+w*w
      const lack=need&&passes>=free?Math.max(0,1-(x*u+y*v+z*w)/need):0
      push[k]=x+lack*u;push[k+1]=y+lack*v;push[k+2]=z+lack*w
    }
  }
  for(let i=0;i<n;i++)for(let j=0;j<3;j++)p[3*i+j]=before[3*i+j]+push[3*of[i]+j]
}
