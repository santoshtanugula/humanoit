// Millimetres as [min, max, default]. Width is the widest part of the front
// blade, and knot the width of the knot at its top.
export const tieFits={
  Slim:{width:62,knot:38},
  Classic:{width:82,knot:44},
  Wide:{width:94,knot:52}
}
export const tieRanges={width:[45,115,82],length:[-160,120,0],knot:[32,64,44],dimple:[0,8,5]}
export function tieSettings(input={}){
  return Object.fromEntries(Object.entries(tieRanges).map(([k,[a,b,v]])=>
    [k,Number.isFinite(input[k])?Math.max(a,Math.min(b,input[k])):v]))
}
