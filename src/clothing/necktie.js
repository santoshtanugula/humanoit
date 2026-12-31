import {Vector3} from 'three'
import {tieSettings} from './tie-settings.js'
import {jacketClearance} from './suit-jacket.js'
import {clamp,dimensions,draftShirt,measureShirt,mix,ramp,round,shirtLayout,smooth,torsoPose} from './dress-shirt.js'

// All drafting dimensions are millimetres. The knot is a closed tube with its
// rims turned in. Both blades hang out of it, and a band goes around the neck.
const tuck=14,rim=9,band={height:20,gap:5},tailWidth=40,tailShort=85
const quarter=Math.PI/2
const knotShape=(s,k)=>({H:46*k,top:s.knot/2*k,low:s.knot*.31*k,deep:10*k,thin:8.5*k})
// Around a rounded box, starting and ending behind the neck side of the knot.
const round4=v=>Math.sign(v)*Math.abs(v)**.72
const girth=(a,b)=>{
  let sum=0,x=0,y=-b
  for(let i=1;i<=64;i++){
    const f=2*Math.PI*i/64,p=-a*round4(Math.sin(f)),q=-b*round4(Math.cos(f))
    sum+=Math.hypot(p-x,q-y);x=p;y=q
  }
  return sum
}

function plan(body,frame,s,sections){
  const m=measureShirt(body,frame),k=m.scale,d=dimensions(m,{chestEase:125,waistEase:145,collarEase:18,length:0})
  return {m,k,d,knot:knotShape(s,k),waist:waistband(body,frame)}
}
// Height of the waistband of trousers on the unposed body.
function waistband(body,frame){
  const p=frame.restJoints??frame.joints,y=name=>1000*p[3*body.jointNames.indexOf(name)+1]
  return y('thigh_l')+(y('thigh_l')-y('foot_l'))*92/850
}

export function draftTie(body,frame,options={}){
  const tie=tieSettings(options),{m,k,d,knot,waist}=plan(body,frame,tie)
  const panels=[],seams=[]
  const at=(x0,y0)=>(x,y,cx,cy)=>({x:round(x0+x),y:round(y0+y),...(cx==null?{}:{cx:round(x0+cx),cy:round(y0+cy)})})
  // The tip of the front blade just covers the top of the waistband.
  const long=Math.max(150*k,(d.pit.y-knot.H-waist)*1.03+38*k+tie.length)
  const blade=(id,name,x,width,length,neck)=>{
    const p=at(x,0),w=width/2,shoulder=length-w*.98
    panels.push({id,name,placement:'front',layout:{x,y:0},grain:45,spacing:5.5,points:[
      {...p(-neck*.82,-tuck*k),pin:true},p(neck*.82,-tuck*k,neck,0),p(neck*1.3,14*k,mix(neck,w,.42),shoulder*.4),p(w,shoulder),p(0,length),p(-w,shoulder,-mix(neck,w,.42),shoulder*.4),
      p(-neck*1.3,14*k,-neck,0)
    ]})
  }
  blade('blade','Front blade',500,tie.width*k,long,knot.low*.72)
  blade('tail','Tail',760,Math.min(tailWidth,tie.width*.7)*k,Math.max(110*k,long-tailShort*k),knot.low*.6)
  const [up,down]=[girth(knot.top,knot.deep)/2,girth(knot.low,knot.thin)/2],q=at(300,0),r=rim*k
  panels.push({id:'knot',name:'Knot',placement:'front',layout:{x:300,y:0},grain:-32,spacing:5,points:[
    {...q(-up,-r),pin:true},{...q(up,-r),pin:true},{...q(down,knot.H+r),pin:true},{...q(-down,knot.H+r),pin:true}
  ]})
  seams.push({a:{panel:'knot',edge:1},b:{panel:'knot',edge:3,start:1,end:0}})
  const shirt=draftShirt(body,frame),L=shirt.panels.find(p=>p.id==='collarStand').points[2].x-500
  const b=at(500,-120*k),h=band.height*k
  panels.push({id:'band',name:'Neck band',placement:'front',layout:{x:500,y:-120*k},grain:45,spacing:9,points:[
    {...b(band.gap*k,0),pin:true},{...b(L-band.gap*k,0),pin:true},{...b(L-band.gap*k,h),pin:true},{...b(band.gap*k,h),pin:true}
  ]})
  return {kind:'custom',tie,panels,seams,pins:[],spacing:9}
}

