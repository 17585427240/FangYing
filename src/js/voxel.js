'use strict';
// Each mesh worker has its own fixed-size WASM workspace. The public
// renderer remains usable when WebAssembly or SIMD is disabled.
let voxelWorker;
const voxelDictionaries=new WeakMap();
function voxelKernel(callbacks){
  if(!globalThis.fyVoxel||typeof WebAssembly==='undefined'||voxelWorker===false)return null;
  if(!voxelWorker){
    try{
      const state={callbacks};
      const module=new WebAssembly.Module(from64(globalThis.fyVoxel));
      const engine=new WebAssembly.Instance(module,{env:{
        block:n=>state.callbacks.block(n),
        sign:(n,x,y,z)=>state.callbacks.sign(n,x,y,z),
        variant:(id,key,address)=>state.callbacks.variant(id,key,address)
      }}).exports;
      const {memory:{buffer},address}=engine;
      voxelWorker=Object.assign(state,{engine,grid:new Int32Array(buffer,address(0),34**3),
        owners:new Uint16Array(buffer,address(1),34**3),
        pos:new Uint16Array(buffer,address(2),32768),ids:new Uint32Array(buffer,address(3),32768),
        ao:new Uint32Array(buffer,address(4),32768),stats:new Int32Array(buffer,address(5),12),
        data:new Uint8Array(buffer,address(6),96*1048576),palette:new Int32Array(buffer,address(7),65536),
        words:new Int32Array(buffer)});
      if(engine.census)Object.assign(voxelWorker,{
        codePage:new Uint8Array(buffer,address(8),1048576+32768),
        hits:new Uint32Array(buffer,address(9),65536),firstSeen:new Uint32Array(buffer,address(10),65536),
        rowMask:new Uint32Array(buffer,address(11),131072)
      });
    }catch{voxelWorker=false;return null}
  }
  voxelWorker.callbacks=callbacks;
  return voxelWorker;
}
// Copy only the pages that cover this Y slice and its one-block halo. A
// page-aligned base is subtracted in JS before passing *local* bit positions
// to WASM, even for a state array whose original offset exceeds 4 GiB.
function prepareVoxel(kernel,part,whole=false){
  const states=part.states,page=1048576;
  if(part.solidFill||part.palette.length>65536||(!whole&&!part.work)||part.sx*part.sz>268435455)return null;
  const first=states.pages?states.pages.findIndex(v=>!!v):0;
  if(first<0)return null;
  const start=first*page;
  const length=states.pages?Math.min(states.byteLength,states.pages.length*page)-start:states.byteLength;
  if(length<=0||length>kernel.data.length||length%8)return null;
  if(kernel.scanned?.deref()===states&&start===0){
    kernel.palette.fill(0,0,part.palette.length);
    return 0;
  }
  kernel.scanned=null;
  if(!states.pages)kernel.data.set(new Uint8Array(states.buffer,states.byteOffset,length));
  else for(let i=first;i<states.pages.length;i++){
    const p=states.pages[i],offset=(i-first)*page;
    if(!p)return null;
    if(p.constant){
      const n=Math.min(page,length-offset);
      if(!p.hi&&!p.lo)kernel.data.fill(0,offset,offset+n);
      else{
        const view=new DataView(kernel.data.buffer,kernel.data.byteOffset+offset,n);
        view.setUint32(0,p.hi);view.setUint32(4,p.lo);
        new BigUint64Array(view.buffer,view.byteOffset,n/8).fill(view.getBigUint64(0,true));
      }
    }else if(p.packed&&kernel.codePage&&p.packed.byteLength<=kernel.codePage.length){
      kernel.codePage.set(new Uint8Array(p.packed));
      if(!kernel.engine.unpack(offset,p.n,p.packed.byteLength))return null;
    }else{
      const view=p.packed?states.pool.expand(p.packed,p.n):states.pool.get(p);
      kernel.data.set(new Uint8Array(view.buffer,view.byteOffset,view.byteLength),offset);
    }
  }
  kernel.palette.fill(0,0,part.palette.length);
  kernel.engine.prepare(length);
  return start*8;
}
// A paged, whole region can be scanned where the mesh already decodes it.
// Zero data copies between the two passes. Other readers and very large,
// sparse or unaligned slices continue to use the generic page iterator.
function voxelCensus(part,hits,initial){
  const {states,size:[sx,sy,sz],bits,palette,rows}=part;
  if(!states.pages||states.byteLength<1048576||states.byteLength>96*1048576||bits>16||
     sx*sz>268435455||rows?.length>131072||states.pages.every(p=>p.constant))return false;
  const backend=voxelKernel(null);
  if(!backend?.engine.census)return false;
  if(prepareVoxel(backend,{states,sx,sz,palette},true)!==0)return false;
  if(backend.engine.brickCensus&&bits<=8&&!(sx%32||sy%32||sz%32)&&sx*sy*sz>=2097152&&!palette.includes(null)){
    const count=sx*sy*sz,stored=backend.engine.brickCensus(sx,sy,sz,bits,palette.length,part.brickBudget||0);
    if(stored===-1)throw Error('方块状态索引超出调色板范围。');
    if(stored>=0){
      part.nonAir=count;part.first=0;part.last=count-1;
      rows?.fill(0xffffffff);
      hits.set(backend.hits.subarray(0,palette.length));
      initial.set(backend.firstSeen.subarray(0,palette.length));
      if(stored){
        const offset=count*bits/8;
        const tiles=new Uint32Array(backend.codePage.buffer,backend.codePage.byteOffset,count/32768).slice();
        part.brickData={tx:sx/32,tz:sz/32,tiles,cells:backend.data.slice(offset,offset+stored*32768)};
      }
      return true;
    }
  }
  for(let i=0;i<palette.length;i++)backend.palette[i]=palette[i]===null?0:1;
  const n=backend.engine.census(sx*sy*sz,sx,sz,bits,palette.length,rows?.length||0);
  backend.palette.fill(0,0,palette.length);
  if(n===-1)throw Error('方块状态索引超出调色板范围。');
  if(n<0)return false;
  part.nonAir=n;part.first=backend.stats[5];part.last=backend.stats[8];
  hits.set(backend.hits.subarray(0,palette.length));
  initial.set(backend.firstSeen.subarray(0,palette.length));
  if(rows)rows.set(backend.rowMask.subarray(0,rows.length));
  if(typeof WeakRef==='function')backend.scanned=new WeakRef(states);
  return true;
}
// Called only after a completed mesh has released the kernel. The packed
// input is transient; all returned arrays are owned by the projected view.
function voxelProjection(index,projectFace,axes){
  const {faces,offsets,indices}=index,length=offsets.length-1,n=faces.length;
  const kernel=voxelWorker;
  const bytes=length*68+n*44+indices.length*8+36;
  if(!kernel?.engine.project||kernel.callbacks||bytes>kernel.data.length)return null;
  kernel.scanned=null;
  const {buffer,byteOffset:at}=kernel.data;
  const xy=new Float64Array(buffer,at,5*n);
  const rect=new Float64Array(buffer,at+40*n,length*4);
  const extent=new Float64Array(buffer,rect.byteOffset+rect.byteLength,4);
  const kinds=new Uint32Array(buffer,extent.byteOffset+32,length*8);
  const refs=new Int32Array(buffer,kinds.byteOffset+kinds.byteLength,n);
  const input=new Uint32Array(buffer,refs.byteOffset+refs.byteLength,offsets.length+indices.length);
  input.set(offsets);input.set(indices,offsets.length);
  const quads=[],extra=Math.ceil(bytes/8)*8;
  let geometry;
  if(axes&&kernel.engine.transform&&n<=160000&&extra+n*148<=kernel.data.length){
    if(!index.planes){
      const planes=index.planes=new Float64Array(n*13);
      for(let i=0,p=0;i<n;i++,p+=13){
        const f=faces[i];
        planes.set(f.o,p);planes.set(f.a,p+3);planes.set(f.b,p+6);planes.set(f.n,p+9);
        planes[p+12]=f.t.blend?1:0;
      }
    }
    new Float64Array(buffer,at+extra,n*13).set(index.planes);
    const {rx,rz,dx,dy,dz,nx,ny,nz}=axes;
    const count=kernel.engine.transform(n,extra,refs.byteOffset-at,rx,rz,dx,dy,dz,nx,ny,nz);
    if(count>=0){
      const start=at+extra+104*n;
      const data=new Uint32Array(buffer,start,11*count).slice();
      geometry={source:faces,data,coords:new Float32Array(data.buffer),count};
    }
  }
  if(!geometry)for(let i=0;i<n;i++){
    const q=projectFace(faces[i]);
    if(!q){refs[i]=0;continue}
    const p=5*quads.length;
    xy[p]=q.x0;xy[p+1]=q.y0;xy[p+2]=q.x1;xy[p+3]=q.y1;xy[p+4]=q.sort;
    refs[i]=q.t.blend?-quads.length-1:quads.length+1;
    quads.push(q);
  }
  const result=kernel.engine.project(length,indices.length,n);
  if(result<0)return null;
  const lookup=new Uint32Array(buffer,input.byteOffset+input.byteLength,result>>>1).slice();
  return {packed:true,length,rect:rect.slice(),kinds:kinds.slice(),lookup,quads,geometry,blend:!!(result&1),
    minX:extent[0],minY:extent[1],maxX:extent[2],maxY:extent[3]};
}
