'use strict';
const {open,opts}=require('./engine162.cjs'),assert=require('node:assert/strict');
// Independent exhaustive slab intersection. No clipping, binning or traversal
// order from the renderer. Keep the nearest 32 hits to avoid a full sort.
function brute(d,ray,n,stop=-Infinity){
  const {boxes:a,bits,atlas}=d;
  const [x,y,z]=ray,i=n.map(v=>Math.abs(v)<1e-8?1e25:1/v),[ix,iy,iz]=i;
  const ax=ix<0?0:4,ay=iy<0?1:5,az=iz<0?2:6;
  const depths=new Float64Array(33).fill(-Infinity),ids=new Uint32Array(33),sides=new Uint8Array(33);
  for(let j=0;j<a.length;j+=8){
    const u=(a[j+ax]-x)*ix,v=(a[j+ay]-y)*iy,w=(a[j+az]-z)*iz;
    const t=Math.min(u,v,w);
    if(t<=depths[31]||t<stop||(a[j+4-ax]-x)*ix>t||(a[j+6-ay]-y)*iy>t||(a[j+8-az]-z)*iz>t)continue;
    let k=31;
    for(;k>0&&depths[k-1]<t;k--){
      depths[k]=depths[k-1];ids[k]=ids[k-1];sides[k]=sides[k-1];
    }
    depths[k]=t;ids[k]=j;sides[k]=t===u?0:t===v?1:2;
  }
  let r=0,g=0,b=0,remain=1;
  for(let k=0;k<32&&remain>=.00001&&Number.isFinite(depths[k]);k++){
    const j=ids[k],axis=sides[k],pos=n[axis]>0;
    const p=ray.map((q,m)=>(q+n[m]*depths[k]-a[j+m])/(a[j+4+m]-a[j+m]));
    const u=axis===0?(pos?1-p[2]:p[2]):axis===1?p[0]:pos?p[0]:1-p[0];
    const v=axis===1?(pos?p[2]:1-p[2]):1-p[1];
    const idx=bits[j+3]*256+Math.min(15,Math.max(0,u*16|0))+Math.min(15,Math.max(0,v*16|0))*16;
    const col=atlas[idx],wt=remain*(col>>>24)/255,lt=axis===0?.77:axis===1?(pos?1.02:.54):.875;
    r+=Math.min(255,(col&255)*lt)*wt;g+=Math.min(255,(col>>>8&255)*lt)*wt;b+=Math.min(255,(col>>>16&255)*lt)*wt;
    remain-=wt;
  }
  const alpha=1-remain;
  return {first:depths[0],out:new Uint8ClampedArray([r/alpha,g/alpha,b/alpha,alpha*255])};
}
let seed=42;
const random=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
async function run(name,million=false){
 const {d,lib}=await open(name);
 // Capture every input before pruning, including ordinary glass. The
 // exhaustive reference must also test boxes absent from the compact GPU data.
 let input,s;
 const original=globalThis.overlapSurfaces;
 try{
  globalThis.overlapSurfaces=(boxes,...args)=>{
    input=boxes.slice();
    return original(boxes,...args);
  };
  console.time('build');
  s=makeLargeScene(lib,d,opts);console.timeEnd('build');
 }finally{globalThis.overlapSurfaces=original}
 const full={boxes:input,bits:new Uint32Array(input.buffer),atlas:s.dense.atlas};
 assert.equal(s.displays,million?1000000:262144);assert.equal(s.count,million?1:4096);assert.equal(s.displayMode,'overlap');
 assert(!s.proxy.dense);assert.equal(s.dense.limit,23);
 assert.equal(s.dense.includesTiles,!million);
 assert.equal(input.length/8,million?1000000:262144+4096);
 assert(s.dense.boxes.length>0&&s.dense.boxes.length<=input.length);
 assert.equal(s.tiles.length,million?1:0);
 if(million){
   assert.equal(d.stats.displayMaterials.length,16);
   assert(s.displayBytes<12*1024*1024);
   assert(s.dense.boxes.length/8<50000);
   console.log('Static bytes',s.displayBytes,'live boxes',s.dense.boxes.length/8,'rectangles',s.dense.clips.length/6);
 }
 let tested=0,seen=0;
 for(const [a,p] of [[0,0],[180,0],[90,0],[270,0],[0,90],[0,-90],[45,35.264],[224,-38],[17,89.987],[135,35.264],[87,12],[58.7,22.1]]){
  const v=viewGeometry(s,a,p,0),n=[v.nx,v.ny,v.nz];
  for(let i=0;i<32;i++){
    const u=v.left+random()*(v.right-v.left),w=v.top+random()*(v.bottom-v.top);
    const ray=[v.rx*u+v.dx*w,v.dy*w,v.rz*u+v.dz*w];
    const stop=i%7===0?Math.fround((random()-.5)*80):-Infinity;
    const {first,out}=brute(full,ray,n,stop);
    const rgba=new Uint8ClampedArray(4),depth=new Float32Array([stop]);depth.front=new Float32Array([-Infinity]);
    paintOverlap({scale:1,tx:.5-u,ty:.5-w,view:v},rgba,depth,1,1,0,1);
    if(Number.isFinite(first))seen++;
    if(rgba.some((x,k)=>x!==out[k])||depth.front[0]!==Math.fround(first)){
       console.log('mismatch',a,p,i,u,w,n,ray,first,depth.front[0],out,rgba);
       throw Error('Direct ray comparison failed');
    }
    tested++;
  }
 }
 console.log('PASS exhaustive ray comparison',tested,seen);
 const filtered=makeLargeScene(lib,d,{...opts,displayType:'minecraft:yellow_stained_glass'});
 assert.equal(filtered.displays,d.stats.displayMaterials.find(m=>m.b.name==='minecraft:yellow_stained_glass').n);
 assert.equal(filtered.displayMode,'overlap');
 const cut=makeLargeScene(lib,d,{...opts,cut:million?-14:0,cutMode:'only',cutAxis:'x'});
 assert(cut.displays>0&&cut.displays<s.displays);
 assert.equal(cut.displayMode,'overlap');
 const hidden=makeLargeScene(lib,d,{...opts,displays:false});
 assert.equal(hidden.displays,0);assert.equal(hidden.count,s.count);
 console.log('PASS material, section and visibility',filtered.displays,cut.displays,hidden.count);
}
(async()=>{
 if(process.argv.includes('--million'))await run('hard-5-tinted-1000000',true);
 else{await run('Overdraw-262k');await run('_test_overdraw_262k')}
})().catch(e=>{console.error(e);process.exitCode=1});
