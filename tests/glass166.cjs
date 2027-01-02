'use strict';
// Offline fixtures, plus an optional direct check against the external sample.
// No downloads or test data embedded in the client.
const assert=require('node:assert/strict'),fs=require('node:fs'),zlib=require('node:zlib');
const {sample,library}=require('./paths.cjs');
const {opts}=require('./engine162.cjs');
const cat=Buffer.concat,byte=n=>Buffer.from([n]);
function num(method,size,value){const b=Buffer.alloc(size);b[method](value);return b}
const int=v=>num('writeInt32BE',4,v),flt=v=>num('writeFloatBE',4,v),dbl=v=>num('writeDoubleBE',8,v);
const str=s=>{const b=Buffer.from(s);return cat([num('writeUInt16BE',2,b.length),b])};
const tag=(id,key,value)=>cat([byte(id),str(key),value]);
const body=(...parts)=>cat([...parts,byte(0)]);
const compound=(k,...parts)=>tag(10,k,body(...parts));
const list=(k,type,items)=>tag(9,k,cat([byte(type),int(items.length),...items]));
const text=(k,s)=>tag(8,k,str(s)),i32=(k,v)=>tag(3,k,int(v));
const xyz=(x,y,z)=>[i32('x',x),i32('y',y),i32('z',z)];
const vec=(k,values)=>list(k,5,values.map(flt));
function record(pos,spin,dx,scale,mode='center',block='glass',rotX=0){
  return body(text('id','minecraft:block_display'),text('billboard',mode),
    tag(11,'UUID',cat([int(4),int(1),int(pos[0]),int(0),int(0)])),
    list('Pos',6,pos.map(dbl)),compound('block_state',text('Name','minecraft:'+block)),
    compound('transformation',vec('translation',[dx,-1.25,.015]),vec('scale',scale),
    vec('left_rotation',[rotX,0,Math.sin(spin/2),Math.cos(spin/2)]),
    vec('right_rotation',[0,0,0,1])));
}
function fixture(n,records){
  return compound('',i32('Version',7),i32('MinecraftDataVersion',4325),
    compound('Metadata',text('Name','Facing / glass'),compound('EnclosingSize',...xyz(1,1,1))),
    compound('Regions',compound('test',compound('Position',...xyz(-2,3,0)),compound('Size',...xyz(1,1,1)),
      list('BlockStatePalette',10,[body(text('Name','minecraft:air'))]),
      tag(12,'BlockStates',cat([int(1),Buffer.alloc(8)])),
      tag(9,'Entities',cat([byte(10),int(n),...records])),list('TileEntities',10,[]))));
}
const a=record([1,4,2],.017,-1.1,[2.1,3.1,.012]);
const b=record([4,2,1],-1.126,-2.2,[5.3,4.1,.031]);
const fixed=record([12,2,0],0,0,[1,1,1],'fixed','stone');
const tilt=record([1,1,1],.01,0,[1,1,1],'center','glass',.28);
const ordinary=record([2,3,4],.4,-.5,[1,1,1],'center','red_stained_glass');
async function checkReader(lib){
  // A single center-aligned translucent pane follows the ordinary model
  // path and stays oriented on both sides of the scene.
  const mixed=await readLitematic(fixture(3,[a,ordinary,b]));
  const both=makeLargeScene(lib,mixed,opts);
  assert.equal(both.displays,3);assert.equal(both.dense.count,2);
  const pane=makeLargeScene(lib,mixed,{...opts,displayType:'minecraft:red_stained_glass'});
  assert.equal(pane.displays,1);
  for(const [a,p] of [[90,0],[180,45],[322,-87]]){
    const v=viewGeometry(pane,a,p,0),faces=v.templates.flatMap(t=>t.trans);
    assert.equal(faces.length,1);assert(faces[0].f.billboard);
    assert(Math.abs((v.right-v.left)*(v.bottom-v.top)-1-Math.sin(.8))<1e-5);
    const pix=new Uint8ClampedArray(48*48*4),z=new Float32Array(48*48).fill(-Infinity);
    const proj=projectScene(both,{...opts,pitch:p},a,48,48,0);
    paintRows(proj,pix,z,48,48,0,1);
    assert(pix.some((c,i)=>i%4===3&&c>0&&c<255));
  }
  const n=131083,items=Array.from({length:n},(_,i)=>i&1?b:a);
  items[59]=fixed;items[1024]=tilt;items[n-1]=fixed;
  const raw=fixture(n,items),zip=zlib.gzipSync(raw);
  const timing={},hints=[];
  const d=await readLitematic(zip,'fixture',{timing,onDisplay:k=>hints.push(k)});
  assert.equal(d.displayCount,n);assert.equal(d.entityCount,n);
  assert.equal(d.entities.length,1);assert.equal(d.displaySets.length,2);
  assert.deepEqual(hints,['facing']);assert(timing.fastEntities>120000);
  const set=d.displaySets.find(item=>item.facing);
  assert.equal(set.count,n-3);assert.equal(set.pages.length,5);
  assert.equal(d.displaySets.find(item=>!item.facing).count,2);
  assert.deepEqual(d.regions[0].entityMax,[10,7,2]);
  assert.deepEqual(d.regions[0].entityMin,[-1,4,0]);
  let at=0;
  for(const p of set.pages)for(let j=0;j<p.used;j++){
    while(items[at]===fixed||items[at]===tilt)at++;
    const first=items[at++]===a;
    assert.equal(p.xyz[3*j],first?1:4);
    assert.equal(p.delta[3*j],Math.fround(first?-1.1:-2.2));
    assert.equal(p.scale[3*j],Math.fround(first?2.1:5.3));
    assert(Math.abs(p.spin[2*j+1]-Math.sin(first?.017:-1.126))<1e-6);
  }
  const scene=makeLargeScene(lib,d,opts);
  assert.equal(scene.displays,n);assert.equal(scene.dense.count,n-3);
  const sel=makeLargeScene(lib,d,{...opts,displayType:'minecraft:stone'});
  assert.equal(sel.displays,2);
  const one=makeLargeScene(lib,d,{...opts,cutAxis:'x',cutMode:'only',cut:2});
  assert.equal(one.displays,items.filter(v=>v===b).length);
  assert.equal(makeLargeScene(lib,d,{...opts,displays:false}).displays,0);
  await assert.rejects(readLitematic(zip.subarray(0,zip.length-5)));
  await assert.rejects(readLitematic(fixture(1,[a.subarray(0,a.length-10)])));
  await assert.rejects(readLitematic(fixture(16777217,[])),/实体列表/);
  const bad=body(text('id','minecraft:block_display'),tag(9,'Pos',cat([byte(6),int(4000001)])));
  await assert.rejects(readLitematic(fixture(1,[bad])),/NBT 附加列表/);
  console.log('PASS compact pages, split records, mixed NBT, regions, clipping and input guards',timing.fastEntities);
}

