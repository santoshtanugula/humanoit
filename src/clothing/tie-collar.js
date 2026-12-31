import {Vector3} from 'three'
import {clearTurned,easePush} from './loose-cover.js'

// A shirt collar opens beside the knot of a tie. Its front edges go over the
// shoulders of the knot where it is thin, and stand beside it and the blade
// further down.
const reach=.03
export function spreadCollar(p,on,{marks,positions,tree},links,chest){
  const [left,right,top,low,front]=marks.map(i=>new Vector3().fromArray(positions,3*i))
  const centre=left.clone().lerp(right,.5),side=right.sub(left),half=side.length()/2,up=top.clone().sub(low),tall=up.length()
  side.normalize();up.addScaledVector(side,-up.dot(side)).normalize()
  const out=side.clone().cross(up)
  if(out.dot(front.sub(centre))<0)out.negate()
  const v=new Vector3(),q=new Vector3(),n=links.of.length
  const hit=(v,x)=>{
    q.copy(v).addScaledVector(side,x).addScaledVector(out,reach)
    const t=tree.sweep(q.x,q.y,q.z,-2*reach*out.x,-2*reach*out.y,-2*reach*out.z,0)
    return t===1?null:reach-2*reach*t
  }
  const collar=Array.from({length:n},(_,i)=>i).filter(on)
  for(const passes of [14,5]){
    const before=p.slice()
    for(const i of collar){
      v.fromArray(p,3*i)
      const d=v.clone().sub(centre),x=d.dot(side),y=d.dot(up),z=d.dot(out)
      if(Math.abs(x)>2*half||y>tall||y<-2.5*tall||z<-.03)continue
      const lift=hit(v,0)
      const below=y<-.6*tall
      if(lift==null||lift<(below?-.02:-.0016))continue
      // Find the side of the knot at this height.
      let step=0
      while(step<2*half&&hit(v,Math.sign(x)*step)!=null)step+=.001
      const t=Math.min(1,Math.max(0,(lift-.004)/.005)),beside=below?1:t*t*(3-2*t)
      v.addScaledVector(out,(lift+.0018)*(1-beside)).addScaledVector(side,Math.sign(x)*(step+.0005)*beside).toArray(p,3*i)
    }
    easePush(before,p,links,passes)
    // The stand and the front keep their place.
    for(let i=0;i<n;i++)if(!on(i))p.set(before.subarray(3*i,3*i+3),3*i)
    clearTurned(p,new Uint8Array(n).fill(2),on,chest,.003)
  }
}

// A tie is lined and stays a flat strip, so its tip goes over the folds in the
// lap of a seated wearer. Lift its middle line off the trousers, then hang the
// strip on the new line at its own length.
const pitch=.008,far=.12
export function layTip(p,ids,flat,trees,margin){
  const n=Math.ceil(Math.max(...ids.map(i=>flat[2*i+1]))/pitch)+2
  const rows=Array.from({length:n},()=>({n:0,p:new Vector3(),x:0,xx:0,xp:new Vector3(),half:0})),v=new Vector3()
  for(const i of ids){
    const x=flat[2*i],r=rows[Math.max(0,Math.round(flat[2*i+1]/pitch))]
    v.fromArray(p,3*i)
    r.n++;r.p.add(v);r.x+=x;r.xx+=x*x;r.xp.addScaledVector(v,x);r.half=Math.max(r.half,Math.abs(x))
  }
  const line=[],spread=rows.map(r=>{
    const wide=r.xx-r.x*r.x/(r.n||1)
    return wide>1e-7?r.xp.addScaledVector(r.p,-r.x/r.n).divideScalar(wide):null
  })
  rows.forEach((r,j)=>{
    const last=line.at(-1),side=spread[j]??last?.side??spread.find(Boolean)
    line.push({side:side.clone(),half:r.half,
      p:r.n?r.p.divideScalar(r.n).addScaledVector(side,-r.x/r.n):last.p.clone().add(last.p).sub(line.at(-2)?.p??last.p)})
  })
  const even=(list,key,passes)=>{
    while(passes--){
      const old=list.map(q=>q[key].clone())
      for(let j=1;j<list.length-1;j++)list[j][key].copy(old[j]).multiplyScalar(2).add(old[j-1]).add(old[j+1]).multiplyScalar(.25)
    }
  }
  const frames=list=>{
    even(list,'p',2);even(list,'side',4)
    list.forEach((q,j)=>{
      q.along=list[Math.min(j+1,list.length-1)].p.clone().sub(list[Math.max(j-1,0)].p).normalize()
      q.side.addScaledVector(q.along,-q.side.dot(q.along)).normalize()
      q.out=q.along.clone().cross(q.side)
    })
    return list
  }
  frames(line)
  const need=line.map(({p:c,side,out,half})=>{
    let most=0
    for(const x of [-1,-.5,0,.5,1]){
      v.copy(c).addScaledVector(side,x*half).addScaledVector(out,far)
      for(const tree of trees){
        const t=tree.sweep(v.x,v.y,v.z,-far*out.x,-far*out.y,-far*out.z,0)
        if(t<1)most=Math.max(most,far*(1-t)+margin)
      }
    }
    return most
  })
  if(!need.some(Boolean))return false
  // Bridge from one crest to the next, and rise to the first one gradually.
  const lift=need.slice()
  for(let pass=0;pass<60;pass++)for(let j=0;j<n;j++)
    lift[j]=Math.max(need[j],.48*((lift[j-1]??0)+(lift[j+1]??lift[j])))
  lift[0]=lift[1]=0
  const over=line.map(({p:c,side,out},j)=>({p:c.clone().addScaledVector(out,lift[j]),side:side.clone()}))
  even(over,'p',6)
  const length=[0]
  for(let j=1;j<n;j++)length.push(length[j-1]+over[j].p.distanceTo(over[j-1].p))
  let own=0
  const hung=frames(line.map(({p:c},j)=>{
    if(j)own+=c.distanceTo(line[j-1].p)
    let i=length.findIndex(t=>t>own)-1
    if(i<0)i=n-2
    const t=(own-length[i])/(length[i+1]-length[i])
    return {p:over[i].p.clone().lerp(over[i+1].p,t),side:over[i].side.clone().lerp(over[i+1].side,Math.min(1,t))}
  }))
  const at=(list,y)=>{
    const u=Math.min(n-1.001,Math.max(0,y/pitch)),j=Math.floor(u)
    return key=>list[j][key].clone().lerp(list[j+1][key],u-j)
  }
  for(const i of ids){
    const y=flat[2*i+1],from=at(line,y),to=at(hung,y),d=v.fromArray(p,3*i).sub(from('p')).clone()
    to('p').addScaledVector(to('side'),d.dot(from('side'))).addScaledVector(to('out'),d.dot(from('out'))).addScaledVector(to('along'),d.dot(from('along'))).toArray(p,3*i)
  }
  return true
}
