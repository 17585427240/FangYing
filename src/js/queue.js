'use strict';
// The same renderer is used locally and in the isolated high-detail worker.
// Large files live in the worker for their whole lifetime. Only a small
// interactive model, status and finished images need to cross the boundary.
function rasterServer(){
  let current,canvas,fileData,assets,preview=null,workerSource,libraryData;
  const quality=qualityRenderer();
  const cpu=gridCPU();
  let refinement=null;
  function stopRefine(){
    if(refinement){refinement.active=false;clearTimeout(refinement.timer);refinement=null}
  }
  function refineAfterImage(model,opts,epoch){
    // A near LOD is only drawn at 2x and above. Don't build or transfer
    // a second shell while the user is looking at the whole scene.
    if(!model.refine||!opts.boost?.lod||opts.zoom<2||opts.hd==='cpu'||refinement)return;
    const task=refinement={active:true,painting:false};
    task.timer=setTimeout(async()=>{
      if(!task.active||model!==current)return;
      try{
        const near=await model.refine(task,opts.boost.lod);
        if(task.active&&model===current&&near)self.postMessage({near,epoch},[near.faces.buffer]);
      }catch(error){console.warn('已保留原预览层级',error.message)}
    },350);
  }
  const progress=p=>self.postMessage({progress:p});
  const yieldToMessages=()=>new Promise(resolve=>setTimeout(resolve,0));
  self.onmessage=async e=>{
    const {mesh,opts,width,top,ss,meta,action}=e.data;
    if(action==='warm'){quality.warm();return}
    if(action==='trim'||action==='park'){
      stopRefine();
      if(action==='park'||e.data.all)quality.clear();else quality.trim(false);
      cpu.clear();
      if(canvas){canvas.width=canvas.height=1;canvas=null}
      return;
    }
    if(action==='cancel-preview'){
      if(preview&&preview.token===e.data.token){
        preview.canceled=true;
        cpu.cancel();
        if(e.data.dropModel)preview.dropModel=true;
      }
      return;
    }
    try{
      if(action){
        stopRefine();quality.clear();cpu.clear();
        const preload=action==='load'&&e.data.file.size>=128*1024;
        if(opts.hd!=='cpu'&&(action!=='load'||preload))quality.warm();
        let source;
        const profile={};
        if(action==='load'){
          const file=e.data.file;
          workerSource=e.data.sourceCode;
          libraryData=e.data.library;
          // Read-only model resources can inflate while the first large
          // input windows are being read. Small imports use the main copy.
          const pendingAssets=preload?openLibrary(libraryData).catch(()=>null):null;
          const scanner=parallelCounter(workerSource,progress,profile,opts.boost,
            opts.hd==='cpu'?null:()=>quality.precompile('grid'));
          const onDisplay=opts.hd!=='cpu'&&opts.displays?quality.precompile:null;
          try{fileData=await readLitematic(file,file.name,{progress,timing:profile,scanner,transferSmall:true,
            trackFile:true,boost:opts.boost,onDisplay})}
          finally{scanner?.close()}
          fileData.profile=profile;
          if(!fileData.packed){
            const wire=fileData.blockWire;
            self.postMessage({source:fileData},wire?[wire.refs.buffer]:[]);
            fileData=null;return;
          }
          if(opts.hd!=='cpu'){
            quality.warm();
            // This hint only starts shader compilation. The exact material
            // flags still select the pipeline when the model is drawn.
            if(fileData.stats?.materials?.some(v=>/glass|water|ice$|slime_block|honey_block|portal/.test(v.b.name)))
              quality.precompile('alpha');
          }
          source={...fileData,packed:undefined,displaySets:undefined,large:true,entities:{length:fileData.entityCount??fileData.entities.length}};
          progress(0);
          assets=(await pendingAssets)||await openLibrary(libraryData);
        }
        const buildStart=performance.now();
        const result=await buildParallel(assets,fileData,opts,progress,workerSource,libraryData,profile);
        profile.build=performance.now()-buildStart;
        result.proxy.profile=profile;
        // These coordinates belong exclusively to the moving preview.
        // Neither the stationary renderer nor region rebuilds use them.
        // Deduplicate shared high/low levels before transferring ownership.
        const move=new Set(),{draft}=result.proxy;
        if(draft.grid){
          for(const kind of draft.kinds)for(const f of kind.faces)move.add(f.t.rgba.buffer);
        }else if(draft.column){
          move.add(draft.column.boxes.buffer);
          for(const wall of draft.column.walls)move.add(wall.buffer);
        }
        else if(draft.overview){
          for(const level of [draft.overview.high,draft.overview.low]){
            move.add(level.points.buffer);move.add(level.outline.buffer);
            if(level.shell)move.add(level.shell.faces.buffer);
          }
        }else for(const b of draft.batches){
          move.add(b.xyz.buffer);move.add(b.ids.buffer);move.add(b.bits.buffer);
        }
        self.postMessage({source,proxy:result.proxy},[...move]);
        current=result;
        return;
      }
      if(mesh){stopRefine();quality.clear();cpu.clear();current=mesh}
      if(refinement)refinement.painting=true;
      if(current.tiles)current.progress=progress;
      const start=performance.now();
      const job=meta?null:(preview={token:e.data.token,canceled:false});
      const poster=meta?dimensions(opts,width):null;
      const height=poster?poster[2]:top,fullHeight=poster?poster[1]:top;
      // The HD renderer writes RGBA strips directly to the final poster.
      // No full-resolution GPU canvas copy is needed for PNG encoding.
      if(meta||!canvas||canvas.width!==width||canvas.height!==fullHeight){
        if(canvas)canvas.width=canvas.height=1;
        canvas=new OffscreenCanvas(width,fullHeight);
      }
      // WebGPU has already read the strips back. A CPU-backed assembly
      // surface avoids a second GPU copy for every cached preview.
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.clearRect(0,0,width,fullHeight);
      if(!meta)opts._guides=[];
      const renderer=await quality.render(current,opts,width,height,ss,ctx,job);
      const staged=renderer.backend==='webgpu'||(!job?.canceled&&await cpu.render(current,opts,width,height,ss,ctx,job,renderer));
      if(job?.canceled){preview=null;self.postMessage({discarded:true});return}
      if(meta){
        if(staged){
          if(opts.bg!=='transparent'){
            ctx.save();ctx.globalCompositeOperation='destination-over';
            ctx.fillStyle=opts.bg;ctx.fillRect(0,0,width,height);ctx.restore();
          }
          if(opts.info)drawInfo(ctx,opts,meta,width,height);
        }else paintPoster(canvas,current,opts,meta,width,ss);
        renderer.elapsed=performance.now()-start;
        const blob=await canvas.convertToBlob({type:'image/png'});
        renderer.encode=performance.now()-start-renderer.elapsed;
        self.postMessage({blob,renderer});
      }else{
        if(!staged){
          ctx.clearRect(0,0,width,top);
          const slice=opts.dual?width/2:width;
          renderer.ratios=[];
          for(let i=0;i<(opts.dual?2:1);i++){
            const yaw=opts.yaw+180*i;
            if(!current.column&&current.tiles&&current.instances>1e6){
              viewGeometry(current,yaw,opts.pitch,i);
              await yieldToMessages();
              if(job.canceled)break;
            }
            renderer.ratios[i]=paintView(ctx,current,opts,yaw,i*slice,slice,top,ss,i);
            if(current.tiles&&opts.dual&&!i&&current.instances>1e6){
              await yieldToMessages();
              if(job.canceled)break;
            }
          }
        }
        preview=null;
        if(job.canceled){self.postMessage({discarded:true});return}
        const bitmap=canvas.transferToImageBitmap();
        renderer.elapsed=performance.now()-start;
        const guides=opts._guides;
        self.postMessage({bitmap,renderer,guides},[bitmap,...guides.flatMap(g=>g?.sections.map(s=>s.depth.buffer)||[])]);
        refineAfterImage(current,opts,e.data.epoch);
      }
    }catch(error){self.postMessage({failure:error.message||String(error)})}
    finally{
      if(meta&&canvas){canvas.width=canvas.height=1;canvas=null}
      if(refinement&&!action)refinement.painting=false;
    }
  };
}
function renderQueue(){
  let worker=null,installed=null,running=null,next=null,save=null,token=0,trimPending=0,epoch=0;
  function off(){
    if(worker)worker.terminate();
    worker=null;installed=null;
  }
  function complete(result){
    const job=running;
    running=null;
    if(result?.failure&&!job?.command&&!job?.model?.large)off();
    try{job?.done(result)}finally{pump()}
  }
  function pump(){
    if(!running&&trimPending){worker?.postMessage({action:'trim',all:trimPending===2});trimPending=0}
    if(running||(!next&&!save))return;
    running=save||next;
    if(save)save=null;else next=null;
    if(!worker){complete(null);return}
    try{
      if(running.command){
        if(running.command.action==='load')running.command.sourceCode=document.getElementById('engine').textContent;
        worker.postMessage(running.command);return
      }
      const {model,opts,width,top,ss,meta}=running;
      let mesh=null;
      if(!model.large&&installed!==model){
        mesh={kinds:model.kinds,batches:model.batches,mid:model.mid,instances:model.instances,
          textCount:model.textCount,textRadius:model.textRadius};
      }
      if(model.large&&!meta)running.token=++token;
      worker.postMessage({mesh,opts,width,top,ss,meta,epoch,token:running.token});
      installed=model;
    }catch{off();complete(null)}
  }
  if(typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
    try{
      const code=document.getElementById('engine').textContent+'\n;('+rasterServer.toString()+')();';
      const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
      try{worker=new Worker(url)}finally{URL.revokeObjectURL(url)}
      worker.onmessage=e=>{
        if(e.data.near){
          if(e.data.epoch===epoch&&installed?.draft?.overview&&installed===scene&&opt.boost&&!running?.command){
            installed.draft.overview.near=e.data.near;installed.lodBytes=e.data.near.faces.byteLength;
            if(readyMesh===installed)readyMesh=null;
            queueHardware(installed,20);
          }
          return;
        }
        if(e.data.progress!=null){running?.report?.(e.data.progress);return}
        complete(e.data);
      };
      worker.onmessageerror=worker.onerror=()=>{off();complete(null)};
    }catch{off()}
  }
  return {
    command(command,report){
      return new Promise((resolve,reject)=>{
        next=null;
        save={command,report,done(result){
          if(!result||result.failure)reject(Error(result?.failure||'后台渲染中断，请重新打开文件。'));
          else resolve(result);
        }};
        pump();
      });
    },
    close(){
      off();next=null;
      const job=running,waiting=save;running=save=null;
      const canceled={failure:'已取消打开投影。'};
      job?.done(canceled);waiting?.done(canceled);
    },
    preview(job){next=job;pump()},
    export(job){save=job;pump()},
    invalidate(dropModel=false){
      next=null;
      if(!dropModel&&running?.tracking&&running.tracking===lastDrag)return;
      if(worker&&running?.token&&(!running.canceled||dropModel)){
        running.canceled=true;
        worker.postMessage({action:'cancel-preview',token:running.token,dropModel});
      }
    },
    warm(){worker?.postMessage({action:'warm'})},
    trim(all){epoch++;trimPending=Math.max(trimPending,all?2:1);pump()},
    park(){epoch++;worker?.postMessage({action:'park'})},
    get idle(){return !!worker&&!running&&!next&&!save},
    get active(){return !!worker}
  };
}
function renderExport(model,opts,data,width){
  const {name,created,totalBlocks,volume,size,version,dataVersion,displayCount,textCount}=data;
  const meta={name,created,totalBlocks,volume,size,version,dataVersion,displayCount,textCount};
  const ss=width<=4096?2:1;
  return new Promise((resolve,reject)=>{
    outputQueue.export({model,opts,width,ss,meta,report(percent){
      $('progress').textContent=percent===100?'正在生成 PNG…':'正在分块渲染 '+width+' px　'+percent+'%';
    },done(result){
      window.__fyExport=result?.renderer||{backend:'cpu',reason:'主线程兼容模式'};
      if(result?.blob){resolve(result.blob);return}
      try{
        const surface=newCanvas(1,1);
        if(model.large&&!model.local)throw Error(result?.failure||'后台渲染中断，请重新打开投影后再导出。');
        paintPoster(surface,model.local||model,opts,meta,width,ss);
        surface.toBlob(blob=>{
          surface.width=surface.height=1;
          if(blob)resolve(blob);else reject(Error('导出失败，请尝试较小宽度。'));
        },'image/png');
      }catch(e){reject(e)}
    }});
  });
}
let outputQueue=renderQueue();
let gpu,readyMesh,accelTimer,surfaceTimer,previewID=0,qualityCache=[],motionSurface=null,viewLayout=null,localFrame=null;
window.__fyStable=false;
function announce(text){
  const label=document.getElementById('engineStatus');
  if(label&&label.textContent!==text)label.textContent=text;
}
function queueHardware(model,delay=45){
  if(readyMesh===model||!model.faceCount||gpu===null||(model.draft?.grow>1&&!model.draft?.overview))return;
  clearTimeout(accelTimer);
  accelTimer=setTimeout(()=>{
    if(model!==scene||busy||pendingLayer||(lastDrag&&!model.draft?.overview&&model.faceCount>50000))return;
    try{
      if(gpu===undefined)gpu=makeGpuPreview();
      if(gpu&&gpu.prepare(model.draft||model)){
        readyMesh=model;
      }else{readyMesh=null;gpu?.clear()}
    }catch{gpu?.dispose();gpu=null;readyMesh=null}
  },delay);
}
function clearPreview(keepTrail=false){
  clearTimeout(surfaceTimer);clearTimeout(accelTimer);clearTimeout(quietTimer);cancelAnimationFrame(frame);
  settleMotion=null;previewID++;outputQueue.invalidate(true);
  for(const c of qualityCache)c.image.close?.();
  qualityCache.length=0;localFrame=null;
  hideNavigator();if(!keepTrail)clearCameraTrail();
  if(gpu)gpu.clear();readyMesh=null;
}
function snapshot(o){return {...o,pan:[o.pan[0].slice(),o.pan[1].slice()]}}
function currentRatios(){
  return qualityCache.find(c=>c.model===scene&&c.opts.yaw===opt.yaw&&c.opts.pitch===opt.pitch)?.renderer?.ratios;
}
function sizePreview(r=$('stage').getBoundingClientRect()){
  const [w,h]=dimensions(opt,outputWidth);
  const scale=Math.min(r.width/w,r.height/h);
  if(scale<=0)return null;
  const cw=Math.max(2,w*scale),ch=Math.max(2,h*scale);
  if(!viewLayout||Math.abs(cw-viewLayout.cw)>.01||Math.abs(ch-viewLayout.ch)>.01){
    $('paper').style.width=cw+'px';$('paper').style.height=ch+'px';
  }
  // Cover every physical display pixel, retaining extra supersampling on
  // small posters. Do not scale an already large window by another 1.55x.
  const preview=Math.max(cw*devicePixelRatio,Math.min(cw*1.55,1536));
  const width=Math.max(2,Math.round(Math.min(3000,preview)/2)*2);
  const [,height,top]=dimensions(opt,width);
    // Keep the navigator off the counts and name when the poster fills the
    // window. Do not move it if there is already space beside the poster.
    const inset=opt.info&&(r.width-cw)<340?Math.round((r.height-ch)/2+ch*(height-top)/height):0;
    const bottom=(7+inset)+'px',panel=$('overviewPanel');
    if(panel.style.bottom!==bottom)panel.style.bottom=bottom;
  const aspect=top*(opt.dual?2:1)/width,fit=usesStage(opt)?.965:.9;
  const prior=restoringView||viewLayout;
  restoringView=null;
  if(prior&&(prior.aspect!==aspect||prior.fit!==fit)){
    const ratios=prior.ratios||currentRatios();
    const entry=cameraTrail[cameraIndex],adjust=sameCamera(entry?.pose,opt);
    if(ratios)opt.pan=opt.pan.map((p,i)=>reframePan(p,opt.pivots?.[i]?1:ratios[i]||ratios[0],prior.aspect,aspect,opt.pivots?.[i]?1:fit/prior.fit));
    if(adjust){entry.pose.pan=opt.pan.map(p=>p.slice());entry.fit=fit;entry.aspect=aspect}
  }
  return viewLayout={cw,ch,width,height,top,aspect,fit};
}
// Only invalidate what changed. During a pan the other view and the
// footer stay on the same backing store, including on software canvases.
function paperContext(layout,cached=null){
  const {width,height,top}=layout,cols=opt.dual?2:1;
  const drag=lastDrag,same=drag&&drag.sheet===layout&&cv.width===width&&cv.height===height;
  const one=same&&cached&&drag.pan&&drag.shown===cached&&drag.zoom===opt.zoom&&drag.bg===opt.bg;
  const first=one?drag.view:0,end=one?first+1:cols;
  if(drag){drag.sheet=layout;drag.shown=cached;drag.zoom=opt.zoom;drag.bg=opt.bg}
  if(cv.width!==width)cv.width=width;
  if(cv.height!==height)cv.height=height;
  const ctx=cv.getContext('2d'),x=first*width/cols,w=(end-first)*width/cols;
  if(opt.bg==='transparent')ctx.clearRect(x,0,w,top);
  else{ctx.fillStyle=opt.bg;ctx.fillRect(x,0,w,top)}
  if(opt.info&&!same)drawInfo(ctx,opt,source,width,top);
  return {ctx,first,end};
}
function canReuse(c,layout,exact){
  if(pendingLayer||c.model!==scene||c.width!==layout.width||c.top!==layout.top)return false;
  const o=c.opts;
  if(!!o.boost!==!!opt.boost||o.hd!==opt.hd||o.dual!==opt.dual||o.pitch!==opt.pitch||o.yaw!==opt.yaw||o.light!==opt.light||usesStage(o)!==usesStage(opt))return false;
  const ratio=opt.zoom/o.zoom;
  for(let i=0;i<(o.dual?2:1);i++){
    if(o.pivots?.[i]!==opt.pivots?.[i])return false;
    for(let j=0;j<2;j++){
      const a=o.pan[i][j],b=opt.pan[i][j];
      if(exact){
        if(Math.abs(ratio-1)>1e-9||Math.abs(a-b)>1e-9)return false;
      }else{
        const extent=.5/(o.visibleArea?.[j]||1);
        if((o.pivots?.[i]||Math.abs(a)+(usesStage(o)?.965:.9)*o.zoom/2>extent)&&Math.abs(b-ratio*a)+.5>ratio*extent+.00001)return false;
      }
    }
  }
  return true;
}
function detailCache(layout){
  // At or below fit the worker keeps the complete image centred.
  // Fractional offsets are applied once at display time. A pan must not
  // re-rasterize tiny triangles on a different sample grid on mouse-up.
  return qualityCache.find(c=>canReuse(c,layout,true)||
    (opt.zoom<=1&&c.opts.zoom===opt.zoom&&canReuse(c,layout,false)));
}
function showCached(c,layout){
  const {width:w,top:h}=layout,{ctx,first,end}=paperContext(layout,c);
  const cols=opt.dual?2:1,sw=w/cols,s=opt.zoom/c.opts.zoom;
  const iw=c.image.width/cols,ih=c.image.height,padX=(iw-sw)/2,padY=(ih-h)/2;
  for(let i=first;i<end;i++){
    const x=sw*(i+.5+opt.pan[i][0]-s*(.5+c.opts.pan[i][0])),y=h*(.5+opt.pan[i][1]-s*(.5+c.opts.pan[i][1]));
    ctx.save();ctx.beginPath();ctx.rect(i*sw,0,sw,h);ctx.clip();
    if(s<.6)ctx.imageSmoothingQuality='medium';
    ctx.drawImage(c.image,i*iw,0,iw,ih,x-padX*s,y-padY*s,iw*s,ih*s);
    ctx.restore();
  }
}
function markStable(cached=false){
  meter.complete(cached);
  scheduleNavigator();recordCamera();
  window.__fyStable=true;
  announce((window.__fyRenderer?.backend==='webgpu'?'WebGPU 高清':'CPU 高清')+(scene?.repeat?' · 重复层加速':''));
  queueHardware(scene);
  clearTimeout(surfaceTimer);
  surfaceTimer=setTimeout(()=>{
    if(!window.__fyStable)return;
    gpu?.releaseSurface();
    if(motionSurface){motionSurface.width=motionSurface.height=1;motionSurface=null}
  },900);
}
function requestDetail(id,layout,tracking=null){
  if(!scene||!layout||id!==previewID||pendingLayer)return;
  if(!tracking)meter.begin();
  const cached=detailCache(layout);
  if(cached){
    if(!tracking){memoryManager.useFrame(cached);window.__fyRenderer=cached.renderer;showCached(cached,layout);markStable(true)}
    return;
  }
  const {width,top}=layout,model=scene,opts=snapshot(opt),ss=scene.faceCount>110000?1:2;
  if(opts.zoom<=1&&!opts.pivots?.some(Boolean)&&outputQueue.active)opts.pan=[[0,0],[0,0]];
  let outerW=width,outerH=top;
  if(model.large&&opt.zoom>1&&opts.hd!=='cpu'&&window.__fyRenderer?.backend==='webgpu'){
    // The padding budget is in output pixels, independent of model size.
    const cols=opts.dual?2:1;
    const more=opts.boost?.gpu>=2048;
    // On a stationary close-up spend the first GPU pass near the viewport.
    // A long pan still replenishes the larger offscreen buffer while moving.
    const budget=more?(tracking?3200000:2000000):1350000;
    const pad=Math.min(more?.5:.22,(Math.sqrt(1+budget/(width*top))-1)*.5);
    outerW+=2*cols*Math.floor(width*pad/cols);outerH+=2*Math.floor(top*pad);
    opts.visibleArea=[width/outerW,top/outerH];
  }
  const label=model.repeat?'重复层高清渲染':model.gridCount?'体素追踪':model.displayMode==='facing'?'展示实体遮挡计算':model.displayMode==='sheet'?'分层渲染':'分块渲染';
  if(model.large&&!tracking)announce(label+'中…');
  outputQueue.preview({model,opts,width:outerW,top:outerH,ss,tracking,report(percent){
    if(!tracking&&id===previewID&&scene===model)announce(label+' '+percent+'%');
  },done(result){
    if(scene!==model||(tracking?lastDrag!==tracking:id!==previewID)){result?.bitmap?.close();return}
    if(tracking&&!result?.bitmap)return;
    const renderer=result?.renderer||{backend:'cpu',reason:'主线程兼容模式'};
    if(!tracking)window.__fyRenderer=renderer;
    if(!result?.bitmap){
      if(model.large&&!model.local){
        meter.failed();announce('渲染未完成');
        message(result?.failure||'后台渲染中断，请重新打开投影。',true);
        return;
      }
      delete opts.visibleArea;opts.pan=opt.pan.map(p=>p.slice());opts._guides=[];
      paintPoster(cv,model.local||model,opts,source,width,ss);
      localFrame={model,opts,guides:opts._guides};
    }else{
      localFrame=null;
      const c={image:result.bitmap,model,opts,width,top,renderer,guides:result.guides};
      if(tracking&&!canReuse(c,viewLayout,false)){c.image.close();return}
      qualityCache.unshift(c);
      if(!memoryManager.keepFrames()){
      // Retain one fitted frame when inspecting a zoomed-in detail.
      const fit=qualityCache.slice(1).findIndex(v=>v.opts.zoom===1&&v.opts.pan.every(p=>!p[0]&&!p[1])&&canReuse(v,layout,false));
      const keep=fit<0?1:fit+1;
      for(let i=qualityCache.length-1;i>0;i--)if(i!==keep)qualityCache.splice(i,1)[0].image.close();
      }
      showCached(c,layout);
    }
    if(!tracking)markStable();
  }});
}
function movingFrame(layout,drag=lastDrag){
  if(!layout)return;
  clearTimeout(surfaceTimer);
  // Sweeping back across a previous angle should not substitute a bitmap
  // captured at a different scale for just one frame of the rotation.
  const rotating=drag&&!drag.pan;
  updateNavigator(false);
  const cached=!rotating&&(detailCache(layout)||qualityCache.find(c=>canReuse(c,layout,false)&&
    (readyMesh!==scene||opt.zoom/c.opts.zoom<(opt.zoom>=4?3:1.65))));
  // For long pans replenish the detail buffer while the pointer is still
  // down. There is only one in-flight job and at most one pending position.
  if(lastDrag?.pan&&scene.large&&!pendingLayer&&opt.zoom>1&&window.__fyRenderer?.backend==='webgpu'){
    const moved=!cached||cached.opts.pan.some((p,i)=>p.some((v,j)=>
      Math.abs(v-opt.pan[i][j])>.3*(1/(cached.opts.visibleArea?.[j]||1)-1)));
    if(moved)requestDetail(previewID,layout,lastDrag);
  }
  if(cached){
    showCached(cached,layout);
    return;
  }
  const useGL=readyMesh===scene&&!pendingLayer&&gpu;
  const {ctx}=paperContext(layout);
  const plan=motionPlan(layout,opt,scene,useGL);
  if(useGL&&gpu.draw(ctx,scene.draft||scene,plan.opts,plan.width,plan.top,meter.gpuTimer())){
    announce(scene.draft?.overview?.near&&opt.boost&&opt.zoom>=2?'GPU 加速 · 近景':'GPU 加速');
  }else{
    const {opts,width,top:h}=useGL?motionPlan(layout,opt,scene,false):plan;
    if(!motionSurface)motionSurface=newCanvas(width,h);
    if(motionSurface.width!==width)motionSurface.width=width;
    if(motionSurface.height!==h)motionSurface.height=h;
    let stats;
    try{stats=quickModel(motionSurface,scene,opts,width,h,pendingLayer)}
    catch(error){
      // A failed interactive draft must not prevent an exact worker frame.
      console.warn('快速预览不可用',error);
      announce('等待完整渲染…');
      return;
    }
    opts.present(ctx,motionSurface);
    if(pendingLayer&&stats&&!scene.large){
      const regular=stats.entityCount-(stats.textCount||0);
      $('visible').textContent=fmt(stats.blockCount)+' 方块'+(stats.textCount?' · '+fmt(stats.textCount)+' 文字展示':'')+
        (regular?' · '+fmt(regular)+' 普通实体':'');
      $('empty').hidden=stats.blockCount+stats.entityCount>0;
    }
    announce('快速预览');
  }
}
