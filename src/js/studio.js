'use strict';
const $=id=>document.getElementById(id),all=sel=>[...document.querySelectorAll(sel)];
function icon(name){
  const el=document.createElement('i');
  el.dataset.i=name; el.innerHTML=icons[name]||'';el.setAttribute('aria-hidden','true');
  return el;
}
for(const e of all('[data-i]'))e.replaceWith(icon(e.dataset.i));
for(const el of all('button[title]'))if(!el.textContent.trim())el.setAttribute('aria-label',el.title);
const studioPrefs=studioSettings(),memoryManager=makeCacheManager();
const meter=performanceMeter($);
const fmt=v=>v.toLocaleString('en-US');
const defaults=()=>({dual:true,dualWide:false,singleWide:true,yaw:45,pitch:35.26439,zoom:1,pan:[[0,0],[0,0]],pivots:null,keepFit:false,region:-1,cut:null,cutAxis:'y',cutMode:'below',light:1,bg:'#000000',signal:true,entities:true,textDisplays:true,textBackground:true,displays:true,displayType:'',ao:true,info:true,hd:$('hdMode').value,boost:memoryManager.plan()});
const makeMeta=(file,data,demo)=>({title:file.replace(/\.litematic$/i,'')||data.name,author:data.author,serial:demo?'1200':'', game:mcVersions[data.dataVersion]||''});
let lib,source,fileInfo,analysis,scene,opt,outputWidth=4096,busy=true,frame=0,quietTimer,noticeTimer,previewReady=false,lastDrag;
const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
function message(msg,err=false) {
  clearTimeout(noticeTimer);$('toast').classList.toggle('error',err);$('toast').textContent=msg;$('toast').hidden=false;
  noticeTimer=setTimeout(()=>$('toast').hidden=true,err?5500:2700);
}
function lock(label){
  busy=!!label;
  if(busy&&!$('zoomPanel').hidden)zoomMenu(false);
  $('busy').hidden=!busy;$('progress').textContent=label||'';
  for (const id of ['save','copy','open','example'])$(id).disabled=busy;
  document.querySelector('aside').inert=busy;
}
function tab(id){
  for (const btn of all('[data-tab]')) {
    const on=btn.dataset.tab===id;
    btn.classList.toggle('active',on);btn.setAttribute('aria-selected',String(on));$(btn.dataset.tab).hidden=!on;
  }
  if(id==='materials')showMaterials();
}
function selectBtn(el,on){el.classList.toggle('selected',on);el.setAttribute('aria-pressed',String(on))}
function progress(el){
  let pct=clamp((+el.value-Number(el.min))/(+el.max-Number(el.min)||1)*100,0,100);
  el.style.setProperty('--val',pct+'%');
}
function setInputs(){
  if(!opt)return;
  syncCameraUI();
  const wide=usesStage(opt);
  $('stage').classList.toggle('wideFrame',wide);
  if(wide){
    const r=$('stage').getBoundingClientRect();
    if(r.width&&r.height)opt.frameRatio=Math.max(.5,r.width/r.height);
  }
  for(const el of all('[data-frame]'))selectBtn(el,(el.dataset.frame==='wide')===wide);
  for(const el of all('[data-dual]'))selectBtn(el,(el.dataset.dual==='true')===opt.dual);
  for(const el of all('[data-width]'))selectBtn(el,+el.dataset.width===outputWidth);
  $('widthHint').textContent=outputWidth+' px';
  for(const id of ['yaw','pitch','light']){
    const val=id==='light'?Math.round(opt.light*100):id==='pitch'?Math.round(opt.pitch*10)/10:Math.round(opt.yaw);
    $(id).value=val;progress($(id));
    if(document.activeElement!==$(id+'N'))$(id+'N').value=val;
  }
  syncRegionPicker();
  $('displayType').value=opt.displayType;
  $('displayType').disabled=!opt.displays;
  $('textBackground').disabled=opt.textDisplays===false;
  syncSection();



  syncZoom();
  $('info2').checked=opt.info;
  for(const key of ['ao','entities','textDisplays','textBackground','displays','signal','info'])$(key).checked=opt[key];
  let custom=true;
  for(const el of all('[data-bg]')){
    const on=el.dataset.bg===opt.bg;
    selectBtn(el,on);if(on)custom=false;
  }
  $('custom').parentElement.classList.toggle('selected',custom);
  if(custom)$('custom').value=opt.bg;
  $('paper').classList.toggle('checker',opt.bg==='transparent');
  const [w,h]=dimensions(opt,outputWidth);
  $('resolution').textContent=w+' × '+h+' px';
  $('save').title='导出 '+w+' × '+h+' PNG (Ctrl+S)';
}
function setMetaFields(){for(const k of ['title','author','serial','game'])$(k).value=opt[k]}
function fillFileInfo(){
  activeView=0;setPickMode(false);
  $('fileName').textContent=$('fileName').title=fileInfo.name;
  document.title=opt.title+' · 方映';
  resetRegionPicker();
  const stats=$('stats');stats.replaceChildren();
  const lines=[['Box',fmt(source.totalBlocks)+' 方块'],['Scaling',source.size.join(' × ')],['Layers',source.regions.length+' 个区域'],['FileBox',mcVersions[source.dataVersion]?'MC '+mcVersions[source.dataVersion]:'数据版本 '+source.dataVersion]];
  $('textDisplayLine').hidden=!source.textCount;
  $('textBackgroundLine').hidden=!source.textCount;
  $('textDisplayTotal').textContent=source.textCount?fmt(source.textCount):'';
  $('displayLine').hidden=!source.displayCount;
  const selector=$('displayType'),types=analysis.displayMaterials||[];
  $('displayFilter').hidden=types.length<2;
  selector.replaceChildren(new Option('全部展示材质（'+types.length+' 种）',''));
  if(types.length>1){
    const menuItems=document.createDocumentFragment();
    for(const {b,n} of types){
      const item=new Option(lib.labels(b.name)+' · '+fmt(n),b.name);
      item.title=b.name;menuItems.append(item);
    }
    selector.append(menuItems);
  }
  // Generators sometimes write the full region volume into TotalBlocks.
  // Keep the original metadata for posters, and show the decoded non-air
  // count separately so a million displays are never read as a million cubes.
  const counted=source.blocks?.length;
  const different=source.displayCount&&Number.isSafeInteger(counted)&&counted!==source.totalBlocks;
  if(different)lines[0][1]=fmt(counted)+' 普通方块';
  if(source.textCount)lines.splice(1,0,['Boxes',fmt(source.textCount)+' 文字展示']);
  if(source.displayCount)lines.splice(1,0,['Boxes',fmt(source.displayCount)+' 方块展示']);
  for(const [i,text] of lines){
    const el=document.createElement('span');el.append(icon(i),text);stats.append(el);
  }
  const dl=$('details');dl.replaceChildren();
  const facts=[['内部名称',source.name],['创建时间',timeText(source.created)],['修改时间',timeText(source.modified)],['尺寸 X × Y × Z',source.size.join(' × ')],['方块数 / 体积',source.totalBlocks+' / '+source.volume],['子区域',source.regions.length],['实体',source.entityCount??source.entities.length],['Litematic 版本',source.version],['数据版本',source.dataVersion]];
  if(source.textCount)facts.splice(7,0,['其中文字展示实体',fmt(source.textCount)]);
  if(source.displayCount)facts.splice(7,0,['其中方块展示实体',fmt(source.displayCount)]);
  if(different){
    facts[4]=['文件方块数 / 体积',fmt(source.totalBlocks)+' / '+fmt(source.volume)];
    facts.splice(5,0,['实际普通方块',fmt(counted)]);
  }
  if(source.nbtBytes){
    const size=b=>b>=2**30?(b/2**30).toFixed(2)+' GiB':b>=2**20?(b/2**20).toFixed(2)+' MiB':(b/1024).toFixed(1)+' KiB';
    facts.push(['文件大小',size(source.fileBytes)]);
    if(source.gzip)facts.push(['解压后大小',size(source.nbtBytes)]);
  }
  if(source.description)facts.push(['说明',source.description]);
  for(const [label,val] of facts){
    const t=document.createElement('dt'),d=document.createElement('dd');
    t.textContent=label;d.textContent=val;dl.append(t,d);
  }
  setMetaFields();$('search').value='';$('list').replaceChildren();
}
function showSceneInfo(){
  const warnings=[];
  if(scene.missing.length)warnings.push('缺少模型或纹理，已用洋红色替代：'+scene.missing.join('、'));
  if(scene.skipped.length)warnings.push('已略过未支持的实体：'+scene.skipped.join('、'));
  if(scene.simplified?.length)warnings.push(scene.simplified.join('。'));
  $('issues').textContent=warnings.join('。');$('issues').hidden=!warnings.length;
  const ordinary=scene.entities-(scene.textCount||0);
  $('visible').textContent=fmt(scene.count)+' 方块'+(scene.displays?' · '+fmt(scene.displays)+' 方块展示':'')+
    (scene.textCount?' · '+fmt(scene.textCount)+' 文字展示':'')+(ordinary?' · '+fmt(ordinary)+' 普通实体':'');
  $('displayTotal').textContent=source.displayCount?fmt(source.displayCount):'';
  $('notice').hidden=!warnings.length;$('notice').lastElementChild.textContent='部分模型已简化';
  $('empty').hidden=!!scene.faceCount;
  $('visible').title=scene.repeat?'重复层加速 · '+fmt(scene.tileCount)+' 个连续区段 · '+fmt(scene.repeat)+' 层，按像素计算漏斗等方块模型的可见表面。':scene.large?'分块渲染 · '+fmt(scene.tileCount)+' 个可见分块 · '+fmt(scene.faceCount)+' 个面。旋转时简化显示，停下后自动恢复高清。导出使用完整模型。':'';
  $('save').disabled=$('copy').disabled=busy||!scene.faceCount;
}
let fullScene=null,pendingLayer=false,layerTimer=0,updatingTiles=false;
function tileProgress(p){
  $('progress').textContent=typeof p==='string'?p:'正在计算分块可见面　'+p+'%';
}
function localLarge(data,settings){
  const local=makeColumnScene(lib,data,settings)||makeGridScene(lib,data,settings)||makeLargeScene(lib,data,settings,tileProgress);
  return {...local.proxy,local};
}
async function rebuildLarge(proposed){
  if(sameGeometry(proposed,scene.settings)){
    opt=proposed;showSceneInfo();refresh();return;
  }
  clearPreview();window.__fyStable=false;updatingTiles=true;
  lock('正在更新显示范围…');
  try{
    const result=scene.local?localLarge(source,proposed):
      (await outputQueue.command({action:'rebuild',opts:proposed},tileProgress)).proxy;
    result.settings=snapshot(proposed);
    fullScene=scene=result;opt=proposed;
  }catch(e){
    for(const k of ['cut','cutAxis','cutMode','pan','zoom','pivots'])opt[k]=scene.settings[k];
    message(e.message,true);
  }finally{updatingTiles=false;lock('');showSceneInfo();refresh()}
}
function updateScene(patch){
  if(!source||busy)return;
  const proposed={...opt,...patch};
  if('cut' in patch&&!('region' in patch)&&(pendingLayer||patch.cut!==opt.cut||opt.cut!=null&&(patch.cutAxis&&patch.cutAxis!==opt.cutAxis||patch.cutMode&&patch.cutMode!==opt.cutMode))){
    frameSection(proposed);
  }
  if('region' in patch&&proposed.region!==opt.region)clearOrbit(proposed);
  clearTimeout(layerTimer);
  pendingLayer=false;
  if(scene.large)return rebuildLarge(proposed);
  try{
    const rebuild=!fullScene||['region','entities','textDisplays','textBackground','displays','displayType','ao','signal'].some(k=>proposed[k]!==opt[k]);
    const full=rebuild?makeScene(lib,source,{...proposed,cut:null}):fullScene;
    const result=proposed.cut==null||topSection(proposed)?sliceScene(full,proposed.cut):makeScene(lib,source,proposed);
    if(scene!==result)clearPreview();
    fullScene=full;opt=proposed;scene=result;showSceneInfo();
  }catch(e){message(e.message,true)}
  refresh();
}
function commitLayer(){
  if(!pendingLayer||busy)return;
  return updateScene({cut:opt.cut});
}
function motionInputs(){
  syncCameraUI();
  if(pendingLayer){
    syncSection();
    return;
  }
  for(const id of ['yaw','pitch','light']){
    const value=id==='light'?Math.round(opt.light*100):id==='pitch'?Math.round(opt.pitch*10)/10:Math.round(opt.yaw);
    if(+$(id).value!==value)$(id).value=value;
    progress($(id));
    if(document.activeElement!==$(id+'N')&&+$(id+'N').value!==value)$(id+'N').value=value;
  }
  syncZoom();
}
// Keep a pending settle separate from the next display frame. Pointer-up
// can promote the final drag frame immediately, even between two RAF ticks.
let settleMotion=null,measuredStage=null;
function refresh(fast=false,gesture=false){
  if(!opt||!previewReady||updatingTiles)return;
  const id=++previewID,drag=lastDrag;
  settleMotion=null;
  meter.invalidate();window.__fyStable=false;
  outputQueue.invalidate();clearTimeout(quietTimer);
  cancelAnimationFrame(frame);
  if(!gesture)setInputs();
  frame=requestAnimationFrame(()=>{
    if(id!==previewID)return;
    if(gesture)motionInputs();
    const reuse=gesture&&viewLayout&&!restoringView;
    if(!reuse)measuredStage=$('stage').getBoundingClientRect();
    const layout=reuse?viewLayout:sizePreview(measuredStage);
    if(!layout)return;
    const draft=()=>{const t=performance.now();movingFrame(layout,drag);meter.frame(t)};
    if(fast){
      draft();
      if(pendingLayer)return;
      const settle=()=>{
        if(id!==previewID||settleMotion!==settle)return;
        settleMotion=null;clearTimeout(quietTimer);
        requestDetail(id,layout);
      };
      settleMotion=settle;
      if(drag&&drag!==lastDrag)settle();
      else quietTimer=setTimeout(settle,drag?(scene.large?105:80):scene.large?160:105);
    }else{
      const cached=detailCache(layout);
      if(cached){memoryManager.useFrame(cached);window.__fyRenderer=cached.renderer;meter.begin();showCached(cached,layout);markStable(true);return}
      // Start the isolated renderer before drawing the local draft.
      // Both can work at once. A synchronous CPU fallback must still
      // be painted last so the draft never overwrites a finished image.
      const early=scene.large&&!scene.local&&outputQueue.active;
      if(early)requestDetail(id,layout);
      if(!window.__fyStable&&(meter.needsFrame||!scene.faceCount||(!lastDrag&&(!qualityCache.length||readyMesh===scene))))draft();
      if(!early)requestDetail(id,layout);
      else if(!window.__fyStable&&(scene.draft?.overview||scene.draft?.column)&&!qualityCache.length)queueHardware(scene,350);
    }
  });
}
// A mode switch may change stage margins before the first frame. The
// observer reports that same layout *after* requestAnimationFrame, when
// cancelling the current job would throw away the first HD render.
new ResizeObserver(([entry])=>{
  if(!opt)return;
  const {width,height}=entry.contentRect;
  if(measuredStage&&Math.abs(width-measuredStage.width)<.01&&Math.abs(height-measuredStage.height)<.01)return;
  refresh();
}).observe($('stage'));
function initialView(model){
  return model?.picture?{dual:false,singleWide:true,yaw:180,pitch:0}:{};
}
async function reopenCurrent(file){
  if(!file||!source?.signatures||fileInfo?.name!==file.name||file.size!==source.fileBytes||
     !scene||!window.__fyStable||pendingLayer||lastDrag||!outputQueue.active)return false;
  const settings={...defaults(),...initialView(scene),...makeMeta(file.name,source,false)};
  const built=scene.large?scene.settings:opt;
  if(!sameGeometry(settings,built))return false;
  let cancelled=false;
  const start=performance.now();
  $('cancelOpen').hidden=false;
  $('cancelOpen').onclick=()=>{cancelled=true};
  const same=await sameLitematic(file,source.signatures,()=>cancelled,tileProgress);
  if(cancelled)throw Error('已取消打开投影。');
  if(!same)return false;
  clearCameraTrail();hideNavigator();opt=settings;fileInfo.verified=performance.now()-start;
  window.__fyExport=null;
  fillFileInfo();tab('render');$('render').scrollTop=0;
  meter.loaded();refresh();
  message('已核对文件内容，复用当前投影模型');
  return true;
}
async function acceptFile(file){
  if(busy||!lib)return;
  const demo=!file,name=demo?example[0]:file.name;
  if(!/\.litematic$/i.test(name)){message('请选择 .litematic 投影文件。',true);return}
  if(file?.size>fyReadLimits.file){message('文件超过 '+(fyReadLimits.file/2**30)+' GiB 读取上限。',true);return}
  let trial=null;
  clearTimeout(noticeTimer);$('toast').hidden=true;
  meter.startLoad();lock('正在读取投影…');
  try{
    if(demo&&defaults().hd!=='cpu')outputQueue.warm();
    // File reads and a dedicated renderer already yield to the UI. Only
    // the in-page fallback needs to wait for the loading sheet to paint.
    if(await reopenCurrent(file)||await memoryManager.recall(file))return;
    let nextSource,nextScene;
    if(!demo&&typeof Worker==='function'&&typeof OffscreenCanvas==='function'){
      // Reuse the empty startup worker. Never replace a real file's live
      // renderer until the replacement file has loaded successfully.
      trial=(!scene||fileInfo?.demo&&!scene.large)&&outputQueue.idle?outputQueue:renderQueue();
      // While borrowing the demo worker a resize must not enqueue the old
      // demo mesh behind the incoming file and replace its packed model.
      if(trial===outputQueue)previewReady=false;
      if(trial.active){
        $('cancelOpen').hidden=false;
        $('cancelOpen').onclick=()=>trial?.close();
        const result=await trial.command({action:'load',file,opts:defaults(),library},tileProgress);
        $('cancelOpen').hidden=true;
        nextSource=restoreSmallBlocks(result.source);nextScene=result.proxy;
      }
    }
    if(!nextSource){
      if(!demo)await nextFrame();
      nextSource=await readLitematic(demo?from64(example[1]):file,name,{progress:tileProgress,trackFile:!demo});
    }
    const nextAnalysis=analyzeFile(nextSource);
    const settings={...defaults(),...makeMeta(name,nextSource,demo)};
    if(!nextScene){
      if(!demo&&settings.hd!=='cpu')outputQueue.warm();
      lock('正在构建 '+fmt(nextSource.blocks.length)+' 个方块…');
      if(nextSource.blocks.length>3000)await nextFrame();
      nextScene=nextSource.packed?localLarge(nextSource,settings):makeScene(lib,nextSource,settings);
    }
    if(!nextScene.faceCount)throw Error('文件内没有可绘制的方块或受支持的实体。');
    Object.assign(settings,initialView(nextScene));
    nextSource.picture=!!nextScene.picture;
    if(nextScene.large)nextScene.settings=snapshot(settings);
    const kept=memoryManager.park();
    clearPreview();clearTimeout(layerTimer);pendingLayer=false;lastDrag=null;
    if(trial===outputQueue)trial=null;
    else if(kept||nextScene.large||scene?.large||!outputQueue.active){
      if(!kept)outputQueue.close();
      outputQueue=nextScene.large&&!nextScene.local?trial:renderQueue();
      if(outputQueue===trial)trial=null;
    }
    fullScene=nextScene;source=nextSource;analysis=nextAnalysis;scene=nextScene;opt=settings;fileInfo={name,demo};
    window.__fyRenderer=window.__fyExport=null;
    fillFileInfo();tab('render');$('render').scrollTop=0;previewReady=true;meter.loaded();
    refresh();if(!demo)message((scene.repeat?'已启用重复层加速，':scene.gridCount?'已启用体素追踪，':scene.large?'已启用分块渲染，':'已打开投影，')+'共 '+fmt(source.blocks.length)+' 个非空气方块'+(source.displayCount?'、'+fmt(source.displayCount)+' 个方块展示实体':'')+(source.textCount?'、'+fmt(source.textCount)+' 个文字展示实体':''));
  }catch(e){
    meter.abortLoad();message(e.message||'读取投影失败，请确认文件是否完整。',e.message!=='已取消打开投影。');
    if(!source)$('fileName').textContent='请选择 .litematic 文件';
  }finally{
    if(trial===outputQueue){
      trial.close();outputQueue=renderQueue();
      if(scene){previewReady=true;refresh()}
    }else trial?.close();
    $('cancelOpen').hidden=true;$('cancelOpen').onclick=null;
    lock('');if(scene)showSceneInfo();if(pendingLayer)commitLayer();
  }
}
// A failed native launch must leave a usable editor and the original
// error message, just as a failed import from an already open page does.
async function recoverLaunch(){
  if(scene||busy)return;
  const notice=$('toast').textContent;
  await acceptFile();
  if(notice)message(notice,true);
}
function filename(){
  const s=(opt.title.trim()||source.name||'投影').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,124).replace(/[. ]+$/,'');
  return s||'投影';
}
function download(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function exportImage(copy=false){
  if(pendingLayer)await commitLayer();
  if(!scene||busy||!scene.faceCount)return;
  const request=snapshot(opt);
  request.previewAspect=viewLayout?.aspect;
  const [w,h]=dimensions(request,outputWidth);
  lock('正在渲染 '+w+' × '+h+'…');
  try{
    await nextFrame();
    const t=performance.now();
    const blob=await renderExport(scene,request,source,w);
    meter.exported(t);
    if(copy){
      try{await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);message('已复制 PNG 图片')}
      catch{message('无法写入剪贴板，可使用“导出 PNG”。',true)}
    }else{
      download(blob,filename()+(opt.dual?'_双视图':'_单视图')+'.png');
      message('已生成 '+w+' × '+h+' PNG');
    }
  }catch(e){message(e.message||'图片生成失败，请尝试降低分辨率。',true)}
  finally{lock('');showSceneInfo();queueHardware(scene)}
}
function showMaterials(){
  if(!analysis)return;
  const query=$('search').value.trim().toLowerCase();
  const combined=analysis.materials.concat(analysis.displayMaterials||[]);
  const results=combined.filter(({b,display})=>(lib.labels(b.name)+' '+b.name+(display?' 方块展示实体 block_display':'')).toLowerCase().includes(query));
  $('total').textContent=query?'匹配 '+results.length+' 项':source.displayCount?
    '原始投影 · '+fmt(source.blocks.length)+' 方块 · '+fmt(source.displayCount)+' 展示实体':
    '原始投影 · '+results.length+' 种 · '+fmt(source.blocks.length)+' 个非空气方块';
  const el=$('list');el.replaceChildren();el.scrollTop=0;
  if(!results.length){
    const t=document.createElement('div');t.className='nomatch';t.textContent='未找到匹配的方块';el.append(t);return;
  }
  const io=new IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting)continue;
      const cv=entry.target,b=results[+cv.dataset.index].b;
      io.unobserve(cv);
      const o={...defaults(),signal:false};
      try{
        const m=makeScene(lib,{blocks:[b],entities:[]},o);
        if(m.faceCount)paintView(cv.getContext('2d'),m,o,38,0,72,72,2,0);
      }catch{}
    }
  },{root:el,rootMargin:'100px'});
  if(el.io)el.io.disconnect();el.io=io;
  let lastGroup;
  results.forEach(({b,n,display},index)=>{
    const group=display?'方块展示实体':'普通方块';
    if(source.displayCount&&lastGroup!==group){
      const title=document.createElement('div');title.className='matGroup';
      title.textContent=display?'方块展示实体 · 单独统计':group;
      el.append(title);lastGroup=group;
    }
    const div=document.createElement('div'),label=document.createElement('span'),id=document.createElement('small'),num=document.createElement('b'),cv=newCanvas(72,72);
    div.className='mat';id.textContent=shortId(b.name);div.title=b.name;
    label.append(lib.labels(b.name),id);num.textContent=fmt(n);cv.dataset.index=index;
    div.append(cv,label,num);el.append(div);io.observe(cv);
  });
}
$('search').oninput=showMaterials;
$('csv').onclick=()=>{
  if(!analysis)return;
  const escape=s=>'"'+String(s).replace(/^[\s]*[=+\-@]/,m=>"'"+m).replaceAll('"','""')+'"';
  const allItems=analysis.materials.concat(analysis.displayMaterials||[]);
  const rows=['方块名称,方块 ID,数量'+(source.displayCount?',类别':''),
    ...allItems.map(({b,n,display})=>[escape(lib.labels(b.name)),escape(b.name),n].join(',')+
      (source.displayCount?display?',方块展示实体':',普通方块':''))];
  download(new Blob(['\ufeff'+rows.join('\r\n')],{type:'text/csv;charset=utf-8'}),filename()+'_方块统计.csv');
  message('已导出全部 '+allItems.length+' 项统计');
};
$('open').onclick=()=>$('picker').click();
$('picker').onchange=e=>{const f=e.target.files[0];if(f)acceptFile(f);e.target.value=''};
$('save').onclick=()=>exportImage();$('copy').onclick=()=>exportImage(true);
$('help').onclick=$('notice').onclick=()=>$('guide').showModal();
document.querySelector('#guide .close').onclick=()=>$('guide').close();
$('guide').addEventListener('click',e=>{if(e.target===$('guide')){
 const {left,right,top,bottom}=$('guide').getBoundingClientRect();
 if(e.clientX<left||e.clientX>right||e.clientY<top||e.clientY>bottom)$('guide').close();
}});
$('example').onclick=()=>{$('guide').close();acceptFile()};
for(const btn of all('[data-tab]'))btn.onclick=()=>tab(btn.dataset.tab);
$('goMeta').onclick=()=>tab('meta');
$('hdMode').onchange=()=>{
  if(!opt||busy)return;
  opt.hd=$('hdMode').value;$('hdMode').blur();
  clearPreview(true);refresh();
};
for(const el of all('[data-dual]'))el.onclick=()=>{
  if(!opt||busy)return;
  const dual=el.dataset.dual==='true';
  if(dual===opt.dual)return;
  if(!dual&&activeView===1){
    opt.yaw=(opt.yaw+180)%360;
    opt.pan=opt.pan.slice().reverse();
    if(opt.pivots)opt.pivots=opt.pivots.slice().reverse();
  }
  activeView=0;opt.dual=dual;refresh();
};
for(const el of all('[data-frame]'))el.onclick=()=>{
  if(!opt||busy)return;
  opt[opt.dual?'dualWide':'singleWide']=el.dataset.frame==='wide';
  refresh();
};
for(const el of all('[data-bg]'))el.onclick=()=>{opt.bg=el.dataset.bg;refresh()};
$('custom').oninput=e=>{opt.bg=e.target.value;refresh(true)};
for(const el of all('[data-width]'))el.onclick=()=>{outputWidth=+el.dataset.width;refresh()};
for(const id of ['info','info2'])$(id).onchange=()=>{opt.info=$(id).checked;refresh()};
for(const id of ['signal','entities','textDisplays','textBackground','displays','ao'])$(id).onchange=()=>updateScene({[id]:$(id).checked});
for(const id of ['title','author','serial','game'])$(id).oninput=()=>{
  opt[id]=$(id).value.replace(/\r?\n/g,' ');refresh(true);
};
$('resetMeta').onclick=()=>{
  Object.assign(opt,makeMeta(fileInfo.name,source,fileInfo.demo));setMetaFields();refresh();
};
$('reset').onclick=()=>updateScene({...defaults(),...initialView(source)});
$('region').onchange=()=>selectRegion(+$('region').value);
$('displayType').onchange=()=>updateScene({displayType:$('displayType').value});

