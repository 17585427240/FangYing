'use strict';
const fs=require('fs'),assert=require('assert/strict'),vm=require('vm');
process.chdir(__dirname);
const code=fs.readFileSync('nbt.js','utf8').replace('  class StatePages {','  globalThis.PagePool=PagePool; class StatePages {');
vm.runInThisContext(code);
const codec=fs.readFileSync('page.wasm').toString('base64');
let seed=417;
const next=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
for(const wasm of [true,false]){
 globalThis.fyPageCodec=wasm?codec:null;
 const pool=new PagePool(3,true);
 assert.equal(!!pool.codec,wasm);
 let raw=0,repeat=0,constant=0;
 for(const length of [8,16,24,56,120,16376,16384,16400,65576,1048472,1048568,1048576]){
   for(let mode=0;mode<7;mode++){
     const b=new Uint32Array(length/4);
     for(let j=0;j<b.length;j++){
       let pattern=0;
       if(mode===1)pattern=j%2===0?0xe799ba84:0x1b33ab2b;
       if(mode===2)pattern=j%17;
       if(mode===3)pattern=j%931<6?next():0;
       if(mode===4)pattern=next();
       if(mode===5)pattern=0xaf1dff04;
       if(mode===6)pattern=j>>>3;
       b[j]=pattern;
     }
     const bytes=new Uint8Array(b.buffer);
     pool.buffer.set(bytes);
     const p=pool.seal(bytes.length);
     if(p.constant){
       constant++;const d=new DataView(b.buffer);
       for(let i=0;i<bytes.length;i+=8){
         assert.equal(p.hi,d.getUint32(i));assert.equal(p.lo,d.getUint32(i+4));
       }
     }else{
       if(p.packed)repeat++;else raw++;
       const v=pool.get(p);
       assert(Buffer.from(v.buffer,v.byteOffset,v.byteLength).equals(Buffer.from(bytes)));
     }
   }
 }
 console.log('PASS',{wasm,raw,repeat,constant});
}
