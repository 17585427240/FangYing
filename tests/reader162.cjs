'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const {wasm,sample,outputDir}=require('./paths.cjs');
require('../src/js/bulk.js');require('../src/js/nbt.js');
globalThis.fyPageCodec=wasm('page');
async function test(name){
 const f=await fs.openAsBlob(sample(name)),ref=JSON.parse(fs.readFileSync(path.join(outputDir('v162'),name+'.json')));
 const timing={},d=await readLitematic(f,name,{timing,trackFile:true,forcePacked:true});
 console.log(name,d.blocks.length,d.entityCount,d.displayCount,d.entities.length,d.displaySets.length,d.residentBytes,d.nbtBytes,timing);
 assert.equal(d.displayCount,ref.count);
 assert.equal(d.entityCount,ref.count);assert.equal(d.entities.length,0);
 assert.equal(d.nbtBytes,ref.bytes);
 const mats=Object.fromEntries(d.stats.displayMaterials.map(x=>[x.b.name,x.n]));
 assert.deepEqual(mats,ref.materials);
 let lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity],n=0;
 for(const group of d.displaySets)for(const p of group.pages){
  for(let i=0,j=0;i<p.used;i++,j+=3){
    for(let k=0;k<3;k++){
      const x=p.xyz[j+k]+group.pos[k]+(p.delta?.[j+k]||0);
      lo[k]=Math.min(lo[k],x);hi[k]=Math.max(hi[k],x+p.scale[j+k]);
    }
    n++;
  }
 }
 console.log('bounds',lo,hi,'materials',Object.keys(mats).length,'memory',process.memoryUsage());
 assert.deepEqual(lo,ref.lo);assert.deepEqual(hi,ref.hi);assert.equal(n,ref.count);
 console.log('PASS',name);
}
(async()=>{for(const name of process.argv.length>2?process.argv.slice(2):['Overdraw-262k','_test_overdraw_262k','小鸟游星野']){await test(name);global.gc?.()}})().catch(e=>{console.error(e);process.exitCode=1})
