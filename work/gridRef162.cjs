'use strict';
const {open,opts}=require('./engine162.cjs'),assert=require('node:assert/strict');
open('TuffViewer_DDA_Hell_20MB').then(({lib,d})=>{
 const [w,h,l]=[8,7,9],width=367,height=293;
 const start=[0,0,0],size=[w,h,l],mid=size.map(k=>k/2);
 const grid={tx:1,tz:1,tiles:new Uint32Array(1),cells:new Uint8Array(32768)};
 let seed=39123856;
 const blocks=[];
 for(let y=0;y<h;y++)for(let z=0;z<l;z++)for(let x=0;x<w;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const id=seed>>>26;
    grid.cells[(y<<10)|(z<<5)|x]=id;
    blocks.push({...d.packed[0].palette[id],x,y,z});
 }
 let issues=0;
 for(const signal of [true,false]){
   const settings={...opts,signal,yaw:45,pitch:35.26439,zoom:1};
   const {dense:{models,extra}}=makeGridScene(lib,d,settings);
   const ray={mid,tiles:[],kinds:[],instances:blocks.length,dense:{kind:'grid',grid,start,size,models,extra,low:mid.map(v=>-v),high:mid.slice()}};
   const mesh=makeScene(lib,{blocks,entities:[]},settings);mesh.mid=mid;
   for(const [angle,pitch] of [[45,35.26439],[135,35.26439],[17.5,-18],[210,66.2],[300,0],[0,0],[90,0],[0,90],[90,-90],[60,88.9],[225,35.3],[334,-0.5]]){
     settings.pitch=pitch;
     function paint(obj){
       const p=projectScene(obj,settings,angle,width,height,0);
       p.tx=width*.5+.126;p.ty=height*.5-.347;p.scale=22.783;
       const pixels=new Uint8ClampedArray(width*height*4),depth=new Float32Array(width*height).fill(-Infinity);
       paintRows(p,pixels,depth,width,height,0,1);
       return {pixels,depth};
     }
     const a=paint(mesh),b=paint(ray);
     let diff=0,mask=0,n=0,err=0,z=0;
     for(let i=0;i<width*height;i++){
       if(!a.pixels[i*4+3]&&!b.pixels[i*4+3])continue;
       n++;
       if(a.pixels[i*4+3]!==b.pixels[i*4+3])mask++;
       let delta=0;
       for(let k=4*i;k<4*i+3;k++)delta+=Math.abs(a.pixels[k]-b.pixels[k]);
       err+=delta;
       if(delta>3)diff++;
       if(Math.abs(a.depth[i]-b.depth[i])>.0002)z++;
     }
     console.log(signal,angle,pitch,n,{mask,diff,z,mae:+(err/n/3).toFixed(6)});
     if(mask>5||diff>n*.001||z>10)issues++;
   }
 }
 assert.equal(issues,0);
}).catch(e=>{console.error(e);process.exitCode=1})
