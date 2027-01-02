'use strict';
function performanceMeter($){
  const clock=()=>performance.now(),panel=$('performancePanel'),bridge=window.chrome?.webview;
  const put=(id,value)=>{const el=$(id);if(el.textContent!==value)el.textContent=value};
  const duration=ms=>ms==null?'—':ms>=1000?(ms/1000).toFixed(ms>=100000?1:2)+' s':
      (ms<.1?'<0.1':ms.toFixed(ms>=100?0:1))+' ms';
  const memory=n=>n==null?'—':n>=2**30?(n/2**30).toFixed(2)+' GiB':n>0&&n<104858?'<0.1 MiB':
    (n/2**20).toFixed(n<10*2**20?1:0)+' MiB';
  const percent=n=>n==null?'—':n>0&&n<.05?'<0.1%':n.toFixed(1)+'%';
  const log=[],metrics=[
    ['cpu','CPU','#82e7bc',percent],['gpu','GPU','#82bafd',percent],
    ['ram','内存','#f8cf83',memory],['vram','专用显存','#bcabfa',memory],['shared','共享显存','#9ed5e1',memory]
  ];
  let load=null,move=null,lastFrame=null,detail=null,opening=null,current=null,lastSample=null,nativeAt=null;
  let lastMove=null,sequence=0,vramPeak=null;
  function resetPeak(){
    vramPeak=null;
    put('vramPeak','—');
  }
  $('resetVramPeak').onclick=resetPeak;
  const rows=[];
  for(const [key,name,color,format] of metrics){
    const row=document.createElement('div');row.className='meterRow';row.id='resource-'+key;
    row.innerHTML='<span></span><svg aria-hidden="true" viewBox="0 0 72 22" preserveAspectRatio="none"><path fill="none" stroke="#384047" d="M0 20.5H72"/><path class="spark" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><b>—</b><b>—</b>';
    row.firstChild.textContent=name;
    const graph=row.querySelector('.spark');graph.setAttribute('stroke',color);
    $('usageRows').append(row);
    rows.push({key,name,format,graph,el:row,history:[]});
  }
  function updateUsage(data,record){
    const vram=data.app.vram;
    if(record&&Number.isFinite(vram)&&vram>=0&&(vramPeak==null||vram>vramPeak)){
      vramPeak=vram;
      put('vramPeak',memory(vramPeak));
    }
    for(const {key,format,el,history,graph} of rows){
      const a=data.app[key],b=data.system[key];
      if(record){history.push(a);if(history.length>30)history.shift()}
      if(key!=='shared')put(key+'Use',format(a));
      if(panel.hidden)continue;
      el.children[2].textContent=format(a);el.children[3].textContent=format(b);
      if(key==='ram'&&data.capacity){
        const share=v=>v==null?'—':percent(v*100/data.capacity);
        el.title='方映 '+share(a)+' · 全机 '+share(b)+' · 物理内存 '+memory(data.capacity);
        el.children[3].textContent=share(b);
      }
      const max=key==='cpu'||key==='gpu'?100:Math.max(1,...history)*1.1;
      let d='',on=false;
      history.forEach((v,i)=>{
        if(v==null){on=false;return}
        const x=(30-history.length+i)*72/29, y=20-v/max*18;
        d+=(on?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);on=true;
      });
      graph.setAttribute('d',d);
    }
    if(!panel.hidden){
      put('usageNote','含 WebView2 进程。内存按'+(data.privateSet?'专用工作集':'工作集')+'统计，GPU 取最忙引擎。曲线显示方映近 30 次采样。');
    }
  }
  function showNative(){
    document.body.classList.add('hasMetrics');
    $('usageStrip').hidden=$('hardware').hidden=false;
    $('webNote').hidden=true;
    put('meterSignal','采样中');
    nativeAt=clock();
  }
  if(bridge){
    showNative();
    bridge.addEventListener('message',e=>{
      const data=e.data;
      if(data?.type!=='fy-perf'||!data.app||!data.system)return;
      nativeAt=clock();lastSample=data;
      memoryManager.observe(data);
      put('meterSignal','每秒更新');
      updateUsage(data,true);
    });
  }
  function updateCache(){
    const s=memoryManager.stats(),detail=scene?.draft?.overview;
    const level=opt?.boost&&detail?.near&&opt.zoom>=2?detail.near:detail?.high;
    const note=scene?.repeat?'重复层加速 · '+fmt(scene.repeat)+' 层 · '+fmt(scene.tileCount)+' 个区段':
      scene?.gridCount?'体素追踪 · '+fmt(scene.tileCount)+' 个分块，去重后 '+fmt(scene.gridCount)+' 个':
      scene?.displayMode==='facing'?'展示实体遮挡计算':scene?.displayMode==='sheet'?'展示实体分层渲染':scene?.displayMode==='overlap'?'重叠玻璃分层合成':
      level?'移动 LOD · '+level.step+' 格 / 体素'+(detail.near?' · 近景 '+detail.near.step+' 格':''):'';
    $('motionLevel').hidden=!note;put('motionLevel',note);
    $('purgeMemory').disabled=busy;
    put('cacheTitle',(s.fast?'极速':'均衡')+' · '+s.files+' 个历史投影 · '+s.views+' 个视角');
    put('cacheUse','预览缓存 '+memory(s.frameBytes)+' · 回看 '+s.hits+' 次 · 恢复投影 '+s.restores+' 次');
    put('cacheBudget',s.guarded?'可用资源紧张，已释放历史缓存':s.fast?
      '内存预算 '+memory(s.ram*1048576)+' · 分块预算 '+s.targets+' MiB':'按需分块，空闲时回收渲染缓冲');
    $('cacheBudget').title='分块预算仅用于高清颜色、深度、透明层和读回等临时缓冲。模型、驱动和窗口另计，实际用量见下方资源占用。';
  }
  function renderingDetails(){
    updateCache();
    const hd=window.__fyRenderer,exp=window.__fyExport,p=source?.profile||scene?.profile;
    const webgpu=hd?.backend==='webgpu';
    put('hdName',!hd?'高清渲染':webgpu?'WebGPU 高清 · '+hd.ss**2+'× 采样':hd.cpuWorkers?'CPU 高清 · '+hd.cpuWorkers+' 线程':'CPU 高清');
    put('hdTime',!hd?'等待渲染':webgpu&&hd.gpuMs!=null?'高清 GPU '+duration(hd.gpuMs):
      hd.elapsed!=null?'绘制 '+duration(hd.elapsed):'本地渲染');
    const desc=webgpu?[hd.adapter,(hd.paged?'模型驻留 ':'模型 ')+memory(hd.bytes),
      hd.viewPeakBytes&&['overlap','facing'].includes(hd.displayMode)?'单视角数据 '+memory(hd.viewPeakBytes):'',
      hd.targetPeakBytes?'分块峰值 '+memory(hd.targetPeakBytes):'',
      hd.reduced?'显存紧张，已缩小渲染分块':''].filter(Boolean).join(' · '):
      hd?.reason==='手动选择'?'已选择 CPU 兼容模式':hd?.reason?'已切换到 CPU · '+hd.reason:'';
    $('hdNote').hidden=!desc;
    put('hdNote',desc.length>105?desc.slice(0,102)+'…':desc);
    $('hdNote').title=webgpu?desc+'。'+(hd.paged?'压缩模型共 '+memory(hd.encodedBytes)+'，其中 '+hd.paged+' 页按需上传。':'')+
      (hd.viewPeakBytes&&['overlap','facing'].includes(hd.displayMode)?'单视角数据包含视角索引及材质，显示本次最大一组。':'')+
      '上次高清预览的 WebGPU 分配估算，整进程显存见下方。':desc;
    $('loadParts').hidden=p?.build==null&&fileInfo?.verified==null;
    if(fileInfo?.verified!=null){
      put('loadParts','内容核对 '+duration(fileInfo.verified)+' · 已复用当前模型');
      $('loadParts').title='所选文件与已打开的投影内容一致，跳过解压和建模';
    }else if(p?.build!=null){
      const phases=p.earlyRegions?'读取与统计 '+duration(p.read+p.scan):(p.runBytes?'快速读取 ':'读取 ')+duration(p.read)+' · 统计 '+duration(p.scan);
      put('loadParts',phases+' · 构建 '+duration(p.build)+(p.shared?'（共享模型）':p.workers>1?'（'+p.workers+' 线程）':''));
      $('loadParts').title=[p.runBytes?'已校验 '+memory(source.nbtBytes)+' 解压数据，其中连续重复数据 '+memory(p.runBytes):'',
          p.earlyRegions?'读取期间完成 '+p.earlyRegions+' 个区域的统计':'',
          p.shared?'复杂投影在后台共用模型缓存，避免重复占用内存':'',
          p.gridCount?'逐块核对后复用相同的方块数据，高清画面按视线采样原模型':'',
          p.kernelTiles?'WebAssembly 加速 '+p.kernelTiles+' 个分块':'',
          p.wasmJobs?'WebAssembly 加速 '+p.wasmJobs+' / '+p.jobs+' 个构建任务':''].filter(Boolean).join(' · ');
    }
    $('exportParts').hidden=!exp;
    if(exp){
      const method=exp.backend==='webgpu'?'WebGPU':'CPU';
      put('exportParts','最近导出使用 '+method+' · 绘制 '+duration(exp.elapsed)+' · 编码 '+duration(exp.encode));
      $('exportParts').title=exp.gpuMs!=null?'显卡执行 '+duration(exp.gpuMs):exp.reason||'';
    }
  }
  function refreshTimes(){
    const n=clock(),t=opening?n-opening.start:load,r=detail==null?lastFrame:n-detail;
    put('loadMs',duration(t));put('moveMs',duration(move));put('renderMs',duration(r));
    $('elapsed').hidden=!opening;
    if(opening)put('elapsed',duration(t));
    if(!panel.hidden){
      renderingDetails();
      put('panelLoad',duration(t));put('panelMove',duration(move));put('panelRender',duration(r));
      $('gpuTimeBox').hidden=lastMove?.gpuTime==null;
      put('panelGpu',duration(lastMove?.gpuTime));
    }
  }
  function list(){
    if(panel.hidden)return;
    $('perfLog').replaceChildren();
    const gpu=log.some(row=>row.gpuTime!=null);
    $('gpuLogLabel').hidden=!gpu;
    for(const item of log){
      const line=document.createElement('div'),name=document.createElement('span'),time=document.createElement('time');
      line.className='logLine';name.textContent=item.op;
      time.textContent=item.time;name.append(time);line.append(name);
      for(const ms of (gpu?[item.frame,item.gpuTime,item.duration]:[item.frame,item.duration])){
        const b=document.createElement('b');b.textContent=duration(ms);line.append(b);
      }
      if(item.duration==null){
        line.lastChild.textContent='已跳过';line.lastChild.className='skipped';
        line.lastChild.title='上一个视角的高清渲染已被新操作取代';
      }
      if(item.cached){
        line.title='此画面复用了高清缓存';
        const tag=document.createElement('small');tag.textContent='缓存';name.append(tag);
      }
      if(item.gpuTime!=null)line.title='移动帧提交 '+duration(item.frame)+' · GPU 绘制 '+duration(item.gpuTime);
      $('perfLog').append(line);
    }
    put('perfCaption',!log.length?'拖动或缩放画面后，这里会记录本次耗时。':gpu?
      '移动帧计主线程用时，GPU 绘制另计。两者可能重叠。高清渲染包含排队时间。':
      '载入计时到首张高清图完成。移动帧为最近一次快速绘制，高清渲染含排队时间。');
  }
  function add(op,frame,elapsed,cached=false,sample={}){
    const time=new Date().toTimeString().slice(0,8);
    log.unshift(Object.assign(sample,{op,frame,duration:elapsed,time,cached}));
    if(log.length>5)log.pop();
    list();
  }
  function toggle(force){
    const on=force??panel.hidden;
    panel.hidden=!on;
    for(const el of [$('perfStrip'),$('perfToggle')])el.setAttribute('aria-expanded',String(on));
    if(on){refreshTimes();list();if(lastSample)updateUsage(lastSample,false)}
  }
  $('perfStrip').onclick=$('perfToggle').onclick=()=>toggle();
  $('perfClose').onclick=()=>toggle(false);
  document.addEventListener('keydown',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||$('guide').open)return;
    if(e.key==='Escape'&&!panel.hidden){
      e.preventDefault();e.stopPropagation();toggle(false);return;
    }
    if(!e.repeat&&e.key.toLowerCase()==='p'&&!/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)){
      e.preventDefault();toggle();
    }
  });
  setInterval(()=>{
    if(opening||detail!=null)refreshTimes();
    if(nativeAt!=null&&clock()-nativeAt>5500){
      nativeAt=null;lastSample=null;
      put('meterSignal','暂时无数据');
      for(const {key,el,graph,history} of rows){
        if(key!=='shared')put(key+'Use','—');
        el.children[2].textContent=el.children[3].textContent='—';
        graph.setAttribute('d','');history.length=0;
      }
    }
  },160);
  return {
    updateCache,
    startLoad(){resetPeak();opening={start:clock(),armed:false};refreshTimes()},
    loaded(){
      if(opening)opening.armed=true;
      detail=current=move=lastFrame=lastMove=null;log.length=0;
      refreshTimes();list();
    },
    abortLoad(){opening=null;refreshTimes()},
    action(op,discrete=false){
      if(current&&(current.op!==op||current.ended||discrete)){
        if(current.frame!=null)add(current.op,current.frame,null,false,current);
        current=null;
      }
      if(!current)current={op,frame:null};
      current.waiting=true;
    },
    endAction(){if(current)current.ended=true},
    gpuTimer(){
      if(!current?.waiting)return;
      const action=current,ticket=action.ticket=++sequence;
      action.query=true;
      return elapsed=>{
        if(ticket!==action.ticket)return;
        action.gpuTime=elapsed;
        if(lastMove===action)refreshTimes();
        if(!panel.hidden&&log.includes(action))list();
      };
    },
    get needsFrame(){return !!current?.waiting},
    frame(t){
      if(!current?.waiting)return;
      if(!current.query)current.ticket=++sequence;
      current.query=false;current.gpuTime=null;lastMove=current;
      current.frame=move=clock()-t;current.waiting=false;
      refreshTimes();
    },
    invalidate(){detail=null},
    begin(){detail=clock()},
    failed(){detail=null;opening=null;refreshTimes()},
    complete(cached=false){
      const n=clock();
      // Repainting the footer, background or export size from a cached
      // bitmap is not a new camera render. Keep the last real duration.
      if(!cached||current||lastFrame==null)lastFrame=detail==null?0:n-detail;
      detail=null;
      if(opening?.armed){load=n-opening.start;opening=null}
      if(current){
        if(current.waiting&&cached){
          lastMove=current;current.gpuTime=null;current.ticket=++sequence;
          move=current.frame=lastFrame;
        }
        add(current.op,current.frame,lastFrame,cached,current);
        current=null;
      }
      refreshTimes();
    },
    exported(t){add('导出',null,clock()-t);refreshTimes()}
  };
}
