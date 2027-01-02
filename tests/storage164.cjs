'use strict';
// Run after client163.cjs, using its small generated scene. The software
// paths must still work after GPU upload replaces their regular tile meshes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {source,library,outputDir}=require('./paths.cjs');
const {opts}=require('./engine162.cjs');
const {createCanvas}=require(require.resolve('@napi-rs/canvas',{paths:[__dirname,path.dirname(process.execPath)]}));
globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
vm.runInThisContext(fs.readFileSync(source('gpuPages'),'utf8'),{filename:source('gpuPages')});
async function main(){
  const lib=await openLibrary(library());
  const bytes=fs.readFileSync(path.join(outputDir('v163'),'client163.litematic'));
  const packed=await readLitematic(new Blob([bytes]),'client163.litematic',{forcePacked:true});
  const scene=makeLargeScene(lib,packed,opts);
  function pixels(angle){
    const canvas=createCanvas(1,1);
    const options={...opts,info:false,yaw:angle,pitch:35.3,bg:'transparent',dual:true};
    scene.views=[];
    paintPoster(canvas,scene,options,packed,640);
    const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    assert(data.some(v=>v!==0));
    return Buffer.from(data);
  }
  const angles=[0,45,137];
  const images=angles.map(pixels);
  // Expose the private upload routine only inside this test. Force the
  // rolling window with repeated tiles. No real driver is needed here.
  const script=fs.readFileSync(source('quality'),'utf8').replace(
    'return {render,warm,precompile,clear,trim};','return {upload,clear};');
  vm.runInThisContext(script,{filename:source('quality')});
  globalThis.GPUBufferUsage={STORAGE:1,COPY_DST:2};
  let live=0;
  const device={limits:{maxBufferSize:134217728,maxStorageBufferBindingSize:134217728,minStorageBufferOffsetAlignment:256},
    queue:{writeBuffer(){},async onSubmittedWorkDone(){}},
    createBuffer({size}){live+=size;return {size,destroy(){live-=size}}}};
  const renderer=qualityRenderer(),n=32768;
  const prefix=Array.from({length:42},(_,i)=>({
    x:i*32,y:0,z:0,layers:1,faceCount:n*6,
    mesh:{pos:Uint16Array.from({length:n},(_,j)=>j),ids:new Uint16Array(n),used:n}
  }));
  const test={...scene,tiles:[...prefix,...scene.tiles],instances:n*prefix.length+scene.instances};
  const boost={model:128,host:1024,reduced:true};
  for(let i=0;i<2;i++){
    const model=await renderer.upload({device},test,null,{},boost);
    assert(model.pages.length>1&&model.paged>0&&model.paged<model.pages.length);
    assert.equal(model.bytes,live);
    assert(scene.tiles[0].runPage&&!scene.tiles[0].mesh);
    assert(scene.tiles[1].mesh?.xyz,'fractional entity positions must retain full precision');
    renderer.clear();
    assert.equal(live,0);
    for(const [j,angle] of angles.entries()){
      assert(pixels(angle).equals(images[j]),'software fallback changed the image at '+angle);
    }
  }
  console.log('PASS rolling GPU pages, release, re-upload, exact CPU pixels for three dual camera angles');
  // Two adjacent checkerboard tiles exceed the initial 1 MiB allocation.
  // Every occupied voxel has six exposed sides. Repeat with encoded tiles.
  const points=[];
  for(let p=0;p<32768;p++)if(((p^(p>>>5)^(p>>>10))&1)===0)points.push(p);
  const regions=[{x:0,y1:0,z:0,x2:64,y2:32,z2:32}],colors=[scene.kinds.find(k=>k?.faces.length).faces];
  const tiles=[0,32].map(x=>({x,y:0,z:0,mesh:{pos:Uint16Array.from(points),ids:new Uint16Array(points.length),used:points.length}}));
  const base=await fineShell(regions,tiles,colors,1,32,{active:true});
  assert.equal(base.faces.byteLength,points.length*2*6*8);
  assert.equal(base.faces.buffer.byteLength,base.faces.byteLength);
  const page=new Uint32Array(3*points.length+2);
  for(let i=0;i<points.length;i++)page[2+i*3]=points[i];
  const data=makePieceEncoder(points.length)(page,points.length);
  for(const tile of tiles){
    tile.mesh=null;tile.runPage={data,start:0,n:points.length,used:points.length,narrow:true};
  }
  const fine=await fineShell(regions,tiles,colors,1,32,{active:true});
  assert.deepEqual(fine,base);
  assert.equal(await fineShell(regions,tiles,colors,1,32,{active:false}),undefined);
  console.log('PASS near-view growth, exact geometry from GPU pages and cancellation');
}
main().catch(e=>{console.error(e);process.exitCode=1});
