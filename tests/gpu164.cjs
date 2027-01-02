'use strict';
// Format and allocation invariants only. No external samples or timing data.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {source}=require('./paths.cjs');
for(const name of ['gpuPages','power'])vm.runInThisContext(fs.readFileSync(source(name),'utf8'),{filename:source(name)});

// Independent decoder for the layout consumed by the cull and vertex stages.
function unpack(page,i){
  const dictionary=page[1];
  if(!dictionary)return Array.from(page.subarray(2+3*i,5+3*i));
  if(dictionary===0xffffffff)return [page[2+i*2],page[3+i*2],0];
  const g=2+Math.floor(i/128)*2,word=page[g],aux=page[g+1],lane=i%128;
  const value=page[word%2**24+lane],bits=Math.floor(word/2**24);
  const key=bits===32?value:aux+value%2**bits;
  const index=bits===32?(page[aux+Math.floor(lane/2)]>>>(16*(lane%2)))%65536:Math.floor(value/2**bits);
  return [key,page[dictionary+index*2],page[dictionary+index*2+1]];
}
const capacity=131072,encode=makePieceEncoder(capacity);
function check(n,record){
  const data=new Uint32Array(2+n*3);
  for(let i=0;i<n;i++)data.set(record(i),2+3*i);
  const page=encode(data,n);
  assert.equal(page[0],n);
  assert(page.length<=data.length);
  for(let i=0;i<n;i++){
    const expected=record(i),actual=unpack(page,i);
    for(let j=0;j<3;j++)assert.equal(actual[j],expected[j]>>>0,'run '+i+' field '+j);
  }
  // Rehydrate an arbitrary slice for bounds, near-LOD and software rendering.
  const start=Math.min(n-1,51),count=n-start;
  const tile=readRunTile({data:page,start,n:count,used:count,ao:true,span:true,narrow:false});
  for(let i=0;i<count;i++){
    const [key,shape,ao]=record(i+start);
    assert.equal(tile.pos[i],key&32767);
    assert.equal(tile.lengths[i],((key>>>15)&31)+1);
    assert.equal(tile.ids[i],shape>>>0);
    assert.equal(tile.ao[i],ao>>>0);
  }
  const view=gpuPageLayout(page,new Float32Array(20),256);
  assert.equal(view.size%256,0);assert.equal(view.split%256,0);
  assert(view.size>=view.split+80&&view.split>=page.byteLength);
  return page;
}
assert.throws(()=>encode(new Uint32Array(2),0),RangeError);
assert.throws(()=>encode(new Uint32Array(4),1),RangeError);
assert.throws(()=>encode(new Uint32Array(capacity*3+5),capacity+1),RangeError);
for(const n of [1,2,63,64,65,127,128,129,191,255,256,257,4095,4096,4097,65537]){
  check(n,i=>[0xffffffff-i,i%7,(i%3)*0x1234567]);
  check(n,i=>[0xffffffff,0xffffffff,0xffffffff]);
  check(n,i=>[i%2?0:0xffffffff,0x80000000|(i%5),i%11]);
}
assert.equal(check(31,i=>[i,0x80000000|i,0])[1],0xffffffff);
assert.equal(check(31,i=>[i,i%3,0xffffffff])[1],0);
assert.equal(check(65539,i=>[i,i,0x01000000+i])[1],0);
const typical=check(65537,i=>[((i>>>10)<<20)|((i%32)<<15)|(i&32767),i%24,(i%8)<<18]);
assert(typical.byteLength<65537*6);
check(65537,i=>[i%137===0?0xffffffff:((i>>>4)<<20)|(i&32767),i%2100,i%9]);
check(capacity,i=>[(Math.imul(i,1664525)+1013904223)>>>0,i%101,(i%61)<<20]);
// The same scratch allocator must be safe after wide, failed or short pages.
check(1961,i=>[i*31,0x80000000|i%3,1<<22]);
const simple=check(512,i=>[i,5,0]);
const tile=readRunTile({data:simple,start:123,n:302,used:302,narrow:true,span:false,ao:false});
assert(tile.ids instanceof Uint16Array);
assert.equal(tile.lengths,null);assert.equal(tile.ao,null);
assert.equal(tile.pos.at(-1),424);
console.log('PASS GPU and CPU page round trip, high bits, partial groups, aligned windows and fallbacks');

const MiB=1048576;
const state={limits:{maxStorageBufferBindingSize:128*MiB,maxTextureDimension2D:16384}};
const fast=cachePolicy({ram:32768,free:20000,video:8192},'fast',null,16,8);
assert(fast&&fast.frames<=64&&fast.targets<=128);
assert.equal(cachePolicy({ram:16384,free:600,video:8192},'fast',null,16,8),null);
assert.equal(cachePolicy({ram:32768,free:20000,video:8192},'balanced',null,16,8),null);
for(const boost of [fast,null,{...fast,samples:2,targets:48,reduced:true}]){
  for(const [w,top] of [[263,799],[913,1147],[1920,1080],[2048,2048],[4096,4825],[8192,8192]]){
    for(const ss of [1,2])for(const kind of ['plain','glass','stack','grid','overlap']){
      const grid=kind==='grid',blend=kind==='glass';
      const model={maxFaces:2**21,stack:kind==='stack',dense:grid||kind==='overlap'};
      const scene={gridCount:grid?17:0,displayMode:kind};
      const plan=gpuStripPlan(state,model,{grid,blend},{boost},w,top,ss,scene);
      assert.equal(plan.plain,kind==='plain');
      assert(Number.isInteger(plan.rows)&&plan.rows>0&&plan.rows<=top);
      assert(plan.limit*16<=state.limits.maxStorageBufferBindingSize);
      const pixels=w*plan.rows,sub=pixels*ss*ss;
      const focus=4*Math.ceil(w/4)*Math.ceil(plan.rows/4);
      const target=(grid?0:(plan.plain?8:12)*sub+8*model.maxFaces)+
        2*(pixels*4+focus)+128+(grid||plan.plain?0:plan.limit*16);
      assert(target<=(boost?.targets||64)*MiB,kind+' exceeded the working set');
      let coverage=0;
      for(let y=0;y<top;y+=plan.rows)coverage+=Math.min(plan.rows,top-y);
      assert.equal(coverage,top);
    }
  }
}
console.log('PASS GPU allocation budgets, partial rows, 1x/2x sample grids through 8192 px');
