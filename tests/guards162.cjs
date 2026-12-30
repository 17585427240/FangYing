'use strict';
const path=require('node:path'),{library,outputDir}=require('./paths.cjs');
const fs=require('node:fs'),zlib=require('node:zlib'),assert=require('node:assert/strict');
const {opts}=require('./engine162.cjs');
const {entity,region,fixture}=require('./fixtures155.cjs');
const raw=zlib.gunzipSync(fs.readFileSync(fixture('seed162',region('Glass',[-2,0,-7],[]))));
const len=raw.indexOf('Entities')+9;
function body(n,payload,type=10){
 const header=raw.subarray(0,len+4);
 const a=Buffer.from(header);
 a[len-1]=type;a.writeInt32BE(n,len);
 return Buffer.concat([a,payload,raw.subarray(len+4)]);
}
async function read(buf){return await readLitematic(buf,'test.litematic',{forcePacked:true})}
(async()=>{
 for(const [n,t,msg] of [[-1,10,'列表长度或类型无效'],[1,0,'列表长度或类型无效'],[1,14,'列表长度或类型无效'],[16777217,10,'投影实体列表超过']]){
   await assert.rejects(()=>read(body(n,Buffer.alloc(0),t)),new RegExp(msg));
 }
 await assert.rejects(()=>read(body(5890000,Buffer.alloc(0)).subarray(0,len+4)));
 console.log('PASS invalid types, negative, excessive and truncated entity lists');
 const count=524289,items=[
   entity('red_stained_glass',[0,0,0],{scale:[8,8,1/131072]}),
   entity('blue_stained_glass',[0,0,0],{scale:[8,8,1/131072]})
 ];
 const packed=Buffer.alloc(Math.ceil(count/2)*items[0].length+Math.floor(count/2)*items[1].length);
 let off=0;
 for(let k=0;k<count;k++){
   const tmp=items[+(k>count/2)];
   tmp.writeDoubleBE(k/65536,27);
   tmp.copy(packed,off);
   off+=tmp.length;
 }
 assert.equal(off,packed.length);
 const bytes=zlib.gzipSync(body(count,packed),{level:1});
 fs.writeFileSync(path.join(outputDir('v162'),'stack524289.litematic'),bytes);
 const d=await read(bytes);
 assert.equal(d.displayCount,count);
 const lib=await openLibrary(library());
 const m=makeLargeScene(lib,d,opts,()=>{},128*1048576,'single');
 assert.equal(m.displays,count);assert.equal(m.stack.count,count);
 const {shift,mask,words,nodes}=m.stack;
 assert.equal(words[7],shift);assert.ok(shift>20);
 for(const rev of [0,1]){
   let node=1,seen=0,high=0,visited=0,prev=-Infinity;
   while(node){
     assert.ok(++visited<count*2);
     assert.ok(8*node+7<words.length);
     high=Math.max(high,node);
     const j=node*8,slot=words[j+3]>>>shift;
     if(!slot){node=node*2+rev;continue}
     const depth=nodes[j+2]*(rev?-1:1);
     assert.ok(depth>prev);prev=depth;
     assert.equal(slot,(rev?count-1-seen:seen)>count/2?2:1);
     seen++;node=words[j+(rev?7:3)]&mask;
   }
   assert.equal(seen,count);assert.ok(high>=1048576);
   const width=49,height=49;
   const p=projectScene(m,opts,rev?180:0,width,height,0);
   const img=new Uint8ClampedArray(4*width*height),z=new Float32Array(width*height).fill(-Infinity);
   paintRows(p,img,z,width,height,0,1);
   const middle=(width*height>>1)*4;
   assert.ok(img[middle+(rev?2:0)]>img[middle+(rev?0:2)]);
   console.log('PASS layer stack traversal',{rev,seen,visited,high,shift});
 }
})().catch(e=>{console.error(e);process.exitCode=1})
