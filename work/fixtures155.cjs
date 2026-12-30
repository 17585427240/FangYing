'use strict';
// Tiny, deterministic NBT fixtures. No game or external downloads required.
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const out=path.join(__dirname,'display155');
fs.mkdirSync(out,{recursive:true});
const cat=(...a)=>Buffer.concat(a),one=n=>Buffer.from([n]);
const str=s=>{const b=Buffer.from(s);return cat(one(b.length>>8),one(b.length),b)};
const int=n=>{const a=Buffer.alloc(4);a.writeInt32BE(n);return a};
const tag=(type,key,body)=>cat(one(type),str(key),body);
const obj=(key,...a)=>tag(10,key,cat(...a,one(0)));
const number=(k,n)=>tag(3,k,int(n)),text=(k,s)=>tag(8,k,str(s));
const coords=(key,x,y,z)=>obj(key,number('x',x),number('y',y),number('z',z));
const list=(k,items)=>tag(9,k,cat(one(10),int(items.length),...items));
const floats=(k,nums,dbl=false)=>{
  const width=dbl?8:4,b=Buffer.alloc(nums.length*width);
  nums.forEach((v,i)=>dbl?b.writeDoubleBE(v,i*width):b.writeFloatBE(v,i*width));
  return tag(9,k,cat(one(dbl?6:5),int(nums.length),b));
};
function entity(name,pos,transform,rotation,props={},wrapper=false){
  const raw=[text('id','minecraft:block_display'),obj('block_state',text('Name','minecraft:'+name),
    ...(Object.keys(props).length?[obj('Properties',...Object.entries(props).map(([k,v])=>text(k,v)))]:[]))];
  if(transform)raw.push(Array.isArray(transform)?floats('transformation',transform):
    obj('transformation',...Object.entries(transform).map(([k,v])=>floats(k,v))));
  if(rotation)raw.push(floats('Rotation',rotation));
  return cat(floats('Pos',pos,true),...(wrapper?[obj('EntityData',...raw)]:raw),one(0));
}
function region(key,pos,entities,block='air'){
  return obj(key,coords('Position',...pos),coords('Size',-2,1,1),list('Entities',entities),
    list('BlockStatePalette',[cat(text('Name','minecraft:'+block),one(0))]),
    tag(12,'BlockStates',cat(int(1),Buffer.alloc(8))));
}
function fixture(name,...regions){
  const body=obj('',number('Version',7),number('MinecraftDataVersion',4325),obj('Metadata',text('Name','Display '+name)),obj('Regions',...regions));
  const pathName=path.join(out,name+'.litematic');
  fs.writeFileSync(pathName,zlib.gzipSync(body));return pathName;
}
const k=Math.SQRT1_2;
const transforms=fixture('transforms',region('Rotation and scale',[100,40,-20],[
  entity('red_concrete',[0,0,0],{scale:[2,1,1],translation:[0,1,0],left_rotation:[0,0,k,k]}),
  entity('oak_stairs',[1,0,0],{scale:[1,2,1]},[0,0],{facing:'south',half:'bottom',shape:'straight',waterlogged:'false'},true),
  entity('blue_concrete',[2,0,0],[1,0,0,1,0,1.5,0,0,0,0,1,0,0,0,0,1]),
  entity('glass',[6,0,0],{scale:[-1,2,2]}),
  entity('gold_block',[7,0,0],{scale:[1,2,1],right_rotation:[0,0,k,k]},[90,0])
]),region('Separated',[110,45,-22],[entity('stone',[0,0,0])]));
const only=fixture('only',region('No grid',[0,0,0],[entity('diamond_block',[.5,2,.2],{scale:[100,50,24]})]));
function panes(axis,n=129){
  const out=[];
  for(let i=0;i<n;i++){
    const s=[4,4,4],p=[0,0,0];
    s[axis]=.015625;p[axis]=i*.03125;
    out.push(entity(i<n/2?'red_stained_glass':'blue_stained_glass',p,{scale:s}));
  }
  // Reverse the NBT order so sorting by depth cannot accidentally pass.
  return out.reverse();
}
const pure=[0,1,2].map(axis=>fixture('axis'+axis,region('glass',[0,0,0],panes(axis))));
const mixed=fixture('mixed',region('glass',[0,0,0],[...panes(2),
  entity('lime_stained_glass',[0,0,-1],{scale:[4,4,1],left_rotation:[0,0,0,1]}),
  entity('glass',[0,0,-.65],{scale:[4,4,.5]}),
  entity('yellow_concrete',[0,0,-2],{scale:[1.75,4,1]})
]));
const bad=fixture('broken',region('bad',[0,0,0],[
  entity('gold_block',[3,3,3],{scale:[NaN,1,1]}),entity('blue_concrete',[4,4,4],{scale:[1]}),
  entity('diamond_block',[5,5,5],{left_rotation:[0,0,0,0]}),
  entity('iron_block',[0,0,0]),entity('air',[0,0,0])]));
module.exports={out,transforms,only,pure,mixed,bad,panes,fixture,region,entity};
