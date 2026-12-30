'use strict';
// WebGPU runs the same projected models as the CPU renderer, including masks,
// AO, cutouts, entity quads, power labels, and arbitrary UV rectangles.
// The resident buffers hold only compressed block runs, never a city-sized
// vertex list. Visibility is recomputed on the GPU for each view and strip.
function qualityRenderer(){
  let startup=null,active=null,cached=null,unavailable='',failedScene=null,failedReason='';
  let failedBoost=false;
  const MB=1024*1024;
  const MAX_FACES=4*1024*1024;
  const release=objects=>{while(objects.length)objects.pop().destroy()};
  function discardTargets(model){
    clearTimeout(model.idle);
    for(const entry of model.pools)release(entry.objects);
    model.pools.length=0;
  }
  const poolBytes=items=>items.reduce((a,b)=>a+b.size,0);
  function freeSpace(items,size,limit,count){
    let used=poolBytes(items);
    while(items.length&&(items.length>=count||used+size>limit)){
      const old=items.pop();used-=old.size;release(old.objects);
    }
  }
  function trim(all){
    if(all){failedScene=null;failedReason=''}
    if(!cached)return;
    discardTargets(cached);
    if(all){
      for(const entry of cached.materials)if(entry)release(entry.objects);
      cached.materials.length=0;
      if(cached.measured)cached.measured.views=[];
    }
  }
  function clear(){
    if(cached){
      discardTargets(cached);
      for(const entry of cached.materials)if(entry)release(entry.objects);
      release(cached.objects);
    }
    cached=null;failedScene=null;failedReason='';
  }
  async function setup(){
    if(!self.navigator?.gpu)throw Error('当前环境没有 WebGPU');
    const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
    if(!adapter||adapter.info?.isFallbackAdapter)throw Error('未找到可用的硬件适配器');
    const timed=adapter.features.has('timestamp-query');
    const device=await adapter.requestDevice({requiredFeatures:timed?['timestamp-query']:[],
      requiredLimits:{maxTextureDimension2D:Math.min(16384,adapter.limits.maxTextureDimension2D)}});
    const adapterName=adapter.info?.description||[adapter.info?.vendor,adapter.info?.architecture].filter(Boolean).join(' ').toUpperCase();
    const gpuState={device,timed,adapter:adapterName,error:''};
    active=gpuState;
    device.lost.then(info=>{
      if(active!==gpuState)return;
      clear();active=null;unavailable='显卡设备已断开';console.warn(unavailable,info.message);
    });
    device.addEventListener('uncapturederror',event=>{
      gpuState.error=event.error.message||'WebGPU 设备错误';
      console.warn('WebGPU',gpuState.error);
    });
    const module=device.createShaderModule({code:globalThis.fyQualityWGSL});
    const info=await module.getCompilationInfo();
    const errors=info.messages.filter(e=>e.type==='error');
    if(errors.length)throw Error(errors.map(e=>e.lineNum+' '+e.message).join(' / '));
    const compute=entryPoint=>device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
    const draw=(entryPoint,opaque)=>device.createRenderPipelineAsync({
      layout:'auto',vertex:{module,entryPoint:'quad'},primitive:{topology:'triangle-strip'},
      fragment:{module,entryPoint,targets:[{format:'rgba8unorm',writeMask:opaque?GPUColorWrite.ALL:0}]},
      depthStencil:opaque?{format:'depth32float',depthWriteEnabled:true,depthCompare:'greater-equal'}:undefined
    });
    [gpuState.cull,gpuState.solid,gpuState.blend,gpuState.resolve]=await Promise.all([
      compute('compactRuns'),draw('solid',true),draw('translucent',false),compute('resolveImage')
    ]);
    return gpuState;
  }
  function warm(){
    if(!startup)startup=setup().catch(ex=>{
      unavailable=ex.message||'WebGPU 启动失败';console.warn('高清渲染使用 CPU',unavailable);return null;
    });
    return startup;
  }
  // A repeated region can be recognised during the first statistics job.
  // Compile in parallel with the remaining file I/O and keep one promise
  // per device. The actual upload awaits this same promise and reports errors.
  function densePipeline(state,kind){
    state.densePipelines??={};
    return state.densePipelines[kind]??=(async()=>{
      const {device}=state;
      const module=device.createShaderModule({code:globalThis.fyQualityWGSL+globalThis.fyDenseWGSL[kind]});
      const info=await module.getCompilationInfo();
      const errors=info.messages.filter(e=>e.type==='error');
      if(errors.length)throw Error(errors.map(e=>e.lineNum+' '+e.message).join(' / '));
      return device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'resolveDense'}});
    })();
  }
  function precompile(kind){
    warm().then(state=>state&&densePipeline(state,kind)).catch(()=>{});
  }
  // All sizes are exact. arrayLength() in the culling shader uses the live
  // length of the piece buffer to guard the final workgroup.
  function allocator(device,objects){
    const U=GPUBufferUsage;
    return (data,flags=U.STORAGE|U.COPY_DST)=>{
      const size=Math.max(4,typeof data==='number'?data:data.byteLength);
      if(size>device.limits.maxBufferSize||((flags&U.STORAGE)&&size>device.limits.maxStorageBufferBindingSize))
        throw Error('单个显存缓冲区超出限制');
      const buffer=device.createBuffer({size,usage:flags});
      objects.push(buffer);
      if(typeof data!=='number'&&data.byteLength)device.queue.writeBuffer(buffer,0,data);
      return buffer;
    };
  }
  async function upload(state,scene,job,stats,boost){
    if(cached?.scene===scene&&!!boost===!!cached.boost)return cached;
    clear();
    const start=performance.now(),{device}=state,objects=[],alloc=allocator(device,objects);
    const budget=(boost?.model||(navigator.deviceMemory>=16?1280:navigator.deviceMemory>=8||!navigator.deviceMemory?1024:384))*MB;
    const pages=[],[cx,cy,cz]=scene.mid;
    const capacity=scene.tiles?.length===0?1:Math.min(MAX_FACES,Math.max(1,scene.instances||65536));
    const records=new Uint32Array(capacity*3),coords=new Float32Array(4*4096);
    const lengths=Uint32Array.from(scene.kinds,s=>s.faces.length);
    const materials=Uint8Array.from(scene.kinds,s=>s.faces.some(f=>f.t.blend)?2:0);
    let bytes=0,submitted=0,total=0,maxFaces=1,radius=Math.max(8,scene.displayRadius||0);
    let used=0,count=0,faces=0,blend=0,loX,loY,loZ,hiX,hiY,hiZ;
    function anchor(x,y,z,pad){
      loX=count?Math.min(x,loX):x;hiX=count?Math.max(x+pad,hiX):x+pad;
      loY=count?Math.min(y,loY):y;hiY=count?Math.max(y+pad,hiY):y+pad;
      loZ=count?Math.min(z,loZ):z;hiZ=count?Math.max(z+pad,hiZ):z+pad;
      radius=Math.max(radius,Math.abs(x)+Math.abs(y)+Math.abs(z)+pad*3+8);
      const i=count*4;
      coords[i]=x;coords[i+1]=y;coords[i+2]=z;
      return count++;
    }
    function flush(){
      if(!used)return;
      bytes+=used*12+count*16;
      if(bytes>budget)throw Error('模型超出显存缓存预算');
      pages.push({pieces:alloc(records.subarray(0,used*3)),anchors:alloc(coords.subarray(0,count*4)),
        used,blend,loX,loY,loZ,hiX,hiY,hiZ});
      total+=used;maxFaces=Math.max(maxFaces,faces);used=count=faces=blend=0;
    }
    try{
      const groups=scene.tiles||scene.batches;
      for(let t=0;t<groups.length;t++){
        const tile=groups[t],b=scene.tiles?(tile.mesh||scene.getTile(tile)):tile;
        const runs=b.lengths?b.lengths.length:b.used;
        const regular=!!b.pos,shade=b.bits||b.ao;
        // Most tiles fit in a single page. Their exact face totals and
        // material flags are already known from the mesh builder. Pack
        // them without branching and recomputing face counts per block.
        let ref=-1;
        const whole=regular&&tile.faceCount>0&&tile.faceCount<=MAX_FACES&&runs<=capacity;
        if(whole){
          if(used+runs>capacity||faces+tile.faceCount>MAX_FACES||count===4096)flush();
          const word=anchor(tile.x-cx,tile.y-cy,tile.z-cz,31)<<20;
          const {ids,pos,lengths:span}=b;
          let j=used*3;
          if(span){
            if(shade)for(let i=0;i<runs;i++){
              records[j++]=pos[i]|((span[i]-1)<<15)|word;records[j++]=ids[i];records[j++]=shade[i];
            }else for(let i=0;i<runs;i++){
              records[j++]=pos[i]|((span[i]-1)<<15)|word;records[j++]=ids[i];records[j++]=0;
            }
          }else if(shade)for(let i=0;i<runs;i++){
            records[j++]=pos[i]|word;records[j++]=ids[i];records[j++]=shade[i];
          }else for(let i=0;i<runs;i++){
            records[j++]=pos[i]|word;records[j++]=ids[i];records[j++]=0;
          }
          faces+=tile.faceCount;blend|=tile.layers&2;used+=runs;
        }else for(let i=0;i<runs;i++){
          const model=b.ids[i],length=b.lengths?b.lengths[i]:1,n=lengths[model]*length;
          if(n>MAX_FACES)throw Error('单个方块的模型过于复杂');
          if(used===capacity||faces+n>MAX_FACES||((!regular||ref<0)&&count===4096)){
            flush();ref=-1;
          }
          const j=used*3;
          if(regular){
            if(ref<0)ref=anchor(tile.x-cx,tile.y-cy,tile.z-cz,31);
            records[j]=b.pos[i]|((length-1)<<15)|(ref<<20);
            records[j+1]=model;
          }else{
            const k=i*3;
            records[j]=anchor(b.xyz[k]-cx,b.xyz[k+1]-cy,b.xyz[k+2]-cz,0);
            records[j+1]=model|0x80000000;
          }
          records[j+2]=shade?shade[i]:0;
          faces+=n;blend|=materials[model];used++;
        }
        if(bytes-submitted>=96*MB){
          await device.queue.onSubmittedWorkDone();
          // Changing the camera invalidates the image only. Finish the
          // shared upload so dragging during the first HD pass does not
          // discard hundreds of megabytes and start over on release.
          if(job?.dropModel)return null;
          if(state.error)throw Error(state.error);
          submitted=bytes;
        }
      }
      flush();
      let stack=null;
      if(scene.stack){
        const {nodes,texels}=scene.stack;
        bytes+=nodes.byteLength+texels.byteLength;
        if(bytes>budget)throw Error('模型数据超出当前显存预算');
        if(!state.displayResolve){
          const module=device.createShaderModule({code:globalThis.fyQualityWGSL+globalThis.fyDisplayWGSL});
          const info=await module.getCompilationInfo();
          const errors=info.messages.filter(e=>e.type==='error');
          if(errors.length)throw Error(errors.map(e=>e.lineNum+' '+e.message).join(' / '));
          state.displayResolve=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'resolveDisplays'}});
        }
        stack={nodes:alloc(nodes),texels:alloc(texels)};
      }
      let dense=null;
      if(scene.dense){
        const {kind,buffers}=scene.dense;
        bytes+=scene.displayBytes;
        if(bytes>budget)throw Error('展示实体超出当前显存预算');
        dense={pipeline:await densePipeline(state,kind),buffers:buffers.map(a=>a?alloc(a):null)};
      }
      stats.upload=performance.now()-start;
      const measured={...scene,boundsOnly:true,gpuOnly:true,views:[]};
      cached={scene,measured,pages,objects,bytes,total,maxFaces,stack,dense,inv:.45/radius,boost,
        pools:[],materials:[],materialBudget:boost?boost.materials*MB:Math.max(0,Math.min(64*MB,budget-bytes))};
      return cached;
    }finally{if(cached?.objects!==objects)release(objects)}
  }

  // Bake each distinct projected quad and sprite once. A culled variant only
  // has a list of indices, so AO and textures are shared across variants.
  function shapes(view,alloc){
    if(view.dense?.kind==='grid')return {grid:prepareGridView(view).map(a=>alloc(a)),blend:false};
    const {templates}=view,textures=new Map();
    let {kinds,lookup,quads,blend,minX,maxX,minY,maxY}=templates;
    if(!templates.packed){
      const ids=new Map(),indices=[];
      kinds=new Uint32Array(Math.max(1,templates.length)*8);
      const bounds=new Float32Array(kinds.buffer);
      quads=[];blend=false;minX=maxX=minY=maxY=0;
      function index(q){
        let id=ids.get(q);
        if(id===undefined){id=quads.length;ids.set(q,id);quads.push(q)}
        indices.push(id);
      }
      for(let i=0;i<templates.length;i++){
        const s=templates[i],p=8*i;
        if(s.minX===Infinity)continue;
        minX=Math.min(minX,s.minX);maxX=Math.max(maxX,s.maxX);
        minY=Math.min(minY,s.minY);maxY=Math.max(maxY,s.maxY);
        bounds[p]=s.minX;bounds[p+1]=s.minY;bounds[p+2]=s.maxX;bounds[p+3]=s.maxY;
        kinds[p+4]=indices.length;kinds[p+5]=s.opaque.length;
        for(const q of s.opaque)index(q);
        kinds[p+6]=indices.length;kinds[p+7]=s.trans.length;
        if(s.trans.length)blend=true;
        for(const q of s.trans)index(q);
      }
      if(indices.length>32*MB)throw Error('模型超出显卡索引缓冲区限制');
      lookup=Uint32Array.from(indices);
    }
    let pixels=0;
    const g=templates.geometry,count=g?g.count:quads.length;
    if(count>700000)throw Error('模型超出显卡缓冲区限制');
    const faces=new Float32Array(Math.max(1,count)*44),u=new Uint32Array(faces.buffer);
    for(let i=0;i<count;i++){
      const p=i*44;
      let f,t;
      if(g){
        const k=i*11,c=g.coords;
        f=g.source[g.data[k+10]];t=projectedTexture(f,view.filtered);
        faces[p]=c[k];faces[p+1]=c[k+1];faces[p+2]=c[k+2];
        faces[p+4]=c[k+3];faces[p+5]=c[k+4];faces[p+6]=c[k+5];
        faces[p+8]=c[k+6];faces[p+9]=c[k+7];faces[p+10]=c[k+8];faces[p+11]=c[k+9];
      }else{
        const q=quads[i];f=q.f;t=q.t;
        faces[p]=q.ox;faces[p+1]=q.oy;faces[p+2]=q.od;
        faces[p+4]=q.ax;faces[p+5]=q.ay;faces[p+6]=q.ad;
        faces[p+8]=q.bx;faces[p+9]=q.by;faces[p+10]=q.bd;faces[p+11]=q.sort;
      }
      let offset=textures.get(t);
      if(offset===undefined){
        offset=pixels;textures.set(t,pixels);pixels+=t.w*t.h;
        if(pixels>32*MB)throw Error('材质超出显卡缓冲区限制');
      }
      faces[p+3]=f.u;faces[p+7]=f.v;
      faces[p+12]=f.du;faces[p+13]=f.dv;faces[p+14]=f.eu;faces[p+15]=f.ev;
      faces[p+16]=f.tint[0]*f.light;faces[p+17]=f.tint[1]*f.light;faces[p+18]=f.tint[2]*f.light;
      u[p+20]=offset;u[p+21]=t.w;u[p+22]=t.h;
      if(f.shading){
        u[p+23]=f.shading.mask;
        for(let j=0;j<4;j++){
          const c=f.shading.corners[j];
          u[p+24+j]=c.left;u[p+28+j]=c.right;u[p+32+j]=c.diag;
          faces[p+36+j]=c.kx;faces[p+40+j]=c.ky;
        }
      }
    }
    const atlas=new Uint8Array(Math.max(1,pixels)*4);
    for(const [t,offset] of textures)atlas.set(t.rgba,offset*4);
    const overlap=view.dense?.kind==='overlap'?alloc(overlapGrid(view)):null;
    return {kinds:alloc(kinds),lookup:alloc(lookup),faces:alloc(faces),texels:alloc(atlas),overlap,
      blend,minX,maxX,minY,maxY};
  }
  // Keep projected quads together with the matching GPU buffers. Zoom may
  // cross a texture filtering threshold without changing the projection.
  function projected(model,opts,i,width,height){
    const angle=opts.yaw+180*i;
    if(model.boost){
      const hit=model.materials.find(m=>m.view.angle===angle&&m.view.pitchAngle===opts.pitch);
      if(hit)model.measured.views[i]=hit.view;
    }
    return projectScene(model.measured,opts,angle,width,height,i);
  }
  function materialsFor(device,model,view,temporary,stats){
    const list=model.materials,filtered=!!view.filtered;
    const index=list.findIndex(m=>m.view===view&&m.filtered===filtered);
    if(index>=0){
      const hit=list.splice(index,1)[0];list.unshift(hit);stats.matHits++;
      return hit.mat;
    }
    const mat=shapes(view,allocator(device,temporary)),size=poolBytes(temporary);
    // Retaining uncompressed JS geometry can cost more than the WebGPU
    // buffers. Reserve the longest history for compact packed projections.
    const count=model.boost?(view.templates.packed?10:4):2;
    if(size<=model.materialBudget/(model.boost?1:2)){
      freeSpace(list,size,model.materialBudget,count);
      list.unshift({view,filtered,mat,size,objects:temporary.splice(0)});
    }
    return mat;
  }
  function intersect(page,proj,mat,width,height,row){
    const {scale,tx,ty,view:{rx,rz,dx,dy,dz}}=proj;
    const {loX:x,loY:y,loZ:z,hiX,hiY,hiZ}=page;
    const a=x*rx,b=z*rz,c=hiX*rx,d=hiZ*rz;
    if((Math.min(a,c)+Math.min(b,d)+mat.minX)*scale+tx>width+1||
       (Math.max(a,c)+Math.max(b,d)+mat.maxX)*scale+tx< -1)return false;
    const e=x*dx,f=y*dy,g=z*dz,h=hiX*dx,i=hiY*dy,j=hiZ*dz;
    return (Math.min(e,h)+Math.min(f,i)+Math.min(g,j)+mat.minY)*scale+ty<=row+height+1&&
      (Math.max(e,h)+Math.max(f,i)+Math.max(g,j)+mat.maxY)*scale+ty>=row-1;
  }
  async function stripe(state,model,mat,proj,options,w,rows,row,ss,ctx,x,stats){
    const {device,timed,cull,solid,blend,resolve}=state;
    const objects=[],alloc=allocator(device,objects),U=GPUBufferUsage,T=GPUTextureUsage;
    const width=w*ss,height=rows*ss,length=width*height,bytes=w*rows*4;
    const guide=options._guides?.[x/w],cols=Math.ceil(w/4);
    const pickBytes=guide?cols*Math.ceil(rows/4)*4:0;
    const maxLayers=Math.min(options.boost?8388608:4194304,Math.floor(device.limits.maxStorageBufferBindingSize/16));
    const capacity=mat.blend?Math.min(maxLayers,Math.floor(length*1.6)+65536):1;
    function texture(format){
      const t=device.createTexture({size:[width,height],format,usage:T.RENDER_ATTACHMENT|T.TEXTURE_BINDING});
      objects.push(t);return t.createView();
    }
    function group(pipeline,resources){
      const entries=Object.entries(resources).map(([binding,item])=>({binding:+binding,
        resource:item instanceof GPUBuffer?{buffer:item}:item}));
      return device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries});
    }
    function uniform(pass){
      const {scale,tx,ty,view:{rx,rz,dx,dy,dz,nx,ny,nz}}=proj,{inv}=model;
      const a=new Float32Array(20);
      a.set([rx*scale,0,rz*scale,tx,dx*scale,dy*scale,dz*scale,mat.grid?ty:ty-row*ss,
        nx*inv,ny*inv,nz*inv,inv,width,height,scale,options.light]);
      new Uint32Array(a.buffer).set([mat.grid?row*ss:pass,ss,capacity,w],16);
      return alloc(a,U.UNIFORM|U.COPY_DST);
    }
    try{
      // Single in-flight strip. On roomy devices reuse several recently
      // drawn frame sizes instead of reallocating the full depth/alpha set.
      const pool=model.pools;
      const index=pool.findIndex(t=>t.width===width&&t.height===height&&t.capacity===capacity&&t.bytes===bytes&&t.pickBytes===pickBytes);
      clearTimeout(model.idle);
      let target;
      if(index>=0){
        target=pool.splice(index,1)[0];stats.targetHits++;
      }else{
        const size=(mat.grid?0:12*length+model.maxFaces*8+capacity*16)+2*(bytes+pickBytes)+128;
        freeSpace(pool,size,(options.boost?.targets||0)*MB,options.boost?4:1);
        let color,depth,compact,indirect,heads,layers;
        if(!mat.grid){
          color=texture('rgba8unorm');depth=texture('depth32float');
          compact=alloc(model.maxFaces*8,U.STORAGE);
          indirect=alloc(new Uint32Array([4,0,0,0]),U.STORAGE|U.INDIRECT|U.COPY_DST);
          heads=alloc(length*4);layers=alloc(capacity*16,U.STORAGE);
        }
        const counters=alloc(8+pickBytes,U.STORAGE|U.COPY_DST|U.COPY_SRC);
        const output=alloc(bytes,U.STORAGE|U.COPY_SRC),clockOffset=Math.ceil((bytes+pickBytes+8)/8)*8;
        const readback=alloc(clockOffset+(timed?16:0),U.MAP_READ|U.COPY_DST);
        const querySet=timed?device.createQuerySet({type:'timestamp',count:2}):null;
        if(timed)objects.push(querySet);
        target={width,height,capacity,bytes,pickBytes,color,depth,compact,indirect,heads,layers,counters,output,size,
          readback,querySet,clockOffset,objects:objects.splice(0)};
      }
      pool.unshift(target);
      const {color,depth,compact,indirect,heads,layers,counters,output,readback,querySet,clockOffset}=target;
      const encoder=device.createCommandEncoder();
      const attachment={view:color,loadOp:'load',storeOp:'store'};
      const zAttachment={view:depth,depthLoadOp:'load',depthStoreOp:'store'};
      encoder.clearBuffer(counters);
      if(heads)encoder.clearBuffer(heads);
      if(!mat.grid)encoder.beginRenderPass({
        colorAttachments:[{...attachment,loadOp:'clear',clearValue:[0,0,0,0]}],
        depthStencilAttachment:{...zAttachment,depthLoadOp:'clear',depthClearValue:0},
        timestampWrites:timed?{querySet,beginningOfPassWriteIndex:0}:undefined
      }).end();
      const params=uniform(0),visible=model.pages.filter(p=>intersect(p,proj,mat,width,height,row*ss));
      for(let i=0;i<(mat.blend?2:1);i++){
        const camera=i?uniform(1):params,pipeline=i?blend:solid;
        for(const page of visible){
          if(i&&!page.blend)continue;
          const common={0:camera,5:page.pieces,6:page.anchors};
          encoder.clearBuffer(indirect,4,4);
          const compactPass=encoder.beginComputePass();
          compactPass.setPipeline(cull);
          compactPass.setBindGroup(0,group(cull,{...common,1:mat.kinds,2:mat.lookup,8:compact,9:indirect}));
          compactPass.dispatchWorkgroups(Math.ceil(page.used/128));
          compactPass.end();
          const pass=encoder.beginRenderPass({colorAttachments:[attachment],depthStencilAttachment:i?undefined:zAttachment});
          const resources={...common,3:mat.faces,4:mat.texels,7:compact};
          if(i)Object.assign(resources,{10:heads,11:layers,12:counters,13:depth});
          pass.setPipeline(pipeline);
          pass.setBindGroup(0,group(pipeline,resources));
          pass.drawIndirect(indirect,0);pass.end();
        }
      }
      const timestamps=mat.grid?{querySet,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}:{querySet,endOfPassWriteIndex:1};
      const finish=encoder.beginComputePass({timestampWrites:timed?timestamps:undefined});
      const resolver=model.dense?.pipeline||(model.stack?state.displayResolve:resolve);
      const resources=mat.grid?{0:params,12:counters,15:output}:{0:params,10:heads,11:layers,12:counters,13:depth,14:color,15:output};
      if(model.stack)Object.assign(resources,{16:model.stack.nodes,17:model.stack.texels});
      if(model.dense)model.dense.buffers.forEach((b,k)=>{resources[16+k]=b||(mat.grid?mat.grid[k-2]:mat.overlap)});
      finish.setPipeline(resolver);
      finish.setBindGroup(0,group(resolver,resources));
      finish.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(rows/8));finish.end();
      encoder.copyBufferToBuffer(output,0,readback,0,bytes);
      encoder.copyBufferToBuffer(counters,0,readback,bytes,8+pickBytes);
      if(timed){
        const stamp=alloc(16,U.QUERY_RESOLVE|U.COPY_SRC);
        encoder.resolveQuerySet(querySet,0,2,stamp,0);
        encoder.copyBufferToBuffer(stamp,0,readback,clockOffset,16);
      }
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const data=readback.getMappedRange(),values=new Uint32Array(data,bytes,2);
      const overflow=values[1];
      if(timed){
        const times=new BigUint64Array(data,clockOffset,2),duration=Number(times[1]-times[0])/1e6;
        if(duration>0&&duration<60000)stats.gpuMs=(stats.gpuMs||0)+duration;
      }
      stats.strips++;
      if(!overflow){
        const frame=new ImageData(new Uint8ClampedArray(data,0,bytes),w,rows);
        ctx.putImageData(frame,x,row);
        if(guide){
          guide.ss=ss;guide.inv=model.inv;
          guide.sections.push({row,rows,cols,depth:new Float32Array(data,bytes+8,pickBytes/4).slice()});
        }
      }
      readback.unmap();
      if(state.error)throw Error(state.error);
      return overflow;
    }finally{
      release(objects);
      if(model.pools.length)model.idle=setTimeout(()=>discardTargets(model),options.boost?45000:1800);
    }
  }

  async function paint(state,scene,opts,width,top,ss,ctx,job,stats){
    if(scene.column){
      if(cached?.scene!==scene){clear();cached={scene,objects:[],materials:[],pools:[],trees:[],bytes:0}}
      return drawColumnGPU(state,cached,opts,width,top,ss,ctx,job,stats,allocator);
    }
    const model=await upload(state,scene,job,stats,opts.boost);
    if(!model||job?.canceled)return;
    Object.assign(stats,{backend:'webgpu',adapter:state.adapter,bytes:model.bytes,pages:model.pages.length,runs:model.total,
      strips:0,ss,project:0,gpuMs:null,ratios:[],stackCount:scene.stackCount||0,displayMode:scene.displayMode});
    const cols=opts.dual?2:1,w=width/cols;
    if(w*ss>state.device.limits.maxTextureDimension2D)throw Error('画面宽度超过设备限制');
    // Bound the work per dispatch for arbitrarily deep transparent volumes.
    const pixels=Math.min((opts.boost?.samples||4)*MB,Math.floor(state.device.limits.maxStorageBufferBindingSize/4),
      scene.displayMode==='overlap'?2*MB:scene.gridCount?(opts.boost?.gpu>=4096?4:2)*MB:Infinity);
    const stride=Math.min(top,Math.floor(state.device.limits.maxTextureDimension2D/ss),Math.max(1,Math.floor(pixels/(w*ss*ss))));
    stats.targetHits=stats.matHits=0;
    let opposite;
    for(let i=0;i<cols;i++){
      const objects=[],start=performance.now();
      try{
        const proj=opposite||projected(model,opts,i,w*ss,top*ss);
        stats.ratios[i]=proj.ratio;
        const mat=materialsFor(state.device,model,proj.view,objects,stats);
        stats.project+=performance.now()-start;
        let step=stride;
        for(let row=0;row<top;){
          if(job?.canceled)return;
          const rows=Math.min(step,top-row);
          const pending=stripe(state,model,mat,proj,opts,w,rows,row,ss,ctx,i*w,stats);
          // While the first strip is running on the GPU, fit the opposite
          // view on the CPU. No additional strip or GPU readback is live.
          if(!i&&cols===2&&scene.tiles&&!opposite){
            const t=performance.now();
            try{opposite=projected(model,opts,1,w*ss,top*ss)}
            catch(e){await pending;throw e}
            stats.project+=performance.now()-t;
          }
          const overflow=await pending;
          if(overflow===2)throw Error('透明层数超过显卡合成上限');
          if(overflow){
            if(rows<=1)throw Error('透明像素超出显卡合成缓冲区');
            step=Math.floor(rows/2);continue;
          }
          row+=rows;
          if(scene.progress)scene.progress(Math.floor((i+row/top)*100/cols));
        }
      }finally{release(objects)}
    }
    stats.materialBytes=poolBytes(model.materials);
    stats.targetBytes=poolBytes(model.pools);
    stats.angles=model.materials.length;
    stats.poolSize=model.pools.length;
  }
  async function render(scene,opts,width,top,ss,ctx,job){
    const start=performance.now();
    if(opts.hd==='cpu'){clear();return {backend:'cpu',reason:'手动选择'}}
    if(failedScene===scene&&failedBoost===!!opts.boost)return {backend:'cpu',reason:failedReason};

    const state=await warm();
    if(!state||unavailable)return {backend:'cpu',reason:unavailable};
    const {device}=state,stats={upload:0};
    const lighter=plan=>({...plan,samples:4,targets:64,materials:32,reduced:true});
    if(opts.boost&&cached?.scene===scene&&cached.boost?.reduced)opts={...opts,boost:lighter(opts.boost)};
    let memoryPressure=false;
    try{
      device.pushErrorScope('out-of-memory');
      device.pushErrorScope('validation');
      let problem;
      const samples=(opts.dual?width:width*2)<=device.limits.maxTextureDimension2D?2:ss;
      try{await paint(state,scene,opts,width,top,samples,ctx,job,stats)}
      catch(error){problem=error}
      const invalid=await device.popErrorScope(),oom=await device.popErrorScope();
      memoryPressure=!!oom||/out.of.memory|failed to allocate|allocation failed/i.test(problem?.message||state.error);
      if(invalid||oom||problem||state.error)throw Error(invalid?.message||oom?.message||problem?.message||state.error);
      if(opts.boost?.reduced)stats.reduced=true;
      stats.elapsed=performance.now()-start;
      return stats;
    }catch(error){
      clear();
      failedReason=error.message||'硬件渲染不可用';
      // A handful of very deep pixels belong to this angle alone. They
      // must not permanently turn off GPU acceleration for the whole file.
      if(/透明层数|透明像素|画面宽度/.test(failedReason)){
        return {backend:'cpu',reason:failedReason};
      }
      if(memoryPressure&&opts.boost&&!opts.boost.reduced&&!job?.canceled&&!unavailable){
        state.error='';
        await device.queue.onSubmittedWorkDone().catch(()=>{});
        ctx.clearRect(0,0,width,top);
        const next=await render(scene,{...opts,boost:lighter(opts.boost)},width,top,ss,ctx,job);
        next.elapsed=performance.now()-start;return next;
      }
      failedScene=scene;failedBoost=!!opts.boost;
      console.warn('高清渲染回退 CPU',failedReason);
      return {backend:'cpu',reason:failedReason};
    }
  }
  return {render,warm,precompile,clear,trim};
}
