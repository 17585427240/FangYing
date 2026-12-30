'use strict';
// Camera picks are read from the last completed image; never wait for GPU
// readback on a pointer event. The bitmap may be overscanned or displayed
// at a new zoom/pan, so undo its screen transform before sampling depth.
function viewGuide(i){
  if(!opt||!scene)return;
  const c=(localFrame?[localFrame]:qualityCache).find(f=>f.model===scene&&f.opts.yaw===opt.yaw&&f.opts.pitch===opt.pitch&&
    f.opts.dual===opt.dual&&usesStage(f.opts)===usesStage(opt)&&f.guides?.[i]&&f.opts.pivots?.[i]===opt.pivots?.[i]);
  if(!c)return;
  const g=c.guides[i],ratio=opt.zoom/c.opts.zoom,p=opt.pan[i],prev=c.opts.pan[i];
  const k=g.scale*ratio,dx=k/g.innerW,dy=k/g.innerH;
  const cx=g.center[0]+(ratio*prev[0]-p[0])/dx,cy=g.center[1]+(ratio*prev[1]-p[1])/dy;
  const [l,r,t,b]=g.bounds;
  return {g,cx,cy,dx,dy,ratio,unit:g.scale/Math.min(g.innerW,g.innerH)/c.opts.zoom,
    box:[[(l-cx)*dx,(r-cx)*dx],[(t-cy)*dy,(b-cy)*dy]]};
}
function sampleFocus(camera,point,radius){
  const {g,cx,cy,dx,dy,unit}=camera;
  let u=cx+point[0]/dx,v=cy+point[1]/dy,z;
  const col=scene.draft?.column;
  if(col){
    col.trees??=[];
    const m=prepareColumnRays(columnView(col,{...opt,cut:null,dual:false,yaw:opt.yaw+180*(camera.index||0),pivots:null,pan:[[0,0],[0,0]]},0,512,512));
    m.pick=true;
    // A repeated column scene has an analytical intersection. Its BVH
    // already lives in the draft and needs no additional depth buffer.
    for(let j=0;j<=4&&!Number.isFinite(z);j++){
      for(let n=0;n<(j?12:1);n++){
        const angle=n*Math.PI/6;
        const a=u+Math.cos(angle)*radius*j*j/(16*dx),b=v+Math.sin(angle)*radius*j*j/(16*dy);
        if(columnRay(m,a*m.scale+m.tx,b*m.scale+m.ty)){
          u=a;v=b;z=m.hit;break;
        }
      }
    }
  }else{
    const ss=g.ss||1,half=(ss>>1)+.5;
    const x=(u*g.scale+g.tx-half)/ss,y=(v*g.scale+g.ty-half)/ss;
    const rx=radius*g.scale/(dx*ss),ry=radius*g.scale/(dy*ss);
    let best=1.00001,ox=0,oy=0;
    for(const s of g.sections){
      const {depth,cols,row,rows}=s;
      let left=Math.max(0,Math.ceil((x-rx)/4)),right=Math.min(cols-1,Math.floor((x+rx)/4));
      const start=Math.max(0,Math.ceil((y-ry-row)/4)),end=Math.min(Math.ceil(rows/4)-1,Math.floor((y+ry-row)/4));
      for(let j=start;j<=end;j++){
        const ddy=(row+j*4-y)/ry,distance=ddy*ddy;
        if(distance>best)continue;
        for(let k=left;k<=right;k++){
          const d=(k*4-x)/rx,dist=d*d+distance;
          if(dist>=best)continue;
          const value=depth[j*cols+k];
          if(g.inv?value<=0:!Number.isFinite(value))continue;
          best=dist;ox=k*4;oy=row+j*4;
          z=g.inv?(value-.5)/g.inv:value;
        }
      }
    }
    if(Number.isFinite(z)){
      u=(ox*ss+half-g.tx)/g.scale;v=(oy*ss+half-g.ty)/g.scale;
    }
  }
  if(!Number.isFinite(z)||!g.origin)return null;
  return {unit,point:[
    g.origin[0]+u*g.rx+v*g.dx+z*g.nx,
    g.origin[1]+v*g.dy+z*g.ny,
    g.origin[2]+u*g.rz+v*g.dz+z*g.nz
  ],offset:[(u-cx)*dx,(v-cy)*dy]};
}
function focusPoint(i,point=[0,0],radius=.16){
  const camera=viewGuide(i);
  if(!camera)return null;
  camera.index=i;
  return sampleFocus(camera,point,radius);
}
function clearOrbit(o=opt){
  o.pivots=null;o.pan=[[0,0],[0,0]];
}
function hasVisibleDepth(camera){
  const {g,cx,cy,dx,dy}=camera;
  if(!g.sections.length)return true;
  const ss=g.ss||1,half=(ss>>1)+.5;
  const x=((cx-.5/dx)*g.scale+g.tx-half)/ss,y=((cy-.5/dy)*g.scale+g.ty-half)/ss;
  const r=x+g.scale/dx/ss,b=y+g.scale/dy/ss;
  for(const s of g.sections){
    const l=Math.max(0,Math.ceil(x/4)),end=Math.min(s.cols-1,Math.floor(r/4));
    const first=Math.max(0,Math.ceil((y-s.row)/4)),last=Math.min(Math.ceil(s.rows/4)-1,Math.floor((b-s.row)/4));
    for(let j=first;j<=last;j++)for(let k=l;k<=end;k++){
      const d=s.depth[j*s.cols+k];if(g.inv?d>0:Number.isFinite(d))return true;
    }
  }
  return false;
}
function prepareOrbit(){
  if(!opt||busy)return;
  if(opt.keepFit){clearOrbit();opt.zoom=1;return}
  if(opt.zoom>1&&opt.zoom<=1.35&&!opt.pivots?.some(Boolean)&&
    opt.pan.slice(0,opt.dual?2:1).some(p=>Math.max(Math.abs(p[0]),Math.abs(p[1]))>.3)){
    clearOrbit();opt.zoom=1;return;
  }
  const pivots=opt.pivots?.slice()||[null,null];
  for(let i=0;i<(opt.dual?2:1);i++){
    const pan=opt.pan[i],p=pivots[i];
    if(p&&Math.abs(pan[0]-p.offset[0])+Math.abs(pan[1]-p.offset[1])<1e-7)continue;
    const moved=Math.max(Math.abs(pan[0]),Math.abs(pan[1]));
    if(!p&&opt.zoom<=1.25&&!moved)continue;
    if(!p&&opt.zoom<=1&&moved+opt.zoom*(viewLayout?.fit||.965)*.5<=.5)continue;
    // When a near-fit image is dragged out to a corner, recentre it on
    // the next turn. A corner is an especially bad rotation origin.
    if(opt.zoom<=1){
      opt.pan[i]=[0,0];pivots[i]=null;continue;
    }
    const pick=focusPoint(i,[0,0],opt.zoom>1.5?.34:.16);
    if(pick){
      pivots[i]=pick;
      // Preserve the position of the nearest actual surface if the
      // centre lies in a small gap (window, redstone wire, etc).
      opt.pan[i]=pick.offset.slice();
    }else if(p){
      opt.pan[i]=p.offset.slice();
    }else{
      const camera=viewGuide(i);
      if(camera&&camera.ratio<=3&&!opt.dual&&!hasVisibleDepth(camera)){
        clearOrbit();opt.zoom=1;return;
      }
      opt.pan[i]=[0,0];
    }
  }
  opt.pivots=pivots.some(Boolean)?pivots:null;
}
function focusAt(hit){
  const i=hit.view,p=focusPoint(i,hit.point,.035);
  if(!p){message('请点在可见方块上，或按 0 回到全景');return}
  const anchors=opt.pivots?.slice()||[null,null];
  anchors[i]={...p,offset:[0,0]};opt.pivots=anchors;
  opt.pan[i]=[0,0];opt.keepFit=false;
  meter.action('聚焦',true);refresh();
}
function wrapPitch(n){return n>=-180&&n<=180?n:((n+180)%360+360)%360-180}
function rotateBy(y,p){
  if(!opt||busy)return;
  meter.action('旋转',true);prepareOrbit();
  opt.yaw=(opt.yaw+y+360)%360;opt.pitch=wrapPitch(opt.pitch+p);refresh();
}
let activeView=0,pickingFocus=false;
function panArrow(x,y){
  if(!opt||busy)return;
  const i=opt.dual?activeView:0;
  opt.pan[i]=[opt.pan[i][0]+x,opt.pan[i][1]+y];
  meter.action('平移',true);refresh(true,true);
}
function setPickMode(on){
  pickingFocus=on;selectBtn($('pickFocus'),on);$('stage').classList.toggle('picking',on);
}
// Avoid relabelling the buttons on every pointer move.
let shownTarget,shownPreset,directions;
function syncCameraUI(){
  const keep=$('keepFit');
  if(keep.checked!==!!opt.keepFit)keep.checked=!!opt.keepFit;
  const target=opt.pivots?.[opt.dual?activeView:0];
  if(target!==shownTarget){
    shownTarget=target;
    $('pickFocus').classList.toggle('anchored',!!target);
    $('pickFocus').title=target?'旋转中心　'+target.point.map((v,i)=>'XYZ'[i]+' '+v.toFixed(1)).join('　')+'。点此更换，按 0 取消。':'点击按钮后选择方块，或 Alt + 单击画面';
  }
  if(!directions)directions=all('[data-preset]').map(e=>{
    selectBtn(e,false);return [e,...e.dataset.preset.split(',').map(Number)];
  });
  const match=directions.find(([,y,p])=>Math.abs(p-opt.pitch)<.01&&Math.abs(y-opt.yaw%360)<.01)?.[0];
  if(match!==shownPreset){
    if(shownPreset)selectBtn(shownPreset,false);
    if(match)selectBtn(match,true);
    shownPreset=match;
  }
}
function bindCameraControls(){
  $('prevView').onclick=()=>stepCamera(-1);
  $('nextView').onclick=()=>stepCamera(1);
  $('pickFocus').onclick=()=>{
    if(busy||!opt)return;
    setPickMode(!pickingFocus);
    if(pickingFocus)message('点击要观察的方块，按 Esc 取消');
  };
  $('keepFit').onchange=()=>{
    if(!opt||busy)return;
    opt.keepFit=$('keepFit').checked;
    if(opt.keepFit)$('frameFit').click();
    else if(window.__fyStable)recordCamera();
  };
  for(const btn of all('[data-preset]'))btn.onclick=()=>{
    if(!opt||busy)return;
    setPickMode(false);meter.action('视角',true);
    [opt.yaw,opt.pitch]=btn.dataset.preset.split(',').map(Number);
    opt.zoom=1;clearOrbit();refresh();
  };
}
// A single, small top-level navigator per active view. Its backdrop comes
// from an existing whole-view image or the bounded motion mesh. Pan/zoom
// only move the rectangle, never issue a second high resolution job.
let navMap=null,navTimer=0,navEnabled=true,navGrab=null;
function hideNavigator(){
  clearTimeout(navTimer);navMap=null;navGrab=null;
  $('overviewPanel').hidden=true;$('locateAgain').hidden=true;
}
function scheduleNavigator(){
  clearTimeout(navTimer);
  if(!scene||!scene.faceCount||!opt)return hideNavigator();
  updateNavigator(false);

  const id=previewID;
  navTimer=setTimeout(()=>{
    if(previewID===id&&!pendingLayer&&window.__fyStable)updateNavigator(true);
  },55);
}
function makeNavImage(i,g,w,h){
  const canvas=newCanvas(w,h),ctx=canvas.getContext('2d',{willReadFrequently:true});
  const complete=qualityCache.find(c=>c.model===scene&&c.opts.yaw===opt.yaw&&c.opts.pitch===opt.pitch&&
    c.opts.light===opt.light&&!c.opts.pivots?.[i]&&c.guides?.[i]&&c.opts.zoom<=1&&c.opts.zoom>=.6&&
    c.opts.pan[i][0]===0&&c.opts.pan[i][1]===0);
  const [l,r,t,b]=g.bounds;
  const factor=.9*Math.min(w/(r-l),h/(b-t));
  if(complete){
    const m=complete.guides[i],s=complete.image.width/(complete.opts.dual?2:1);
    const k=factor*m.width/s/m.scale;
    ctx.drawImage(complete.image,s*i,0,s,complete.image.height,(w-s*k)/2,(h-complete.image.height*k)/2,s*k,complete.image.height*k);
  }else{
    const local={...opt,yaw:opt.yaw+180*i,dual:false,singleWide:false,zoom:1,pan:[[0,0],[0,0]],pivots:null};
    quickModel(canvas,scene,local,w,h,false);
  }
  const pixels=ctx.getImageData(0,0,w,h).data,visible=new Uint8Array(w*h);
  for(let i=0;i<visible.length;i++)visible[i]=pixels[4*i+3]>8?1:0;
  return {canvas,visible,w,h,factor,view:i,model:scene,yaw:opt.yaw,pitch:opt.pitch,light:opt.light,
    x0:w/2-(l+r)*.5*factor,y0:h/2-(t+b)*.5*factor};
}
function updateNavigator(allowBuild){
  const i=opt.dual?activeView:0;
  const panel=$('overviewPanel'),locate=$('locateAgain');
  const p=opt.pan[i],show=opt.zoom>1.001||!!opt.pivots?.[i]||Math.abs(p[0])>.1||Math.abs(p[1])>.1;
  if(!show&&!navGrab||!scene?.faceCount||pendingLayer){
    if(!panel.hidden)panel.hidden=true;
    if(!locate.hidden)locate.hidden=true;
    return;
  }
  const c=viewGuide(i);
  if(!c){
    // Do not leave a navigator at a different angle over the model.
    if(!panel.hidden)panel.hidden=true;
    if(!locate.hidden)locate.hidden=true;
    return;
  }
  const outside=c.box.some(([l,r])=>l>.48||r<-.48)||allowBuild&&!hasVisibleDepth(c);
  if(locate.hidden===outside)locate.hidden=!outside;
  if(!navEnabled){if(!panel.hidden)panel.hidden=true;return}
  const canvas=$('mapCanvas'),w=canvas.width,h=canvas.height;
  if(!navMap||navMap.model!==scene||navMap.view!==i||navMap.yaw!==opt.yaw||navMap.pitch!==opt.pitch||navMap.light!==opt.light){
    if(!allowBuild){if(!panel.hidden)panel.hidden=true;return}
    try{navMap=makeNavImage(i,c.g,w,h)}
    catch{panel.hidden=true;return}
  }
  const {factor,x0,y0}=navMap,ctx=canvas.getContext('2d');
  const cx=x0+c.cx*factor,cy=y0+c.cy*factor,sw=factor/c.dx,sh=factor/c.dy;
  const x=cx-sw/2,y=cy-sh/2;
  ctx.fillStyle='#101315';ctx.fillRect(0,0,w,h);ctx.drawImage(navMap.canvas,0,0);
  ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(x,y,sw,sh);
  ctx.fillStyle='rgba(4,8,11,.50)';ctx.fill('evenodd');
  ctx.lineWidth=3;ctx.strokeStyle='#80e5b7';ctx.strokeRect(x,y,sw,sh);
  if(Math.min(sw,sh)<20){
    ctx.beginPath();ctx.arc(cx,cy,9,0,Math.PI*2);
    ctx.strokeStyle='white';ctx.lineWidth=2;ctx.stroke();
  }
  const title=opt.dual?'全景导航 · '+(i?'右图':'左图'):'全景导航';
  if($('mapTitle').textContent!==title)$('mapTitle').textContent=title;
  if(panel.hidden)panel.hidden=false;
}
function navPoint(e){
  const m=navMap;if(!m||!scene||busy||m.model!==scene)return;
  const i=m.view,c=viewGuide(i);
  if(!c)return;
  const r=$('mapCanvas').getBoundingClientRect();
  let x=clamp((e.clientX-r.x)*m.w/r.width,0,m.w-1),y=clamp((e.clientY-r.y)*m.h/r.height,0,m.h-1);
  // Avoid taking the user to an empty corner of a diagonal whole view.
  if(!m.visible[Math.floor(y)*m.w+Math.floor(x)]){
    let best=Infinity,bx=x,by=y;
    for(let j=0;j<m.h;j++)for(let k=0;k<m.w;k++){
      if(!m.visible[j*m.w+k])continue;
      const d=(k-x)*(k-x)+(j-y)*(j-y);
      if(d<best){best=d;bx=k+.5;by=j+.5}
    }
    x=bx;y=by;
  }
  const p=opt.pan[i];
  opt.pan[i]=[p[0]+(c.cx-(x-m.x0)/m.factor)*c.dx,p[1]+(c.cy-(y-m.y0)/m.factor)*c.dy];
  meter.action('定位');refresh(true,true);
}
function bindNavigator(){
  const map=$('mapCanvas'),toggle=$('mapToggle');
  navEnabled=studioPrefs.nav;
  selectBtn(toggle,navEnabled);
  toggle.onclick=$('mapHide').onclick=()=>{
    navEnabled=!navEnabled;selectBtn(toggle,navEnabled);
    studioPrefs.nav=navEnabled;studioPrefs.save();
    if(navEnabled&&opt&&opt.zoom<=1&&!opt.pivots?.some(Boolean)&&!opt.pan.some(p=>Math.abs(p[0])>.1||Math.abs(p[1])>.1))
      message('放大或平移后，左下角自动显示全景导航');
    scheduleNavigator();
  };
  $('mapFit').onclick=$('locateAgain').onclick=()=>$('frameFit').click();
  map.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||busy)return;
    e.preventDefault();map.setPointerCapture(e.pointerId);navGrab=e.pointerId;navPoint(e);
  };
  map.onpointermove=e=>{if(navGrab===e.pointerId)navPoint(e)};
  map.onpointerup=map.onpointercancel=map.onlostpointercapture=e=>{
    if(navGrab===e.pointerId){navGrab=null;meter.endAction();if(window.__fyStable)recordCamera();settleMotion?.()}
  };
}
// When cutting through an inspected feature, move the target only along
// the cutting axis. The pixel scale and the other two coordinates stay put.
function frameSection(next){
  if(next.keepFit||next.zoom<=1&&!next.pivots?.some(Boolean)){
    clearOrbit(next);next.zoom=1;return;
  }
  const anchors=[null,null],axis='xyz'.indexOf(next.cutAxis),clip=sectionBox(next);
  const lo=clip[next.cutAxis+'0'],hi=clip[next.cutAxis+'1'];
  next.pan=[[0,0],[0,0]];
  for(let i=0;i<(next.dual?2:1);i++){
    const p=opt.pivots?.[i],pan=opt.pan[i];
    const target=p&&p.offset.every((v,j)=>Math.abs(pan[j]-v)<1e-6)?p:focusPoint(i)||p;
    if(!target)continue;
    const point=target.point.slice();
    if(point[axis]<lo||point[axis]>=hi||next.cutMode==='only'&&next.cut!=null){
      point[axis]=next.cut+.5;
    }
    anchors[i]={point,unit:target.unit,offset:[0,0]};
  }
  next.pivots=anchors.some(Boolean)?anchors:null;
  if(!next.pivots)next.zoom=1;
}
function sectionLimits(axis){
  const k='xyz'.indexOf(axis);
  if(k===1&&opt.region<0)return [analysis.lo,analysis.hi];
  let lo=Infinity,hi=-Infinity;
  const start=opt.region<0?0:opt.region,end=opt.region<0?source.regions.length:start+1;
  for(let i=start;i<end;i++){
    const r=source.regions[i],n=r.origin[k];
    lo=Math.min(lo,n,r.entityMin?.[k]??Infinity);
    hi=Math.max(hi,n+r.size[k]-1,r.entityMax?.[k]??-Infinity);
  }
  return Number.isFinite(lo+hi)?[lo,hi]:[0,0];
}
function syncSection(){
  const axis=opt.cutAxis,mode=opt.cutMode,[lo,hi]=sectionLimits(axis);
  const y=$('cut'),n=$('cutValue');
  $('cutLabel').textContent=axis.toUpperCase()+' 坐标';
  for(const btn of all('[data-axis]'))selectBtn(btn,axis===btn.dataset.axis);
  $('cutMode').value=mode;
  y.min=n.min=lo;y.max=n.max=hi;
  y.disabled=n.disabled=lo===hi;
  y.value=opt.cut??(mode==='above'?lo:mode==='only'?Math.floor((lo+hi)/2):hi);
  y.title=n.title=axis.toUpperCase()+' 坐标范围 '+lo+' 至 '+hi+'，含当前层';
  if(document.activeElement!==n)n.value=opt.cut??'';
  $('cutN').classList.toggle('active',opt.cut==null);
  progress(y);
}
function bindSections(){
  const y=$('cut'),n=$('cutValue');
  const valueAt=(v,mode=opt.cutMode)=>{
    const clamped=clamp(Math.round(v),+y.min,+y.max);
    return mode==='above'&&clamped===+y.min||mode==='below'&&clamped===+y.max?null:clamped;
  };
  for(const el of all('[data-axis]'))el.onclick=()=>{
    if(busy||!opt||opt.cutAxis===el.dataset.axis)return;
    updateScene({cutAxis:el.dataset.axis,cut:null});
  };
  $('cutMode').onchange=()=>{
    if(!opt||busy)return;
    const cutMode=$('cutMode').value;
    updateScene({cutMode,cut:opt.cut==null?null:valueAt(opt.cut,cutMode)});
    $('cutMode').blur();
  };
  n.onchange=()=>{
    if(!opt||busy)return;
    meter.action('剖切',true);
    const cut=n.value===''?null:valueAt(+n.value);
    n.blur();updateScene({cut});
  };
  n.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();n.blur()}};
  n.onblur=()=>requestAnimationFrame(()=>{if(opt&&!busy)syncSection()});
  y.oninput=()=>{
    if(busy||!scene)return;
    meter.action('剖切');clearTimeout(layerTimer);
    opt.cut=valueAt(+y.value);pendingLayer=true;
    if(topSection(opt)&&!opt.pivots&&!scene.repeat){
      refresh(true,true);
    }else{
      window.__fyStable=false;clearTimeout(quietTimer);
      syncSection();announce('松开后更新剖面');
    }
    if(!y.matches(':active'))layerTimer=setTimeout(commitLayer,175);
  };
  y.onchange=()=>{commitLayer();y.blur()};
  y.onpointercancel=()=>{if(pendingLayer)commitLayer()};
  $('cutN').onclick=()=>{if(!busy&&scene)updateScene({cut:null})};
}
// Retain only immutable points, camera parameters and viewport dimensions.
// No rendered frame, depth buffer or old model belongs to this history.
const cameraTrail=[];
let cameraIndex=-1,restoringView=null;
function showTrail(){
  $('prevView').disabled=cameraIndex<=0;
  $('nextView').disabled=cameraIndex+1>=cameraTrail.length;
}
function clearCameraTrail(){
  cameraTrail.length=0;cameraIndex=-1;restoringView=null;showTrail();
}
function sameCamera(a,b){
  return a&&['yaw','pitch','zoom','dual','singleWide','dualWide'].every(k=>a[k]===b[k])&&
    a.pan.every((p,i)=>a.pivots?.[i]===b.pivots?.[i]&&p.every((v,j)=>Math.abs(v-b.pan[i][j])<1e-8));
}
function recordCamera(){
  if(!opt||!viewLayout||pendingLayer||lastDrag||navGrab!=null)return;
  const {yaw,pitch,zoom,dual,singleWide,dualWide,pivots,keepFit}=opt;
  const pose={yaw,pitch,zoom,dual,singleWide,dualWide,pivots,keepFit,pan:opt.pan.map(p=>p.slice())};
  const entry={pose,fit:viewLayout.fit,aspect:viewLayout.aspect,ratios:currentRatios()?.slice(),view:activeView};
  if(sameCamera(cameraTrail[cameraIndex]?.pose,pose))cameraTrail[cameraIndex]=entry;
  else{
    cameraTrail.splice(cameraIndex+1);
    cameraTrail.push(entry);
    if(cameraTrail.length>48)cameraTrail.shift();
    cameraIndex=cameraTrail.length-1;
  }
  showTrail();
}
function stepCamera(delta){
  if(busy||lastDrag||navGrab!=null||pendingLayer||!opt)return;
  const index=cameraIndex+delta,entry=cameraTrail[index];
  if(!entry)return;
  setPickMode(false);activeView=entry.view;cameraIndex=index;restoringView=entry;
  Object.assign(opt,snapshot(entry.pose));showTrail();meter.action('视角',true);refresh();
}
