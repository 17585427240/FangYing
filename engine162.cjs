'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
process.chdir(__dirname);
for(const name of ['bulk','nbt','model','special','scene','voxel','display','displayRay','denseDisplay','sheet','overlap','grid','columns','large','resolution','tiles','render']){
 if(fs.existsSync(name+'.js'))vm.runInThisContext(fs.readFileSync(name+'.js','utf8'),{filename:name+'.js'});
}
globalThis.fyPageCodec=fs.readFileSync('page.wasm').toString('base64');
globalThis.fyVoxel=fs.readFileSync('voxel.wasm').toString('base64');
const opts={entities:true,displays:true,signal:true,ao:true,light:1,cut:null,region:-1,dual:false,zoom:1,pan:[[0,0],[0,0]],pitch:0};
async function open(name){
 const timing={},f=await fs.openAsBlob('D:/QQ文件/'+name+'.litematic');
 const scanner={offer(){},async finish(parts){return parts.map(p=>{
   const stats=scanPackedPart({...p,brickBudget:process.env.COLD_GRID?0:24*1048576,wantRims:true});
   if(stats.brickData)voxelDictionaries.set(p.states,stats.brickData);
   return stats;
 })}};
 const [lib,d]=await Promise.all([openLibrary(fs.readFileSync('library.gz').toString('base64')),readLitematic(f,name,{timing,trackFile:true,forcePacked:true,scanner})]);
 console.log(name,d.blocks.length,d.entityCount,timing);
 return {lib,d,opts};
}
module.exports={open,opts};
if(require.main===module)open('小鸟游星野').then(({lib,d})=>{
 const {base,missing}=makeScene(lib,{compilerOnly:true},opts),mat=d.displaySets[0].palette;
 console.log('materials',mat.length);
 const flavors=new Set(),states=new Set();
 for(const {name,props,count} of mat){
   const r=base({name,props:props||{},region:0,x:0,y:0,z:0});
   states.add(JSON.stringify(props));
   if(r.faces.length!==6||r.faces.some(f=>!f.n.some(n=>Math.abs(n)===1)||!f.p.flat().every(v=>v===0||v===1)))console.log('not cube',name,r.faces.length,count,props);
   for(const f of r.faces)flavors.add([f.t.w,f.t.h,f.t.blend,f.light,f.tint.join('.')].join(','));
   if(name==='minecraft:white_stained_glass')for(const {o,n,a,b,u,v,du,dv,eu,ev,light} of r.faces)console.log({o,n,a,b,u,v,du,dv,eu,ev,light});
 }
 console.log('missing',missing,'flavors',flavors,'states',states);
}).catch(e=>{console.error(e);process.exitCode=1})
