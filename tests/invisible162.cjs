'use strict';
const path=require('node:path'),{outputDir}=require('./paths.cjs');
const fs=require('node:fs'),assert=require('node:assert/strict');
const {open}=require('./engine162.cjs');
(async()=>{
 const results={};
 for (const [key,name,expected] of [['gugong','故宫 (1)',476584022],['000001','000001',9392707]]){
   const {d}=await open(name);
   assert.equal(d.blocks.length,expected);
   let n=0;const skip={};
   for(const {b,n:count} of d.stats.materials) {
     n+=count;
     if(/^minecraft:(barrier|light|structure_void|moving_piston)$/.test(b.name))skip[b.name]=(skip[b.name]||0)+count;
   }
   assert.equal(n,expected);
   const visible=n-Object.values(skip).reduce((a,b)=>a+b,0);
   console.log('Total and visible',key,n,visible,skip);
   results[key]={n,visible,skip};
 }
 fs.writeFileSync(path.join(outputDir('v162'),'checked-counts.json'),JSON.stringify(results,null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
