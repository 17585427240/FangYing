'use strict';
const {open,opts}=require('./engine162.cjs');
const assert=require('node:assert/strict');
async function run(){
 const {d,lib}=await open('小鸟游星野');
 const packed=displaySelection(d,opts);
 const comp=makeScene(lib,{compilerOnly:true},opts);
 console.time('check');const ok=denseDisplay(packed,comp.base);console.timeEnd('check');assert.ok(ok);
 console.time('full');const s=makeLargeScene(lib,d,opts);console.timeEnd('full');
 const {low,high,meta,words,rects,cells,atlas}=s.dense;
 console.log('scene',s.displays,s.instances,s.missing,s.displayMode,s.displayBytes,s.mid,low,high,meta,words[7],words[8],words[9]);
 const size=words[8]*words[9];
 const used=new Uint32Array(d.displayCount+1);
 for(const id of cells)used[id]++;
 for(let k=1;k<used.length;k++)assert.equal(used[k],(rects[k*3+1]&65535)*(rects[k*3+1]>>>16));
 assert.equal(d.displayCount,s.displays);assert.equal(s.displayMode,'sheet');assert.equal(s.faceCount,6*s.displays);
 assert.equal(s.proxy.draft.instances,1);assert.equal(s.proxy.draft.faceCount,6);assert(!s.proxy.dense);
 console.log('PASS all rectangles and coverage, holes',used[0],size);
 function draw(angle,pitch,width,height,zoom=1){
  const p=projectScene(s,{...opts,pitch,zoom},angle,width,height,0),rgba=new Uint8ClampedArray(width*height*4);
  const depth=new Float32Array(width*height).fill(-Infinity);depth.front=new Float32Array(width*height).fill(-Infinity);
  console.time('CPU');paintRows(p,rgba,depth,width,height,0,1);console.timeEnd('CPU');
  let total=0,alpha=0,front=0;
  for(let i=0;i<depth.length;i++){
   if(rgba[4*i+3]){alpha++;total+=rgba[4*i]+rgba[4*i+1]+rgba[4*i+2]}
   if(depth.front[i]>-Infinity)front++;
  }
  console.log('view',angle,pitch,zoom,p.scale,alpha,total/alpha,front);
  assert.equal(alpha,front);assert(alpha>0);assert(total>0);
 }
 for(const [a,p,z] of [[180,0,1],[0,0,1],[145,35,1],[180,0,128],[90,0,64],[90,90,64]])draw(a,p,1024,768,z);
 const filt=makeLargeScene(lib,d,{...opts,displayType:'minecraft:white_stained_glass'});
 assert.equal(filt.displays,1235902);assert.equal(filt.displayMode,'sheet');
 const cut=makeLargeScene(lib,d,{...opts,cut:1,cutMode:'only'});
 assert.equal(cut.displayMode,'sheet');assert(cut.displays>0&&cut.displays<d.displayCount);
 const empty=makeLargeScene(lib,d,{...opts,displays:false});
 assert.equal(empty.faceCount,0);
 console.log('PASS filters',filt.displays,cut.displays,process.memoryUsage());
}
run().catch(e=>{console.error(e);process.exitCode=1});
