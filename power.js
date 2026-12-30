'use strict';
// Cache sizes are soft limits in MiB, not reservations. Browser-only
// deviceMemory is a coarse hint, so automatic acceleration is opt-in there.
function cachePolicy(machine,mode,sample,cores,deviceMemory){
  const m=machine||{},ram=m.ram||Math.max(2,deviceMemory||8)*1024;
  const video=m.video||0,free=sample?.capacity&&sample.system?.ram!=null?
    (sample.capacity-sample.system.ram)/1048576:(m.free||ram*.64);
  const vfree=video-(sample?.system?.vram||0)/1048576;
  const large=ram>=15360&&video>=6000;
  const tight=free<Math.max(1536,ram*.08)||(video>=2048&&vfree<Math.max(768,video*.1));
  if(mode==='balanced'||tight||mode!=='fast'&&!large)return null;
  const bucket=(n,l,h)=>Math.max(l,Math.min(h,Math.floor(n/64)*64));
  const host=bucket(Math.min(ram*.40,free*.68),768,12288);
  const gpu=video?bucket(Math.min(video*.5,vfree*.7),512,12288):ram>=7168?2560:832;
  const roomy=host>=4096&&gpu>=4096;
  return {host,gpu,
    mesh:bucket(host*.42,512,4608),packed:bucket(host*.1,192,1024),
    inline:bucket(host*.06,64,512),pages:bucket(host*.055,64,512),
    workers:Math.max(1,Math.min(cores-2,roomy?10:host>=2048?6:3)),
    // A parked model keeps its worker, geometry and GPU page buffers.
    files:roomy?3:host>=2048&&gpu>=1536?1:0,
    parkHost:Math.floor(host*.38),parkGPU:Math.floor(gpu*.32),
    frames:bucket(Math.min(host,gpu)*.055,32,512),views:roomy?24:10,
    targets:bucket(gpu*.18,128,2048),materials:bucket(gpu*.125,96,1280),
    // Always leave space for the swap chain, encoder and export surfaces.
    model:bucket(gpu*.48,320,6144),samples:gpu>=7168?32:gpu>=2048?16:gpu>=1024?8:4,
    motion:gpu>=6144?12:gpu>=2048?8:5.6,
    lod:bucket(Math.min(host,gpu)*.08,0,768)};
}
// Synchronous WebView storage can hold up the first paint for seconds.
// The desktop host supplies these two preferences before the page runs.
// A previous profile is read once so upgrades keep the user's settings.
function studioSettings(){
  const native=window.__fySettings;
  let [mode,nav]=(native||'').split('|');
  if(!native||native==='migrate'){
    try{
      mode=localStorage.getItem('fangying.performance.v1');
      nav=localStorage.getItem('fangying.navigator');
    }catch{}
  }
  const settings={mode:['auto','fast','balanced'].includes(mode)?mode:'auto',nav:nav!=='off'};
  settings.save=()=>{
    const nav=settings.nav?'on':'off';
    try{
      if(native)window.chrome.webview.postMessage('fy-pref|'+settings.mode+'|'+nav);
      else{
        localStorage.setItem('fangying.performance.v1',settings.mode);
        localStorage.setItem('fangying.navigator',nav);
      }
    }catch{}
  };
  if(native==='migrate')settings.save();
  return settings;
}
function makeCacheManager(){
  const unit=1048576,mode=document.getElementById('cacheMode');
  const known=window.__fyMachine,parked=[];
  const plan=()=>cachePolicy(known,mode.value,usage,navigator.hardwareConcurrency||4,navigator.deviceMemory);
  const frameSize=f=>f.image.width*f.image.height*4+
    (f.guides?.reduce((bytes,g)=>bytes+(g?.sections.reduce((n,s)=>n+s.depth.byteLength,0)||0),0)||0);
  const framesSize=frames=>frames.reduce((sum,f)=>sum+frameSize(f),0);
  let usage=null,guarded=false,hits=0,restores=0;
  mode.value=studioPrefs.mode;
  function label(){
    const auto=cachePolicy(known,'auto',usage,navigator.hardwareConcurrency||4,navigator.deviceMemory);
    mode.options[0].textContent=auto?'自动 · 极速':'自动 · 均衡';
  }
  label();
  function release(entry){
    for(const frame of entry.frames)frame.image.close?.();
    entry.queue.close();
  }
  function prune(p=plan()){
    let ram=0,video=0;
    for(let i=0;i<parked.length;i++){
      const item=parked[i];
      ram+=item.ram;video+=item.video;
      if(!p||i>=p.files||ram>p.parkHost*unit||video>p.parkGPU*unit){
        for(const old of parked.splice(i))release(old);
        break;
      }
    }
  }
  // Park only a complete, idle default-geometry scene. Reopening a file
  // always verifies all original byte windows before touching its worker.
  function park(){
    const p=plan();
    if(!p?.files||!scene||!source?.signatures||fileInfo?.demo||scene.local||
       !outputQueue.idle||!window.__fyStable||pendingLayer||lastDrag||!opt?.boost)return false;
    const built=scene.large?scene.settings:opt;
    if(!sameGeometry(built,defaults()))return false;
    const hd=window.__fyRenderer;
    const ram=(scene.cacheBytes||0)+(source.residentBytes||0)+(scene.large?0:source.blocks.length*340)+
      (scene.lodBytes||0)+(scene.displayBytes||0)+Math.min(512*unit,(source.ordinaryEntities??source.entities?.length??0)*512)+
      (scene.large?128:64)*unit+Math.min(scene.faceCount*6,256*unit);
    const video=(hd?.bytes||0)+(hd?.materialBytes||0)+64*unit+framesSize(qualityCache.slice(0,2));
    if(ram>p.parkHost*unit||video>p.parkGPU*unit)return false;
    // Prefer the fitted opening angle to a zoomed detail for the next load.
    const initial=qualityCache.find(c=>c.opts.zoom===1&&c.opts.dual&&c.opts.yaw===45&&c.opts.pitch===35.26439);
    const frames=qualityCache.splice(0,2);
    if(initial&&!frames.includes(initial)){
      frames.push(initial);qualityCache.splice(qualityCache.indexOf(initial),1);
    }
    for(let i=parked.length-1;i>=0;i--)if(parked[i].name===fileInfo.name)release(parked.splice(i,1)[0]);
    outputQueue.trim(false);
    parked.unshift({ram,video,name:fileInfo.name,source,scene,analysis,queue:outputQueue,frames,renderer:hd});
    prune(p);
    return true;
  }
  async function recall(file){
    if(!file||!plan()?.files)return false;
    const prior=parked.find(s=>s.name===file.name);
    if(!prior)return false;
    const start=performance.now();
    let cancelled=false;
    $('cancelOpen').hidden=false;$('cancelOpen').onclick=()=>{cancelled=true};
    const same=prior.source.fileBytes===file.size&&await sameLitematic(file,prior.source.signatures,()=>cancelled,tileProgress);
    if(cancelled)throw Error('已取消打开投影。');
    const index=parked.indexOf(prior);
    if(index<0)return false;
    parked.splice(index,1);
    if(!same||!prior.queue.active){release(prior);return false}
    const settings={...defaults(),...initialView(prior.scene),...makeMeta(file.name,prior.source,false)};
    if(!settings.boost){release(prior);return false}
    const kept=park();
    clearPreview();
    if(!kept)outputQueue.close();
    clearTimeout(layerTimer);pendingLayer=false;lastDrag=null;
    source=prior.source;scene=fullScene=prior.scene;analysis=prior.analysis;
    outputQueue=prior.queue;qualityCache=prior.frames;
    opt=settings;fileInfo={name:file.name,demo:false,verified:performance.now()-start,restored:true};
    window.__fyRenderer=prior.renderer;window.__fyExport=null;restores++;
    fillFileInfo();tab('render');$('render').scrollTop=0;meter.loaded();refresh();
    message('已核对文件内容，恢复缓存中的投影');
    return true;
  }
  function trim(all=true){
    for(const old of parked.splice(0))release(old);
    for(const f of qualityCache.splice(1))f.image.close?.();
    outputQueue.trim(all);
    if(all&&scene?.draft?.overview?.near){
      delete scene.draft.overview.near;scene.lodBytes=0;
      gpu?.clear();readyMesh=null;
      queueHardware(scene);
    }
    if(window.__fyRenderer){
      window.__fyRenderer.targetBytes=0;
      if(all)window.__fyRenderer.materialBytes=0;
    }
  }
  function observe(sample){
    usage=sample;
    if(!known||!opt)return;
    const low=(sample.capacity&&sample.system.ram!=null&&
      (sample.capacity-sample.system.ram)/unit<Math.max(1536,known.ram*.08))||
      (known.video>=2048&&sample.system.vram!=null&&known.video-sample.system.vram/unit<Math.max(768,known.video*.1));
    if(low&&!guarded){
      guarded=true;label();trim();
      if(opt.boost){
        opt.boost=null;
        message('可用内存或显存紧张，已释放历史缓存，当前投影使用均衡模式');
      }
    }else if(!low&&guarded){
      guarded=false;label();
    }
  }
  function stats(){
    const p=opt?.boost;
    const frameBytes=framesSize(qualityCache);
    const cacheRAM=parked.reduce((sum,item)=>sum+item.ram,0);
    const cacheGPU=parked.reduce((sum,item)=>sum+item.video,0);
    return {mode:mode.value,fast:!!p,guarded,ram:p?.host||0,video:p?.gpu||0,files:parked.length,
      views:qualityCache.length,frameBytes,cacheRAM,cacheGPU,hits,restores};
  }
  function useFrame(entry){
    if(!opt.boost)return;
    hits++;
    const i=qualityCache.indexOf(entry);
    if(i>0){qualityCache.splice(i,1);qualityCache.unshift(entry)}
  }
  function keepFrames(){
    const p=opt.boost;
    if(!p)return false;
    let used=0;
    for(let i=0;i<qualityCache.length;i++){
      const f=qualityCache[i];used+=frameSize(f);
      if(i&&(i>=p.views||used>p.frames*unit)){
        for(const old of qualityCache.splice(i))old.image.close?.();
        break;
      }
    }
    return true;
  }
  function change(){
    if(busy||!opt)return;
    studioPrefs.mode=mode.value;studioPrefs.save();
    const p=plan();
    if(!p)trim();
    else prune(p);
    opt.boost=p;
    clearPreview(true);window.__fyRenderer=window.__fyExport=null;
    refresh();
    message(p?'已启用极速缓存，读取和分块预算在下次打开投影时生效':
      guarded?'可用内存或显存紧张，暂用均衡模式':'已使用均衡模式并清理历史缓存');
  }
  mode.onchange=change;
  document.getElementById('purgeMemory').onclick=()=>{
    if(busy)return;
    trim();meter.updateCache();
    message('已清理历史投影、旧视角及临时渲染缓存');
  };
  return {plan,observe,park,recall,trim,stats,useFrame,keepFrames};
}
function sameGeometry(a,b){
  return a&&b&&['region','cut','entities','displays','displayType','ao','signal'].every(k=>a[k]===b[k])&&
    (a.cut==null||((a.cutAxis||'y')===(b.cutAxis||'y')&&(a.cutMode||'below')===(b.cutMode||'below')));
}