// Hang the tie in front of the closed shirt of the unposed wearer, then carry
// it into the pose. The solver keeps this arrangement as its rest shape.
export function tieLayout(pattern,body,frame,fit,sections){
  const s=pattern.tie,{m,k,d,knot}=plan(body,frame,s)
  const rest={...frame,positions:frame.restPositions??frame.positions,joints:frame.restJoints??frame.joints}
  const shirt=draftShirt(body,frame),find=id=>shirt.panels.find(p=>p.id===id)
  const lay=shirtLayout(shirt,body,rest,{},sections),mm=wrap=>(x,y)=>wrap(x,y).multiplyScalar(1000)
  const stand=mm(lay(find('collarStand'))),chest=mm(lay(find('frontLeft')))
  const L=find('collarStand').points[2].x-500,top=22*k
  // The outline of the shirt from the side, below the closed collar.
  const side=[]
  for(let t=top;t>0;t-=4*k){const p=stand(0,-t).lerp(stand(L,-t),.5);side.push({y:p.y,z:p.z})}
  const end=d.hem+d.frontChest
  for(let y=d.frontNeck+4*k;y<end;y+=8*k){
    let row
    for(const x of [0,14*k,28*k]){
      const p=chest(x,y),z=p.z+x*x/(520*k)
      if(!row||z>row.z)row={y:p.y,z}
    }
    side.push(row)
  }
  // Cloth held at the knot bridges every hollow, then hangs straight down
  // from the farthest point.
  const line=[side[0]]
  for(let i=0;i<side.length-1;){
    let best=-1,slope=1e-4
    for(let j=i+1;j<side.length;j++){
      const drop=side[i].y-side[j].y,out=(side[j].z-side[i].z)/Math.max(drop,.1)
      if(drop>0&&out>=slope){slope=out;best=j}
    }
    if(best<0)break
    line.push(side[best]);i=best
  }
  const last=line.at(-1)
  line.push({y:last.y-900*k,z:last.z})
  const step=6*k,path=[]
  for(let i=1,left=0;i<line.length;i++){
    const a=line[i-1],b=line[i],n=Math.hypot(b.y-a.y,b.z-a.z)
    let t=left
    for(;t<n;t+=step)path.push({y:mix(a.y,b.y,t/n),z:mix(a.z,b.z,t/n)})
    left=t-n
  }
  for(let pass=0;pass<14;pass++){
    const old=path.map(p=>({...p}))
    for(let i=1;i<path.length-1;i++)for(const c of ['y','z'])path[i][c]=old[i][c]*.5+.25*(old[i-1][c]+old[i+1][c])
  }
  // A point beside the centre line, at a height above the shirt.
  const point=(x,down,h)=>{
    const along=down+6*k
    const v=clamp(along/step,0,path.length-1.001),i=Math.floor(v),t=v-i,a=path[i],b=path[i+1]
    const dy=b.y-a.y,dz=b.z-a.z,n=Math.hypot(dy,dz)||1,out=h-x*x/(520*k)
    const extra=Math.min(0,along)
    return new Vector3(x,mix(a.y,b.y,t)+out*dz/n+extra*dy/n,mix(a.z,b.z,t)-out*dy/n+extra*dz/n)
  }
  const pose=torsoPose(body,rest,frame,m),metres=wrap=>(dx,dy)=>pose(wrap(dx,dy).multiplyScalar(.001))
  // The skin of the throat twists and stretches as the head turns. A knot does
  // not. Carry it in one piece with the chest, and let go of the blades below.
  const middle=point(0,knot.H/2,knot.deep).multiplyScalar(.001)
  const offset=pose(middle.clone()).sub(middle.clone().applyMatrix4(pose.chest))
  const tied=(p,free=0)=>{
    p.multiplyScalar(.001)
    const whole=p.clone().applyMatrix4(pose.chest).add(offset)
    return free?whole.lerp(pose(p),free):whole
  }
  // A posed torso stretches and folds the middle line of the blades, and cloth
  // does neither. Follow the line at the length of the cut instead, and bridge
  // the crease above the lap of a seated wearer.
  const middleLine=[],free=y=>smooth(ramp(s.knot,s.knot+130*k,y)),first=-30*k
  for(let y=first;y<d.hem+d.frontChest+200*k;y+=step){
    const at=(x,h)=>tied(point(x,knot.H+y,h),free(y)),p=at(0,0)
    middleLine.push({p,side:at(25*k,0).sub(at(-25*k,0)),out:at(0,12*k).sub(p)})
  }
  const held=Math.ceil((s.knot+30*k)/step)
  for(let pass=0;pass<30;pass++){
    const old=middleLine.map(q=>[q.p.clone(),q.side.clone(),q.out.clone()])
    for(let i=held;i<middleLine.length-1;i++)['p','side','out'].forEach((key,c)=>
      middleLine[i][key].copy(old[i][c]).multiplyScalar(2).add(old[i-1][c]).add(old[i+1][c]).multiplyScalar(.25))
  }
  const start=[0]
  for(let i=1;i<middleLine.length;i++)start.push(start[i-1]+middleLine[i].p.distanceTo(middleLine[i-1].p))
  const zero=start[0]-first*.001
  const ribbon=(x,y,h)=>{
    const t=clamp(y*.001+zero,0,start.at(-1)-1e-6)
    let i=start.findIndex(v=>v>t)-1
    const a=middleLine[i],b=middleLine[i+1],w=(t-start[i])/(start[i+1]-start[i])
    const along=b.p.clone().sub(a.p).normalize(),mid=key=>a[key].clone().lerp(b[key],w)
    const side=mid('side');side.addScaledVector(along,-side.dot(along)).normalize()
    const out=side.clone().cross(along);if(out.dot(mid('out'))<0)out.negate()
    return mid('p').addScaledVector(side,x*.001).addScaledVector(out,(h-x*x/(520*k))*.001)
  }
  const hang=(panel,height)=>{
    const blade=panel.id==='blade',deep=knot.deep*.85+1.5*k+(blade?2.4:-2.6)*k
    return (x,y)=>{
      const fade=1-smooth(ramp(0,120*k,y)),half=halfWidth(panel,y),edge=smooth(ramp(half-7*k,half,Math.abs(x)))
      // Pulled together in the knot, the cloth folds in the middle and turns
      // back at its sides. Its pressed edges stay soft further down.
      const h=mix(deep,height*k-1.6*k*edge+fade*(blade?5*k:0),smooth(ramp(-4*k,46*k,y)))
      const fold=s.dimple*.27*k*smooth(ramp(-6*k,14*k,y))*(1-smooth(ramp(18*k,85*k,y)))
      return ribbon(x,y,h+fold*(2.5-6.5*Math.exp(-((x/(6.5*k+.06*y))**2))-3.5*(x/half)**2))
    }
  }
  // The band runs around the collar stand in one even curve, into the knot.
  const loop=Array.from({length:81},(_,i)=>{
    const x=L*i/80,at=y=>stand(x,-y*k),p=at(3+band.height/2),near=1-smooth(ramp(0,38*k,Math.min(x,L-x)))
    const q=p.clone().sub(m.neck).setY(0).normalize()
    p.addScaledVector(q,2.4*k).lerp(point((x<L/2?1:-1)*knot.top*.3,knot.H*.3,3*k),near)
    return {p,up:at(3).sub(at(3+band.height)).normalize().negate()}
  })
  for(let pass=0;pass<40;pass++){
    const old=loop.map(q=>[q.p.clone(),q.up.clone()])
    for(let i=1;i<loop.length-1;i++)['p','up'].forEach((key,c)=>loop[i][key].multiplyScalar(2).add(old[i-1][c]).add(old[i+1][c]).multiplyScalar(.25))
  }
  return panel=>{
    const {id,layout}=panel
    if(!layout)return
    if(id==='blade')return hang(panel,5)
    if(id==='tail')return hang(panel,2.2)
    if(id==='knot')return (dx,dy)=>{
      const t=clamp(dy/knot.H,0,1),r=rim*k,over=Math.max(0,-dy,dy-knot.H)/r
      const wide=halfWidth(panel,dy),f=Math.PI*(1+dx/wide)
      const a=mix(knot.top,knot.low,t)*(1+.05*Math.sin(Math.PI*t)),b=knot.deep*mix(.45,.85,t)+knot.deep*.32*Math.sin(Math.PI*t)
      // Turn the rims over a small radius and in towards the cord inside.
      const turn=Math.sin(Math.min(1,over)*quarter),pull=1-(dy<0?.62:.24)*turn*turn
      const x=-a*pull*round4(Math.sin(f)),h=-b*pull*round4(Math.cos(f))
      const y=clamp(dy,0,knot.H)+(dy<0?-1:dy>knot.H?1:0)*3*k*Math.sin(Math.min(1,over)*Math.PI)
      // The last wrap crosses the front on a slant and pulls one side down.
      const shown=h>0?(1-turn)*h/b:0,slant=x*.09*(1-turn)*t
      const crease=.9*k*Math.exp(-(((x*.8+(y-knot.H*.42)*.6)/(3.2*k))**2))
      return tied(point(x+1.5*k*t,y+slant,b+1.5*k+h-shown*crease))
    }
    if(id==='band')return metres((dx,dy)=>{
      const t=clamp(dx/L*(loop.length-1),0,loop.length-1.001),i=Math.floor(t),a=loop[i],b=loop[i+1]
      return a.p.clone().lerp(b.p,t-i).addScaledVector(a.up.clone().lerp(b.up,t-i),dy-band.height*k/2)
    })
  }
}
function halfWidth({points,layout},y){
  let half=0
  for(let i=0;i<points.length;i++){
    const a=points[i],b=points[(i+1)%points.length],steps=a.cx==null?1:12
    let prev
    for(let j=0;j<=steps;j++){
      const t=j/steps,q=a.cx==null?{x:mix(a.x,b.x,t),y:mix(a.y,b.y,t)}:
        {x:mix(mix(a.x,a.cx,t),mix(a.cx,b.x,t),t),y:mix(mix(a.y,a.cy,t),mix(a.cy,b.y,t),t)}
      if(prev&&(prev.y-layout.y-y)*(q.y-layout.y-y)<=0&&prev.y!==q.y)
        half=Math.max(half,Math.abs(mix(prev.x,q.x,(y+layout.y-prev.y)/(q.y-prev.y))-layout.x))
      prev=q
    }
  }
  return half||1
}

// The two sides, the top, the bottom and the middle of the front of the knot.
export function knotMarks(pattern){
  const panel=pattern.panels.find(p=>p.id==='knot')
  if(!panel)throw Error('A tie needs its knot. Add the necktie from the library again.')
  const {points,layout}=panel,low=Math.min(...points.map(p=>p.y)),high=Math.max(...points.map(p=>p.y)),mid=(low+high)/2
  const wide=halfWidth(panel,mid)/2,edge=(high-low)*.22
  return [[-wide,mid],[wide,mid],[0,low+edge],[0,high-edge],[0,mid]].map(([x,y])=>({panel:'knot',x:layout.x+x,y}))
}

// A tight knot keeps its shape, and so does the fold that it pulls into the top
// of the blades. The rest hangs and swings.
export const tiedCloth=({tie},{id,layout},{y})=>id==='knot'||(id==='blade'||id==='tail')&&y-layout.y<tie.knot*.7

// Give the skin room for a shirt below the tie, for the arrangement and the
// solver only.
export const tieClearance=(body,frame)=>jacketClearance(body,frame,8)
