'use strict';
function workerCount(boost){
  if(boost?.workers)return boost.workers;
  const hw=navigator.hardwareConcurrency||4,ram=navigator.deviceMemory||8;
  return Math.min(7,Math.max(1,hw-1),ram<4?1:ram<8?3:ram<16?5:7);
}
function scanLane(){
  self.onmessage=e=>{
    try{
      const part=e.data;
      hydratePages([part],3);
      const stats=scanPackedPart(part);
      const buffers=[stats.hits.buffer,stats.initial.buffer];
      if(stats.rows)buffers.push(stats.rows.buffer);
      if(stats.rims)for(const rim of stats.rims)buffers.push(rim.codes.buffer);
      if(stats.brickData)buffers.push(stats.brickData.tiles.buffer,stats.brickData.cells.buffer);
      self.postMessage(stats,buffers);
    }catch(error){self.postMessage({error:error.message})}
  };
}
function parallelCounter(source,progress,profile,boost,onBricks){
  const lanes=workerCount(boost);
  if(lanes<2||!source||typeof Worker!=='function'||typeof FileReaderSync!=='function')return null;
  const pool=[],jobs=[],seen=new Set(),results=new Map();
  let brickBudget=(boost?64:32)*1048576;
  let jobStart=0;
  let url,bytes=0,finished=0,total=0,active=0,last=-1,edgeBudget=128*1048576,joined,stopped=false;
  function close(){
    if(stopped)return;
    stopped=true;
    for(const w of pool)w.terminate();
    if(url)URL.revokeObjectURL(url);
    jobs.length=0;seen.clear();results.clear();joined?.();
  }
  function failed(e){
    e.preventDefault?.();
    profile.scanFailure=e.message||'并行统计不可用';
    close();
  }
  function addWorker(){
    if(!url)url=URL.createObjectURL(new Blob([source,'\n;(',scanLane.toString(),')();'],{type:'text/javascript'}));
    const w=new Worker(url);
    w.onmessageerror=w.onerror=failed;
    w.onmessage=e=>{
      if(stopped)return;
      if(e.data.error){failed(Error(e.data.error));return}
      const s=w.pending;
      const compact=e.data.brickData;
      if(compact){
        const cost=compact.cells.byteLength+compact.tiles.byteLength;
        if(cost<=brickBudget){
          voxelDictionaries.set(s,compact);brickBudget-=cost;
          profile.reusedBricks=(profile.reusedBricks||0)+compact.tiles.length;
          onBricks?.();onBricks=null;
        }
        delete e.data.brickData;
      }
      results.set(s,e.data);finished+=s.byteLength;
      active--;w.pending=null;
      if(total){
        const pct=Math.min(100,Math.floor(finished*100/total));
        if(pct!==last){progress('正在并行统计方块　'+pct+'% · '+pool.length+' 线程');last=pct}
      }
      pump();
    };
    pool.push(w);return w;
  }
  function pump(){
    if(stopped)return;
    try{
      while(jobStart<jobs.length&&active<lanes){
        const w=pool.find(p=>!p.pending)||addWorker();
        const current=jobs[jobStart],s=current.states,[sx,sy,sz]=current.size,cost=4*(sx+sz)*sy;
        jobs[jobStart++]=null;
        const wantRims=sx>=64&&sz>=64&&cost<=edgeBudget&&cost<=8388608&&current.bits<=16;
        if(wantRims)edgeBudget-=cost;
        // Small regions share one backing page. Sending the entire page per
        // region can otherwise copy the same MiB thousands of times.
        const data=s.pages?{pages:s.pages,byteLength:s.byteLength,start:0}:
          s.buffer.byteLength>s.byteLength*1.4?new DataView(s.buffer.slice(s.byteOffset,s.byteOffset+s.byteLength)):s;
        const part={...current,states:data,brickBudget:Math.min(brickBudget,24*1048576),
          palette:current.palette.map(v=>v===null?null:1),tileMap:null,wantRims};
        w.pending=s;active++;
        w.postMessage(part);
      }
      if(jobStart===jobs.length){jobs.length=0;jobStart=0}
      if(!active&&!jobs.length)joined?.();
    }catch(error){failed(error)}
  }
  function offer(part){
    if(stopped||part.singleCode!=null||seen.has(part.states)||seen.size>=globalThis.fyReadLimits.regions)return;
    seen.add(part.states);jobs.push(part);bytes+=part.states.byteLength;
    if(bytes>=64*1048576&&seen.size>=2)pump();
  }
  async function finish(parts,length){
    if(stopped)return null;
    profile.earlyRegions=results.size;
    total=length;
    for(const p of parts)if(p.singleCode!=null)total-=p.states.byteLength;
    for(const p of parts)offer(p);
    await new Promise(resolve=>{joined=resolve;pump()});
    if(stopped)return null;
    profile.scanWorkers=pool.length;
    return parts.map(part=>results.get(part.states));
  }
  return {offer,finish,close};
}
// A compact packet keeps transfer costs proportional to the visible runs.
// Do not post the compiler's texture atlas or a copy of the full file.
function packMeshPart(tiles,refs,stats){
  let size=0,runs=0,ao=0;
  for(const {mesh:b} of tiles){
    size+=b.pos.length;
    if(b.lengths)runs+=b.pos.length;
    if(b.ao)ao+=b.pos.length;
  }
  const info=new Int32Array(tiles.length*8),positions=new Uint16Array(size);
  const identifiers=refs.length<=65535?new Uint16Array(size):new Uint32Array(size);
  const lengths=new Uint8Array(runs),shade=new Uint32Array(ao);
  let i=0,p=0,l=0,a=0;
  for(const t of tiles){
    const b=t.mesh,n=b.pos.length;
    info[i++]=t.r.region;info[i++]=t.x;info[i++]=t.y;info[i++]=t.z;
    // Two layer flags plus the measured face count let the GPU pack an
    // entire tile in one pass. Zero means use per-run accounting.
    const total=t.faceCount>0&&t.faceCount<0x40000000?t.faceCount:0;
    info[i++]=t.rows;info[i++]=t.layers|(total<<2);info[i++]=b.used;info[i++]=b.ao?-n:n;
    positions.set(b.pos,p);identifiers.set(b.ids,p);p+=n;
    if(b.lengths){lengths.set(b.lengths,l);l+=n}
    if(b.ao){shade.set(b.ao,a);a+=n}
  }
  return {stats,refs,info,positions,identifiers,lengths,shade};
}
function meshLane(){
  let assets,settings;
  const regionCache=new Map();
  self.onmessage=async e=>{
    try{
      const {library,opts,parts,types}=e.data;
      if(library||types){
        if(types){
          // Child lanes only need face masks, AO and blend flags. Full
          // textures and vertex data stay with the renderer/collector.
          const meshTypes=types.map(t=>{
            if(!t)return null;
            const {name,solid,flags}=t,faces=[];
            for(let i=0;i<flags.length;i+=3)faces.push({mask:flags[i],shading:{mask:flags[i+1]},t:{blend:flags[i+2]}});
            return {name,solid,faces};
          });
          assets={meshTypes};
        }else assets=await openLibrary(library);
        settings=opts;
        self.postMessage({ready:true});return;
      }
      const started=performance.now();
      for(let i=0;i<parts.length;i++){
        const p=parts[i];
        if(p.reuse){
          const saved=regionCache.get(p.region);
          if(!saved)throw Error('未找到分块缓存');
          parts[i]={...saved,work:p.work};
        }else if(p.remember)regionCache.set(p.region,p);
      }
      hydratePages(parts,40);
      const build=mode=>makeLargeScene(assets,{packed:parts,entities:[]},settings,()=>{},112*1048576,mode);
      let packet;
      try{packet=build('part')}
      catch(error){
        packet=build('partJS');
        packet.retry=error.message;
      }
      packet.duration=performance.now()-started;
      const {info,positions,identifiers,lengths,shade}=packet;
      self.postMessage(packet,[info.buffer,positions.buffer,identifiers.buffer,lengths.buffer,shade.buffer]);
    }catch(ex){self.postMessage({error:ex.message||String(ex)})}
  };
}
function planMesh(data,opts,lanes){
  const clip=sectionBox(opts),top=clip.y1,jobs=[],all=[];
  let volume=0;
  for(const r of data.packed){
    if(!r.nonAir||opts.region>=0&&r.region!==opts.region)continue;
    const [x,y,z]=r.origin,[sx,sy,sz]=r.size,layer=sx*sz;
    if(x>=clip.x1||x+sx<=clip.x0||z>=clip.z1||z+sz<=clip.z0)continue;
    const a=y+Math.floor(Math.max(clip.y0-y,r.first/layer)/32)*32,b=Math.min(top,y+Math.floor(r.last/layer)+1);
    if(a>=b)continue;
    all.push({r,x,y,z,layer,a,b,y1:a,y2:b,x2:x+sx,z2:z+sz});
    volume+=(b-a)*layer;
  }
  const goal=Math.max(2500000,Math.min(64000000,Math.ceil(volume/(lanes*2))));
  // Avoid tens of thousands of tiny worker messages for a finely sliced file.
  if(all.length>1024&&volume<all.length*32768)return jobs;
  const findRegions=regionLookup(all);
  for(const q of all){
    const {a,b,x,x2,z,z2,layer}=q;
    const dy=32*Math.max(1,Math.floor(goal/(layer*32)));
    for(let j=a;j<b;j+=dy){
      const end=Math.min(j+dy,b);
      const deps=findRegions(x-1,j-1,z-1,x2+1,end+1,z2+1);
      jobs.push({q,start:j,end,deps,cost:(end-j)*layer});
    }
  }
  return jobs.sort((a,b)=>b.cost-a.cost);
}
function meshCatalogue(lib,opts,jobs){
  // The sign renderer depends on individual NBT entries. Keep its normal
  // full-library path, as well as the fallback for very diverse palettes.
  const regions=new Set();
  let entries=0;
  for(const job of jobs)for(const {r} of job.deps){
    if(regions.has(r))continue;
    entries+=r.palette.length;
    if(r.tileMap?.size||entries>65536)return null;
    regions.add(r);
  }
  const {base,skip}=makeScene(lib,{compilerOnly:true},opts);
  const originals=[null],types=[null],palettes=new Map(),ids=new Map();
  let faces=0;
  for(const r of regions){
    const slots=new Int32Array(r.palette.length);
    for(let i=0;i<slots.length;i++){
      const def=r.palette[i];
      if(!def)continue;
      if(skip.test(def.name)){slots[i]=-1;continue}
      const shape=base(def);
      let id=ids.get(shape);
      if(!id){
        faces+=shape.faces.length;
        if(faces>32768||types.length>4096)return null;
        const flags=new Uint32Array(shape.faces.length*3);
        let k=0;
        for(const f of shape.faces){
          flags[k++]=f.mask;flags[k++]=f.shading?.mask||0;flags[k++]=+!!f.t.blend;
        }
        id=types.length;ids.set(shape,id);originals.push(def);
        types.push({name:shape.name,solid:shape.solid,flags});
      }
      slots[i]=id;
    }
    palettes.set(r,slots);
  }
  return {palettes,types,originals};
}
function meshInput(job,lane,transfer,catalogue){
  const {start,end,q}=job;
  return job.deps.map(item=>{
    const {r,y,layer}=item;
    const work=item===q?[start,end]:null;
    if(lane?.seen.has(r))return {reuse:true,region:r.region,work};
    const obj={...r,rims:undefined,rows:item===q?r.rows:null,work};
    if(catalogue)obj.palette=catalogue.palettes.get(r);
    if(item!==q&&r.rims){
      const face=item.x===q.x2?0:item.x2===q.x?1:item.z===q.z2?2:item.z2===q.z?3:-1;
      if(face>=0){
        const rim=r.rims[face];
        obj.rim={base:rim.base,codes:rim.codes,alongZ:face<2};
        obj.palette=rim.keys.map(index=>obj.palette[index]);
        obj.states={};obj.tileMap=new Map();obj.uniform=obj.filled=null;
        return obj;
      }
    }
    if(r.states.pages){
      const low=Math.max(0,start-y-1)*layer*r.bits;
      const high=Math.max(0,end-y+1)*layer*r.bits;
      const first=Math.floor(low/8388608),last=Math.ceil(high/8388608);
      obj.states={byteLength:r.states.byteLength,start:first,pages:r.states.pages.slice(first,last)};
    }else if(lane&&r.states instanceof DataView){
      // A DataView can be a tiny slice of a much larger input page.
      // Never clone or transfer its backing page. Retain the original
      // region for retries, slicing and reopening the file.
      const s=r.states;
      if(s.buffer.byteLength>s.byteLength){
        const bytes=s.buffer.slice(s.byteOffset,s.byteOffset+s.byteLength);
        obj.states=new DataView(bytes);
        transfer.push(bytes);
      }
      const cost=s.byteLength+(r.rows?.byteLength||0)+r.palette.length*192+1024;
      if(!r.tileMap?.size&&cost<=lane.left&&lane.seen.size<256){
        lane.left-=cost;lane.seen.add(r);obj.remember=true;obj.rows=r.rows;
      }
    }
    return obj;
  });
}
async function buildParallel(lib,data,opts,progress,workerSource,library,profile){
  const boost=opts.boost,cacheLimit=(boost?.mesh||768)*1048576;
  if(typeof makeColumnScene==='function'&&data.blocks.length>=2000000){
    const scene=makeColumnScene(lib,data,opts)||(typeof makeGridScene==='function'&&makeGridScene(lib,data,opts));
    if(scene){
      if(profile)Object.assign(profile,{workers:1,repeat:scene.repeat,spans:scene.tileCount,gridCount:scene.gridCount});
      return scene;
    }
  }
  const lanes=workerCount(boost);
  const runSerial=()=>{
    if(profile)profile.workers=1;
    // One region, a medium file or a low-core device can still use the
    // same bounded tile kernel without creating a second worker pool.
    const result=makeLargeScene(lib,data,opts,progress,cacheLimit,'single');
    if(profile)profile.kernelTiles=result.kernelTiles;
    return result;
  };
  // Splitting a dense palette along Y would compile almost every state
  // in every lane, then clone the same variant graph back into the collector.
  // Use one tiled compiler in this background worker, with the same WASM
  // kernel and one copy of the palette, independent of the number of cores.
  const shared=data.packed.some(r=>r.nonAir&&(opts.region<0||opts.region===r.region)&&
    (r.palette.length>4096||r.tileMap?.size>4096));
  if(shared){
    if(profile)Object.assign(profile,{workers:1,shared:true});
    const result=makeLargeScene(lib,data,opts,p=>progress('正在共享模型并计算可见面　'+p+'%'),cacheLimit,'shared');
    if(profile)profile.kernelTiles=result.kernelTiles;
    return result;
  }
  if(lanes<2||!workerSource||typeof Worker!=='function'||typeof FileReaderSync!=='function'||
    data.blocks.length<1300000)return runSerial();
  const jobs=planMesh(data,opts,lanes);
  if(jobs.length<2)return runSerial();
  const count=Math.min(lanes,jobs.length);
  let url;
  const pool=[];
  try{
    url=URL.createObjectURL(new Blob([workerSource,'\n;(',meshLane.toString(),')();'],{type:'text/javascript'}));
    const catalogue=meshCatalogue(lib,opts,jobs);
    if(profile&&catalogue)profile.sharedTypes=catalogue.types.length-1;
    const collector=makeLargeScene(lib,data,opts,()=>{},cacheLimit,'collect');
    const total=jobs.reduce((a,v)=>a+v.cost,0);
    let done=0,index=0,merge=0,workerMs=0,sendMs=0,wasmJobs=0,last=-1;
    progress('正在并行计算可见面　0% · '+count+' 线程');
    await new Promise((resolve,reject)=>{
      for(let n=0;n<count;n++){
        const worker=new Worker(url);pool.push(worker);
        const lane={seen:new Set(),left:(boost?12:4)*1048576};
        let current;
        worker.onmessageerror=worker.onerror=e=>{e.preventDefault?.();reject(Error(e.message||'无法使用并行处理'))};
        worker.onmessage=e=>{
          try{
            if(e.data.error)throw Error(e.data.error);
            // Start the next range before merging this result. The lane
            // can decode the next region while this worker maps materials.
            const completed=current;
            if(index<jobs.length){
              current=jobs[index++];
              const start=performance.now();
              const transfer=[],parts=meshInput(current,lane,transfer,catalogue);
              worker.postMessage({parts},transfer);
              sendMs+=performance.now()-start;
            }else worker.terminate();
            if(completed){
              const t=performance.now();
              if(catalogue)for(const ref of e.data.refs)ref.def=catalogue.originals[ref.def];
              collector.consume(e.data);merge+=performance.now()-t;workerMs+=e.data.duration;
              if(e.data.stats.fast)wasmJobs++;
              if(e.data.retry&&profile)profile.retry=e.data.retry;
              done+=completed.cost;
              const pct=Math.floor(done*100/total);
              if(pct!==last){last=pct;progress('正在并行计算可见面　'+pct+'% · '+count+' 线程')}
              if(done===total)resolve();
            }
          }catch(err){reject(err)}
        };
        worker.postMessage(catalogue?{types:catalogue.types,opts}:{library,opts});
      }
    });
    if(profile)Object.assign(profile,{workers:count,jobs:jobs.length,merge,workerMs,sendMs,wasmJobs});
    return collector.finish();
  }catch(error){
    for(const w of pool)w.terminate();
    if(profile)profile.parallelFailure=error.message;
    progress('正在使用兼容模式计算可见面…');
    return runSerial();
  }finally{
    for(const w of pool)w.terminate();
    if(url)URL.revokeObjectURL(url);
  }
}
