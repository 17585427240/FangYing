// node --expose-gc tests/reader264.cjs [--limits]
// Exercises the NBT reader independently, without creating large files on disk.
const assert = require('node:assert/strict');
const fs = require('node:fs'), zlib = require('node:zlib');
const {source,sample}=require('./paths.cjs');
require('../src/js/nbt.js');
const read = readLitematic;
const analyze = Function(fs.readFileSync(source('scene'),'utf8') + '\nreturn analyzeFile')();
const packed = {forcePacked:true};
const cat = (...parts) => Buffer.concat(parts);
const one = x => Buffer.from([x]);
function utf(s) { const p=Buffer.from(s); return cat(Buffer.from([p.length>>>8,p.length&255]),p); }
function i32(n) { const p=Buffer.alloc(4); p.writeInt32BE(n); return p; }
const int = (key,n) => cat(one(3),utf(key),i32(n));
const str = (key,s) => cat(one(8),utf(key),utf(s));
const begin = name => cat(one(10),utf(name));
const pos = (n,x,y,z) => cat(begin(n),int('x',x),int('y',y),int('z',z),one(0));
const list = (name,type,n) => cat(one(9),utf(name),one(type),i32(n));
const state = (name='minecraft:stone',v=0) => cat(str('Name',name),begin('Properties'),str('value',String(v)),one(0),one(0));
function data(dims, table, extra = Buffer.alloc(0), before=false, bytesOverride) {
  const bits=Math.max(2,Math.ceil(Math.log2(table.length))), size=Math.abs(dims[0]*dims[1]*dims[2]);
  const len=bytesOverride ?? Math.ceil(size*bits/64)*8;
  const palette=cat(list('BlockStatePalette',10,table.length),...table);
  const start=cat(begin(''),int('Version',7),begin('Regions'),begin('one'),pos('Size',...dims),pos('Position',8,3,-5),
    ...(before?[extra,palette]:[palette,extra]),one(12),utf('BlockStates'),i32(len/8));
  const out=Buffer.alloc(start.length+len+3);
  start.copy(out);
  const words=out.subarray(start.length,start.length+len);
  // Deliberately use BigInt and 64-bit packing as a reference for the 32-bit decoder.
  const add=(i,id)=>{
    const bit=i*bits, j=Math.floor(bit/64)*8, n=BigInt(bit%64), value=BigInt(id)<<n;
    words.writeBigUInt64BE(words.readBigUInt64BE(j)|BigInt.asUintN(64,value),j);
    if (bit%64+bits>64) words.writeBigUInt64BE(words.readBigUInt64BE(j+8)|(value>>64n),j+8);
  };
  return {out,words,bits,size,add};
}
async function same(buffer) {
  const normal=await read(buffer);
  const compact=await read(buffer,'',packed);
  assert(Array.isArray(normal.blocks));
  assert.equal(normal.blocks.length,compact.blocks.length);
  assert.equal(compact.packed.length,compact.regions.length);
  assert.deepEqual(compact.stats,analyze(normal));
  assert.deepEqual(compact.entities,normal.entities);
  for (const r of compact.packed) {
    if(r.states instanceof DataView)assert(r.states.buffer.byteLength<=2**20);
    else assert.equal(r.states.pages.length,Math.ceil(r.states.byteLength/(2**20)));
    assert.equal(r.nonAir,normal.blocks.filter(b=>b.region===r.region).length);
  }
  return normal;
}
async function verify(){
  for(const buf of [Buffer.from(require('../assets/example.json')[1],'base64'),fs.readFileSync(process.env.FY_LARGE_TEST || sample('large-test'))]){
    const d=await same(buf);
    console.log('same:',d.blocks.length,d.entities.length,d.regions.length);
    if(d.blocks.length===269)assert.equal(d.blocks.filter(b=>b.nbt?.front_text).length,13);
  }
  const air=state('minecraft:air'), solid=state();
  for(const bits of [2,3,4,5,6,7,8,9,10,11,16]){
    const table=[air,...Array.from({length:2**(bits-1)},(_,i)=>state(i%2?'sand':'stone',i+1))];
    const sample=data([-113,7,-5],table);
    const expect=[];
    for(let i=0;i<sample.size;i++) {
      if(i<43||i>sample.size-3||i%137<64)continue;
      const index=1+((i*32441+i*i)%(table.length-1));
      sample.add(i,index);expect.push(index);
    }
    const d=await same(zlib.gzipSync(sample.out));
    assert.deepEqual(d.blocks.map(b=>Number(b.props.value)),expect);
    assert.deepEqual(d.regions[0].origin,[-104,3,-9]);
    global.gc?.();
  }
  const invalid=data([1,1,1],[air,solid]);invalid.add(0,3);
  await assert.rejects(read(invalid.out),/调色板/);
  await assert.rejects(read(invalid.out.subarray(0,-4)),/NBT/);
  await assert.rejects(read(data([50001,40000,1],[air,solid],undefined,false,8).out),/方块状态数组不完整/);
  const broken=zlib.gzipSync(invalid.out);broken.writeUInt32LE(512*1024**2+1,broken.length-4);
  await assert.rejects(read(broken),/无法解压|调色板/);
  for(const before of [true,false]){
    const n=825000;
    const record=cat(int('x',0),int('y',0),int('z',0),str('id','minecraft:chest'),list('Items',10,1),str('id','stone'),one(0),one(0));
    const tile=cat(int('x',0),int('y',0),int('z',0),begin('TileNBT'),str('Text1','你好'),one(0),one(0));
    const extra=cat(list('TileEntities',10,n+1),Buffer.alloc(record.length*n,record),tile,list('PendingBlockTicks',3,4100000),Buffer.alloc(4100000*4));
    const sample=data([1024,1,1024],[air,state('oak_sign')],extra,before);
    sample.add(0,1);
    console.time('large tiles');
    const d=await read(sample.out);
    console.timeEnd('large tiles');
    assert.equal(d.blocks[0].nbt.Text1,'你好');
    global.gc?.();
  }
  for(const n of [600000,600001]){
    const d=data([n,1,1],[air,solid]);
    d.words.fill(0x55);
    const result=await read(d.out);
    assert.equal(result.blocks.length,n);
    assert.equal(Array.isArray(result.blocks),n===600000);
  }
  global.gc?.();
  if(process.argv.includes('--limits')){
    {
      const sample=data([1024,513,1024],[air,solid]);
      sample.add(0,1);sample.add(sample.size-1,1);
      const zip=zlib.gzipSync(sample.out,{level:1});
      console.time('gzip >128MiB');
      const d=await read(zip);
      console.timeEnd('gzip >128MiB');
      assert.equal(d.packed[0].nonAir,2);
      assert.equal(d.packed[0].last,sample.size-1);
      assert.deepEqual([d.stats.lo,d.stats.hi],[3,515]);
    }
    global.gc?.();
    {
      const sample=data([2000,1000,1000],[air,solid]);
      sample.words.fill(0x55);
      console.time('2 billion');
      const d=await read(sample.out);
      console.timeEnd('2 billion');
      assert.equal(d.packed[0].nonAir,2e9);
      assert.equal(d.packed[0].last,2e9-1);
      assert.equal(d.stats.materials[0].n,2e9);
    }
    global.gc?.();
    {
      const sample=data([1400,1000,1000],[air,solid,solid,solid,solid]);
      sample.add(sample.size-100,1);sample.add(sample.size-1,4);
      console.time('3-bit >4 billion bits');
      const d=await read(sample.out);
      console.timeEnd('3-bit >4 billion bits');
      assert.equal(d.packed[0].nonAir,2);
      assert.equal(d.packed[0].first,sample.size-100);
      assert.equal(d.packed[0].last,sample.size-1);
      assert.equal(d.stats.materials[0].n,2);
    }
  }
  console.log('PASS');
}
verify().catch(e=>{console.error(e);process.exitCode=1;});
