'use strict';
const {open,opts}=require('./engine162.cjs'),assert=require('node:assert/strict');
open('TuffViewer_DDA_Hell_20MB').then(({lib,d})=>{
 const settings={...opts,yaw:45,pitch:35.264389682754654,zoom:256};
 console.time('makeGrid');
 const scene=makeGridScene(lib,d,settings);
 console.timeEnd('makeGrid');assert.ok(scene);
 const {dense:{grid:g},faceCount,displayBytes,gridCount,count}=scene;
 console.log({faceCount,displayBytes,gridCount,count});
 for(const r of d.packed){
  const [sx,sy,sz]=r.size,[ox,oy,oz]=r.origin,kernel=voxelKernel(null);
  if(prepareVoxel(kernel,{...r,sx,sy,sz},true)!==0)throw Error('prepare');
  const view=new DataView(kernel.data.buffer,kernel.data.byteOffset);
  const ord=[];
  for(const id of d.packed[0].filled)ord[id]=id;
  let seed=17;
  for(let i=0;i<65536;i++){
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    const j=seed>>6&67108863,bit=j*r.bits;
    const value=(view.getUint32(bit>>>3,true) >>> (bit&7))&63;
    assert.equal(gridCell(g,ox+(j&511),oy+(j>>>18),oz+((j>>>9)&511)),ord[value]);
  }
 }
 console.time('cut');
 const sub=makeGridScene(lib,d,{...settings,cutAxis:'z',cutMode:'only',cut:792,region:5,signal:false});
 assert.equal(sub.count,512*256);
 console.timeEnd('cut');
 if(typeof prepareGridView==='function'){
   const proj=projectScene(scene,settings,45,2168,1003,0);
   console.time('bins');
   const [index,faces]=prepareGridView(proj.view);console.timeEnd('bins');
   console.log({index:index.byteLength,faces:faces.byteLength,scale:proj.scale});
 }
}).catch(e=>{console.error(e);process.exitCode=1});
