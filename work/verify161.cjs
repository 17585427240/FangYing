'use strict';
// node --expose-gc work/verify161.cjs [--boundary]
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),z=require('node:zlib');
const base=path.join(__dirname,'v161'),MiB=1048576;
fs.mkdirSync(base,{recursive:true});
require('./bulk.js');require('./nbt.js');
globalThis.fyPageCodec=fs.readFileSync(path.join(__dirname,'page.wasm')).toString('base64');
let seed=161;
const next=()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
function noisy(n){const data=Buffer.alloc(n);for(let i=0;i<n;i++)data[i]=next()>>>24;return data}
async function inflate(gz,step,expect){
  let pos=step,used=0;
  const r=fyRunReader(gz.subarray(0,step),gz.length,()=>{
    const b=gz.subarray(pos,pos+step);pos+=step;return b;
  });
  for(;;){
    const {done,value}=await r.read();if(done)break;
    assert(value.length&&value.length<=MiB);
    if(expect)assert.equal(expect.subarray(used,used+value.length).compare(value),0,'mismatch at '+used);
    if(value.fyByte!=null)assert.equal(Buffer.alloc(value.length,value.fyByte).compare(value),0);
    used+=value.length;
  }
  if(expect)assert.equal(used,expect.length);
  assert.equal(used,r.metrics.output);
  return r.metrics;
}
async function differential(){
  const history=noisy(32111);
  const complex=Buffer.concat([noisy(2110235),Buffer.alloc(2311999,255),history,history,Buffer.alloc(1102097),noisy(191),Buffer.alloc(250766,19)]);
  const samples=[Buffer.alloc(0),Buffer.from('A'),Buffer.alloc(9995,'abracadabrab'),history,Buffer.concat([history,history,history]),complex,
    Buffer.concat(Array.from({length:256},(_,i)=>Buffer.alloc(32800+next()%35291,i)))];
  let cases=0,runs=0;
  for(const sample of samples){
    for(const mode of [{level:0},{level:1},{level:6},{level:9},{strategy:z.constants.Z_FIXED},{strategy:z.constants.Z_HUFFMAN_ONLY},{strategy:z.constants.Z_RLE}]){
      const gz=z.gzipSync(sample,mode);
      const step=[2048,2049,4093,32767,65535,2*MiB,99991][cases++%7];
      const result=await inflate(gz,step,sample);runs+=result.runBytes;
    }
  }
  const good=z.gzipSync(complex);
  for(const size of [2048,2049,3071,65521,2*MiB,good.length-6,good.length-1]){
    await inflate(good,size,complex);cases++;
  }
  for(let offset=1;offset<=8;offset++){
    const bad=Buffer.from(good);bad[bad.length-offset]^=1;
    await assert.rejects(inflate(bad,65537),/校验失败/);
  }
  for(const cut of [1,8,9,200,200000])await assert.rejects(inflate(good.subarray(0,-cut),65537));
  const modified=Buffer.from(good);modified[3]=8;
  assert.equal(await fyRunCandidate(modified,modified,10*MiB),false);
  assert(runs>10*MiB);
  console.log('PASS gzip ordinary, stored, dynamic, fixed, overlapping history, CRC and ISIZE',cases,'runs',runs);
}
const txt=s=>{const p=Buffer.from(s);return Buffer.concat([Buffer.from([p.length>>>8,p.length&255]),p])};
const n=v=>{const d=Buffer.alloc(4);d.writeInt32BE(v);return d};
const tag=(id,key,...parts)=>Buffer.concat([Buffer.from([id]),txt(key),...parts]),end=Buffer.alloc(1);
const coords=(k,x,y,z)=>tag(10,k,tag(3,'x',n(x)),tag(3,'y',n(y)),tag(3,'z',n(z)),end);
const root=Buffer.concat([tag(10,''),tag(3,'Version',n(7)),tag(10,'Regions')]);
const palette=names=>tag(9,'BlockStatePalette',Buffer.from([10]),n(names.length),...names.map(name=>Buffer.concat([tag(8,'Name',txt('minecraft:'+name)),end])));
function groups(count,axis=1){
  const suffix=Buffer.concat([coords('Size',axis,axis,axis),palette(['stone']),tag(12,'BlockStates',n(Math.ceil(axis**3/32)),Buffer.alloc(Math.ceil(axis**3/32)*8)),end]);
  const buf=[root];for(let i=0;i<count;i++)buf.push(tag(10,'r'+i,coords('Position',axis*(i%256),0,axis*Math.floor(i/256)),suffix));
  return z.gzipSync(Buffer.concat([...buf,end,end]));
}
async function groupTest(){
  const buf=groups(65536);
  fs.writeFileSync(path.join(base,'regions-65536.litematic'),buf);
  const data=await readLitematic(buf,'groups',{forcePacked:true});
  assert.equal(data.regions.length,65536);
  assert.equal(data.totalBlocks,65536);assert.equal(data.packed.at(-1).region,65535);
  assert.deepEqual(data.regions.at(-1).pos,[255,0,255]);
  assert.equal(data.stats.materials[0].n,65536);
  await assert.rejects(readLitematic(groups(65537),'groups',{forcePacked:true}),/65,536/);
  console.log('PASS 65,536 regions, last ID 65,535 and 65,537 rejected');
  fs.writeFileSync(path.join(base,'regions-packed.litematic'),groups(65536,3));
}
async function homogeneous(){
  const cells=512*512*32;
  const prefix=Buffer.concat([root,tag(10,'one'),coords('Size',512,32,512),coords('Position',0,0,0),palette(['air','stone','water']),tag(12,'BlockStates',n(cells/32))]);
  for(const [word,expected] of [[85,cells],[170,cells],[17,cells/2],[255,-1],[84,3*cells/4]]){
    const states=Buffer.alloc(cells/4,word);
    const test=()=>readLitematic(Buffer.concat([prefix,states,end,end,end]),'case',{forcePacked:true});
    if(expected<0){await assert.rejects(test(),/调色板/);continue}
    const a=await test();assert.equal(a.totalBlocks,expected);
    assert.equal(a.packed[0].singleCode!=null,expected===cells);
    states[states.length-1]=0;
    const b=await test();assert.equal(b.totalBlocks,expected-expected/(cells/4));
    assert.equal(b.packed[0].singleCode,undefined);
  }
  const normal=Buffer.from(require('./example.json')[1],'base64');
  const before=globalThis.fyRunCandidate,original=globalThis.fyRunReader;
  try{
    globalThis.fyRunCandidate=async()=>true;
    const corrupt=Buffer.from(normal);corrupt[corrupt.length-8]^=1;
    await assert.rejects(readLitematic(corrupt),/校验失败/);
    const demo=await readLitematic(normal);assert.equal(demo.totalBlocks,269);
    let fallback=false;
    globalThis.fyRunReader=()=>({async read(){throw Object.assign(new Error('unsupported'),{retryGzip:true})},async cancel(){},releaseLock(){}});
    const d=await readLitematic(normal,'demo',{progress:p=>{if(p.includes('系统解压器'))fallback=true}});
    assert(fallback);assert.equal(d.totalBlocks,269);
  }finally{globalThis.fyRunCandidate=before;globalThis.fyRunReader=original}
  console.log('PASS uniform pages, mixed pages, invalid palette, failed CRC and system fallback');
}
function neighbours(){
  const lookup=Function(fs.readFileSync(path.join(__dirname,'large.js'),'utf8')+'\nreturn regionLookup')();
  for(const count of [1,127,128,4096]){
    const items=Array.from({length:count},(_,i)=>{
      const x=next()%500-250,y1=next()%200-100,z=next()%500-250;
      return {i,x,y1,z,x2:x+1+next()%100,y2:y1+1+next()%50,z2:z+1+next()%100};
    });
    const find=lookup(items);
    for(let j=0;j<500;j++){
      const {x,y1:y,z,x2:X,y2:Y,z2:Z}=items[next()%count];
      const pad=j%2;
      const plain=items.filter(r=>r.x<X+pad&&r.x2>x-pad&&r.y1<Y+pad&&r.y2>y-pad&&r.z<Z+pad&&r.z2>z-pad);
      const near=find(x-pad,y-pad,z-pad,X+pad,Y+pad,Z+pad);
      assert.equal(near.length,plain.length);
      assert(near.every((v,i)=>v===plain[i]));
    }
  }
  console.log('PASS 2000 overlap and neighbouring-region order comparisons');
}
async function boundary(){
  const timing={},file=await fs.openAsBlob(path.join(base,'exact-256.litematic'));
  const a=await readLitematic(file,'exact',{forcePacked:true,timing});
  assert.equal(a.nbtBytes,256*2**30);assert.equal(a.totalBlocks,1099507433472);
  assert.equal(a.packed[0].states.byteLength,8*2**30);
  assert.equal(a.packed.at(-1).states.getUint32(a.packed.at(-1).states.byteLength-4),0x55555555);
  assert.equal(a.packed[0].singleCode,1);
  assert(timing.runBytes>255*2**30);
  console.log('PASS 256 GiB, >4 GiB array, count',a.totalBlocks,timing);
  await assert.rejects(readLitematic(await fs.openAsBlob(path.join(base,'over-256.litematic')),'over'),/解压后超过 256 GiB/);
  const tooBig=new Blob([]);Object.defineProperty(tooBig,'size',{value:fyReadLimits.file+1});
  await assert.rejects(readLitematic(tooBig,'size'),/文件超过 256 GiB/);
  console.log('PASS raw and expanded file guard at 256 GiB + 1 byte');
}
(async()=>{
  await differential();await homogeneous();neighbours();await groupTest();global.gc?.();
  if(process.argv.includes('--boundary'))await boundary();
  console.log('PASS all requested checks');
})().catch(e=>{console.error(e);process.exitCode=1});