for (const id of ['yaw','pitch','light']){
  const range=$(id),num=$(id+'N');
  const read=v=>{if(id!=='light')prepareOrbit();meter.action(id==='light'?'亮度':'旋转');let n=clamp(+v,+range.min,+range.max);opt[id]=id==='light'?n/100:n};
  range.oninput=()=>{read(range.value);refresh(true,true)};
  range.onchange=()=>meter.endAction();
  num.onchange=()=>{if(num.value!=='')read(num.value);num.blur();refresh()};
  num.onblur=()=>requestAnimationFrame(setInputs);
  num.onkeydown=e=>{if(e.key==='Enter')num.blur()};
}
function fit(){if(opt&&!busy){meter.action('重置',true);setPickMode(false);clearOrbit();Object.assign(opt,{yaw:source?.picture?180:45,pitch:source?.picture?0:35.26439,zoom:1});refresh()}}
function turn(n){rotateBy(n,0)}
const minZoom=Number($('zoomInput').min),maxZoom=Number($('zoomInput').max);
const zoomSteps=all('[data-zoom]');
function syncZoom(){
  const text=Math.round(opt.zoom*100)+'%';
  if($('zoom').textContent!==text)$('zoom').textContent=text;
  $('less').disabled=opt.zoom<=minZoom;
  $('more').disabled=opt.zoom>=maxZoom;
  if(!$('zoomPanel').hidden){
    for(const b of zoomSteps)selectBtn(b,Math.abs(opt.zoom-Number(b.dataset.zoom))<1e-7);
  }
}
function zoomMenu(open,restore=false){
  if(open&&(!opt||busy))return;
  $('zoomPanel').hidden=!open;
  $('zoomPick').setAttribute('aria-expanded',String(open));
  if(open){
    $('zoomInput').value=String(+opt.zoom.toFixed(4));
    syncZoom();
  }else if(restore)$('zoomPick').focus({preventScroll:true});
}
function modelExtent(view){
  const r=currentRatios()?.[view];
  if(!r||!viewLayout)return [1,1];
  const {aspect,fit}=viewLayout;
  return [fit*Math.min(1,aspect/r),fit*Math.min(1,r/aspect)];
}
function panLimit(zoom,extent){
  // Below 100% the cursor can move the model across the empty margins.
  // Leave a visible portion at the edge and keep the high-zoom guard.
  return Math.min(.5*Math.max(1,zoom),.5*zoom*extent+.35);
}
function zoomTo(n,anchor=null){
  if(!opt||busy||!Number.isFinite(n))return;
  const z=n>=maxZoom-1e-9?maxZoom:n<=minZoom+1e-9?minZoom:n;
  if(z===opt.zoom)return;
  meter.action('缩放');
  // Screen coordinates relative to the centre of each model viewport.
  // Keep the indicated point fixed. In a dual view, the other camera
  // keeps its own centre and magnifies by the same factor.
  const ratio=z/opt.zoom;
  if(anchor)activeView=anchor.view;
  opt.pan=opt.pan.map((p,i)=>{
    const extent=modelExtent(i),bounds=viewGuide(i)?.box;
    return p.map((v,j)=>{
      // If the pointer falls in a letterbox margin, keep the nearest
      // model edge in view instead of zooming into empty space.
      const half=extent[j]*opt.zoom*.5;
      const [lo,hi]=bounds?.[j]||[v-half,v+half];
      const aim=anchor?.view===i?clamp(anchor.point[j],lo,hi):0;
      const limit=opt.pivots?.[i]?Infinity:panLimit(z,extent[j]);
      return clamp(v*ratio+aim*(1-ratio),-limit,limit);
    });
  });
  if(z<=1&&opt.pivots?.some(Boolean))clearOrbit();
  opt.zoom=z;
  if(lastDrag?.pan){
    lastDrag.offset=opt.pan[lastDrag.view].slice();
    lastDrag.x=lastDrag.currentX;lastDrag.y=lastDrag.currentY;
  }
  refresh(true,true);
}
function chooseZoom(n){
  zoomMenu(false,true);
  if(n===1)$('frameFit').click();
  else zoomTo(n);
}
$('zoomPick').onclick=()=>zoomMenu($('zoomPanel').hidden);
for(const b of zoomSteps)b.onclick=()=>chooseZoom(Number(b.dataset.zoom));
$('zoomForm').onsubmit=e=>{e.preventDefault();chooseZoom($('zoomInput').valueAsNumber)};
$('zoomInput').onfocus=e=>e.target.select();
document.addEventListener('pointerdown',e=>{
  if(!$('zoomPanel').hidden&&!$('zoomControl').contains(e.target))zoomMenu(false);
},true);
$('zoomControl').addEventListener('focusout',e=>{
  if(!$('zoomPanel').hidden&&e.relatedTarget&&!$('zoomControl').contains(e.relatedTarget))zoomMenu(false);
});
document.addEventListener('keydown',e=>{
  if($('zoomPanel').hidden)return;
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();zoomMenu(false,true)}
  else if(e.target!==$('zoomInput')&&['0','-','+','=','ArrowLeft','ArrowRight','r','R','f','F','p','P','?'].includes(e.key))zoomMenu(false);
},true);
$('fit').onclick=fit;
$('frameFit').onclick=$('zoom').onclick=()=>{
  if(opt&&!busy){zoomMenu(false);meter.action('居中');setPickMode(false);clearOrbit();opt.zoom=1;refresh()}
};
$('less').onclick=()=>opt&&zoomTo(opt.zoom/1.2);$('more').onclick=()=>opt&&zoomTo(opt.zoom*1.2);
$('ccw').onclick=()=>turn(-90);$('cw').onclick=()=>turn(90);
$('focus').onclick=()=>{
  const focus=document.body.classList.toggle('focus');
  $('focus').replaceChildren(icon(focus?'Shrink':'Expand'));
  $('focus').title=focus?'退出专注预览 (Esc)':'专注预览 (F)';
  $('focus').setAttribute('aria-label',$('focus').title);
};
const cv=$('poster');
bindCameraControls();bindNavigator();bindSections();
$('stage').oncontextmenu=e=>e.preventDefault();
cv.ondblclick=fit;
function pointerView(e){
  const bounds=cv.getBoundingClientRect(),viewWidth=bounds.width/(opt.dual?2:1);
  const [,full,top]=dimensions(opt,outputWidth),viewHeight=bounds.height*top/full;
  const x=e.clientX-bounds.left,y=e.clientY-bounds.top;
  if(y<0||y>=viewHeight||x<0||x>=bounds.width)return null;
  const view=opt.dual&&x>=viewWidth?1:0;
  return {viewWidth,viewHeight,view,point:[x/viewWidth-view-.5,y/viewHeight-.5]};
}
$('stage').onpointerdown=e=>{
  if(e.target!==cv&&e.target!==$('stage')&&e.target!==$('paper'))return;
  if(!scene||busy||!e.isPrimary)return;
  let hit=pointerView(e);
  if(!hit&&e.target!==cv){
    const r=cv.getBoundingClientRect(),view=opt.dual&&e.clientX>r.left+r.width*.5?1:0;
    hit={viewWidth:r.width/(opt.dual?2:1),viewHeight:r.height*viewLayout.top/viewLayout.height,view};
  }
  if(!hit)return;
  const {viewWidth,viewHeight,view}=hit;
  if(activeView!==view){
    activeView=view;syncCameraUI();scheduleNavigator();
  }
  if(document.activeElement?.matches('input[type="range"],select'))document.activeElement.blur();
  if(pickingFocus||e.altKey&&e.button===0){
    setPickMode(false);
    if(e.button===0&&hit.point)focusAt(hit);
    return;
  }
  e.preventDefault();cv.setPointerCapture(e.pointerId);
  lastDrag={id:e.pointerId,x:e.clientX,y:e.clientY,currentX:e.clientX,currentY:e.clientY,viewWidth,viewHeight,pan:e.button!==0||e.shiftKey,yaw:opt.yaw,pitch:opt.pitch,view,offset:opt.pan[view].slice()};
};
cv.onpointermove=e=>{
  const p=lastDrag;
  if(!p||p.id!==e.pointerId||busy)return;
  if(p.currentX===e.clientX&&p.currentY===e.clientY)return;
  p.currentX=e.clientX;p.currentY=e.clientY;
  const dx=e.clientX-p.x,dy=e.clientY-p.y;
  if(p.pan){

    const x=p.offset[0]+dx/p.viewWidth;
    const y=p.offset[1]+dy/p.viewHeight;
    if(opt.pan[p.view][0]===x&&opt.pan[p.view][1]===y)return;
    opt.pan[p.view]=[x,y];
  }else{
    const yaw=((p.yaw-dx*.44)%360+360)%360,pitch=wrapPitch(p.pitch+dy*.35);
    if(yaw===opt.yaw&&pitch===opt.pitch)return;
    if(!p.prepared){prepareOrbit();p.prepared=true}
    opt.yaw=yaw;opt.pitch=pitch;
  }
  meter.action(p.pan?'平移':'旋转');
  refresh(true,true);
};
cv.onpointerup=cv.onpointercancel=cv.onlostpointercapture=e=>{
  if(lastDrag&&lastDrag.id===e.pointerId){
    lastDrag=null;meter.endAction();
    if(window.__fyStable)recordCamera();
    // If the camera stopped earlier, keep its in-flight (or already
    // displayed) detail frame. Never flash a second draft on release.
    settleMotion?.();
  }
};
cv.addEventListener('wheel',e=>{
  if(!opt||busy||e.ctrlKey)return;
  const anchor=pointerView(e);
  if(!anchor)return;
  e.preventDefault();
  if(!$('zoomPanel').hidden)zoomMenu(false,true);
  const units=e.deltaMode===1?32:e.deltaMode===2?160:1;
  zoomTo(opt.zoom*Math.exp(-clamp(e.deltaY*units,-160,160)*.0012),anchor);
},{passive:false});
window.addEventListener('keydown',e=>{
  if($('guide').open||$('regionPicker').open||busy)return;
  const k=e.key.toLowerCase();
  if(e.ctrlKey||e.metaKey){
    if(k==='o'||k==='s'){e.preventDefault();if(k==='o')$('picker').click();else exportImage()}
    return;
  }
  if(k==='escape'&&pickingFocus){setPickMode(false);return}
  if(k==='escape'&&document.body.classList.contains('focus')){$('focus').click();return}
  const focused=document.activeElement;
  if(focused?.matches('input:not([type="range"]):not([type="checkbox"]),textarea,[contenteditable="true"]'))return;
  if(e.altKey&&(k==='arrowleft'||k==='arrowright')){
    e.preventDefault();stepCamera(k==='arrowleft'?-1:1);return;
  }
  if(k.startsWith('arrow')&&focused?.matches('input[type="range"],select'))return;
  if(k==='0'){e.preventDefault();$('frameFit').click();return}
  if(k==='m'){$('mapToggle').click();e.preventDefault();return}
  const amount=e.shiftKey?.24:.085;
  const actions={'w':()=>panArrow(0,amount),'s':()=>panArrow(0,-amount),'a':()=>panArrow(amount,0),'d':()=>panArrow(-amount,0),
    'arrowup':()=>rotateBy(0,15),'arrowdown':()=>rotateBy(0,-15),'arrowleft':()=>turn(-90),'arrowright':()=>turn(90),'r':fit,'f':()=>$('focus').click(),'?':()=>$('help').click(),'+':()=>$('more').click(),'=':()=>$('more').click(),'-':()=>$('less').click(),'escape':()=>{if(document.body.classList.contains('focus'))$('focus').click()}};
  if(Object.hasOwn(actions,k)){e.preventDefault();actions[k]()}
});
let dragLevel=0;
window.addEventListener('dragenter',e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();dragLevel++;$('drop').hidden=false}});
window.addEventListener('dragleave',()=>{dragLevel=Math.max(0,dragLevel-1);if(!dragLevel)$('drop').hidden=true});
window.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy'});
window.addEventListener('drop',e=>{
  e.preventDefault();dragLevel=0;$('drop').hidden=true;
  const f=e.dataTransfer.files[0];if(f)acceptFile(f);
});
(async function start(){
  lock('正在读取本地模型…');
  try{
    if(typeof DecompressionStream==='undefined')throw Error('请更新 Microsoft Edge WebView2 运行时。');
    if(!window.__fyLaunchPending&&defaults().hd!=='cpu')outputQueue.warm();
    lib=await openLibrary(library);
    lock('');
    if(window.__fyLaunchPending)window.__fyCanOpen=true;
    else await acceptFile();
  }catch(e){$('progress').textContent=e.message;$('busy').querySelector('i').hidden=true}
})();
