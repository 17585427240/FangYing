'use strict';
const {open,opts}=require('./engine162.cjs'),assert=require('node:assert/strict');
open('TuffViewer_DDA_Hell_20MB').then(({lib,d})=>{
  const s=makeGridScene(lib,d,opts);
  let rays=0;
  for(const yaw of [0,90,180,270])for(const pos of [0,1,3]){
    const settings={...opts,yaw,pitch:0};
    const dense={...s.dense,start:[pos*13,pos*7,pos*12],size:[2048-pos*16,256-pos*9,2048-pos*19]};
    const a=viewGeometry({...s,dense,views:[]},yaw,0,0);
    const [index]=prepareGridView(a);
    assert.ok(index[6]);
    const trace=gridTracer(a,1);
    function render(){
      const n=3200,c=new Uint8ClampedArray(n*4),z=new Float32Array(n).fill(-Infinity);
      for(let i=0;i<n;i++){
        const v=i<512?dense.size[1]/2-(i%8)*32-.012:(i*17.136827%dense.size[1])-dense.size[1]/2;
        trace((i*131.21457%2048)-1024,v,c,z,i);
      }
      return {c,z};
    }
    const fast=render();
    index[6]=0;
    const slow=render();
    assert.deepEqual(fast,slow);
    rays+=3200;
  }
  console.log('PASS side rays vs no skip, clipped & uncut, including wire top',rays);
}).catch(e=>{console.error(e);process.exitCode=1});