// Independent reference: transform the sample point back into each original
// display's local frame, sampling the library texture directly. Neither
// the projected stream, the tree nor the renderer’s atlas participates.
function exhaustive(set,mid,view,u,v,stop,texture){
  const x0=set.pos[0]-mid[0],y0=set.pos[1]-mid[1],z0=set.pos[2]-mid[2];
  let best=-Infinity,pixel=0;
  for(const pg of set.pages){
    const {xyz,delta,spin,scale}=pg;
    for(let i=0,j=0;i<pg.used;i++,j+=3){
      const x=xyz[j]+x0,y=xyz[j+1]+y0,z=xyz[j+2]+z0;
      const near=x*view.nx+y*view.ny+z*view.nz+delta[j+2]+scale[j+2];
      if(near<=best||near<stop)continue;
      const a=u-(x*view.rx+z*view.rz)-delta[j];
      const b=x*view.dx+y*view.dy+z*view.dz-v-delta[j+1];
      const c=spin[i*2],s=spin[i*2+1];
      const h=(c*a+s*b)/scale[j],t=(-s*a+c*b)/scale[j+1];
      if(h<0||h>=1||t<=0||t>1)continue;
      const off=((h*16|0)+16*((1-t)*16|0))*4;
      if(texture[off+3]<80)continue;
      best=near;pixel=off;
    }
  }
  return {best,pixel};
}
let seed=257;
const rand=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
async function rays(lib,real){
  const count=real?1000000:243;
  const source=real?await fs.openAsBlob(sample('hard-4-holes-1000000')):fixture(count,
    Array.from({length:count},(_,j)=>record([j*.008,2+rand()*.25,rand()*1.2],(rand()-.5)*2,-1.1,[1.5+rand(),2.2+rand(),.02])));
  const timing={},d=await readLitematic(source,'holes',{timing,trackFile:true});
  const set=d.displaySets[0],s=makeLargeScene(lib,d,opts);
  assert(set.facing);assert.equal(set.count,count);assert.equal(s.displays,count);
  assert.equal(s.displayMode,'facing');assert(s.proxy.draft.faceCount<200);
  if(real){
    assert.equal(d.blocks.length,1);assert.equal(d.ordinaryEntities,0);assert(timing.fastEntities>950000);
    assert(set.bytes<=58000000);
  }
  const {base}=makeScene(lib,{compilerOnly:true},opts);
  const texture=base({name:'minecraft:glass',props:{},region:0,x:0,y:0,z:0}).faces.find(f=>f.n[2]>.99).t.rgba;
  let samples=0,hits=0;
  for(const [angle,pitch] of [[0,0],[90,0],[135,35.264],[45,35.264],[217,-28],[0,90],[270,-90],[359.7,1]]){
    const view=viewGeometry(s,angle,pitch,0),f=view.facing;
    assert.equal(f,viewGeometry(s,angle,pitch,0).facing);
    assert.equal(f.stream.length,8*count);assert.equal(f.links[7],f.tree.length-2);
    for(let i=0;i<(real?12:160);i++){
      const u=f.left+rand()*(f.right-f.left),v=f.top+rand()*(f.bottom-f.top);
      const stop=i%9? -Infinity:Math.fround((rand()-.5)*85);
      const {best,pixel}=exhaustive(set,s.mid,view,u,v,stop,texture);
      const rgba=new Uint8ClampedArray(4),depth=new Float32Array([stop]);depth.front=new Float32Array([-Infinity]);
      paintFacing({scale:1,tx:.5-u,ty:13.5-v,view},rgba,depth,1,1,13,1);
      if(best===-Infinity){
        assert.equal(rgba[3],0);assert.equal(depth.front[0],-Infinity);
      }else{
        assert(Math.abs(depth.front[0]-best)<.00002,'Depth error at '+[u,v,best,depth.front[0]]);
        assert.deepEqual(rgba,new Uint8ClampedArray([.875*texture[pixel],.875*texture[pixel+1],.875*texture[pixel+2],255]));
        hits++;
      }
      samples++;
    }
  }
  assert(hits>0&&hits<samples);console.log('PASS independent camera-facing rays',count,samples,hits);
}
async function main(){
  const lib=await openLibrary(library());
  await checkReader(lib);
  await rays(lib,false);
  if(process.argv.includes('--million'))await rays(lib,true);
}
main().catch(e=>{console.error(e);process.exitCode=1});
