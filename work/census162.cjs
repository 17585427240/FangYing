'use strict';
const assert=require('node:assert/strict');
require('./engine162.cjs');
const size=[256,128,128],count=size.reduce((x,y)=>x*y),mb=1048576;
function check(bits,air,broken){
 const mask=(1<<bits)-1,n=mask+1-(broken?1:0);
 const hits=new Float64Array(n),initial=new Float64Array(n),rows=new Uint32Array(count>>>15);
 const bytes=new Uint32Array(count*bits/32),local=new Uint8Array(count);
 let first=-1,last=-1,len=0;
 for(let i=0,x=0,y=0,z=0;i<count;i++){
   const a=i%256,b=i>>>15,c=(i>>>8)&127;
   let code=((a&31)*13+(b&31)*7+(c&31)*3+(a>>>6))%n;
   // Same samples in the dictionary bucket but one different interior cell.
   if(a===169&&b===71&&c===47)code=broken?mask:(code+1)%n;
   local[i]=code;
   const pos=i*bits,j=pos>>>5,shift=pos&31;
   bytes[j]|=code<<shift;
   if(shift+bits>32)bytes[j+1]|=code>>>(32-shift);
   if(!code&&air)continue;
   if(!hits[code]++)initial[code]=i;
   if(first<0)first=i;last=i;len++;
   rows[(b>>5)*32+(c>>5)*8+(a>>5)]|=1<<(b&31);
 }
 const view=new DataView(new ArrayBuffer(bytes.byteLength));
 for(let i=0;i<bytes.length;i++)view.setUint32((i^1)*4,bytes[i]);
 const states={byteLength:bytes.byteLength,pool:{get:p=>p.view},pages:[],getUint32:offset=>view.getUint32(offset)};
 for(let i=0;i<view.byteLength;i+=mb)states.pages.push({view:new DataView(view.buffer,i,Math.min(mb,view.byteLength-i))});
 const part={size,region:0,palette:Array.from({length:n},(_,k)=>!k&&air?null:1),states,bits,mask,brickBudget:mb*4,
   rows:new Uint32Array(rows.length),tx:8,tz:4,wantRims:true,first:-1,last:-1,nonAir:0};
 if(broken){assert.throws(()=>scanPackedPart(part),/索引超出调色板范围/);return}
 const result=scanPackedPart(part);
 assert.equal(result.first,first);assert.equal(result.last,last);assert.equal(result.nonAir,len);
 assert.deepEqual(result.hits,hits);assert.deepEqual(result.initial,initial);assert.deepEqual(result.rows,rows);
 if(!air){
  assert.ok(result.brickData);
  assert.equal(result.brickData.cells.length/32768,5);
  for(let i=0;i<count;i++)assert.equal(gridCell(result.brickData,i&255,i>>>15,(i>>8)&127),local[i]);
 }
 for(let k=0;k<4;k++){
   const rim=result.rims[k],len=k<2?128:256;
   for(let y=0;y<128;y++)for(let i=0;i<len;i++){
    const z=k<2?i:k===3?127:0,x=k<2?k?255:0:i;
    assert.equal(rim.keys[rim.codes[y*len+i]],local[(y*128+z)*256+x]);
   }
 }
 console.log('PASS',bits,'bits',air?'air':'solid',result.nonAir);
}
for(let k=2;k<=8;k++){check(k,false,false);check(k,true,false);check(k,false,true)}
console.log('PASS exact per-index counts, first positions, rows, edges, dictionary contents, collision handling & invalid codes');
