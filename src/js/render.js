// Orthographic renderer with a software depth buffer. No graphics driver or web server required.
'use strict';
// Project each distinct mesh once and retain only one screen-space offset per
// placed block. Reuse those offsets while panning, zooming or exporting.
function viewGeometry(scene,angle,pitchAngle,viewIndex){
  const cache=scene.views||(scene.views=[]),old=cache[viewIndex];
  if(old&&old.angle===angle&&old.pitchAngle===pitchAngle)return old;
  cache[viewIndex]=null;
  const yaw=angle*Math.PI/180, pitch=pitchAngle*Math.PI/180;
  const s=Math.sin(yaw),c=Math.cos(yaw),h=Math.sin(pitch),k=Math.cos(pitch);
  const rx=-c,rz=s,dx=-s*h,dy=-k,dz=-c*h,nx=-s*k,ny=h,nz=-c*k;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  // Culled variants share faces. Project each face only once per angle.
  const projected=new Map();
  function projectFace(f){
      if(f.textDisplay||f.billboard)f=orientTextFace(f,angle,pitchAngle,!!scene.preview);
      const {o:[x,y,z],a,b,n}=f;
      if(n[0]*nx+n[1]*ny+n[2]*nz<1e-8)return null;
      const ox=x*rx+z*rz,oy=x*dx+y*dy+z*dz,od=x*nx+y*ny+z*nz;
      const ax=a[0]*rx+a[2]*rz,ay=a[0]*dx+a[1]*dy+a[2]*dz,ad=a[0]*nx+a[1]*ny+a[2]*nz;
      const bx=b[0]*rx+b[2]*rz,by=b[0]*dx+b[1]*dy+b[2]*dz,bd=b[0]*nx+b[1]*ny+b[2]*nz;
      if(Math.abs(ax*by-ay*bx)<1e-10)return null;
      const x0=ox+Math.min(ax,0)+Math.min(bx,0), x1=ox+Math.max(ax,0)+Math.max(bx,0);
      const y0=oy+Math.min(ay,0)+Math.min(by,0), y1=oy+Math.max(ay,0)+Math.max(by,0);
      return {ox,oy,od,ax,ay,ad,bx,by,bd,f,t:f.t,x0,x1,y0,y1,sort:od+(ad+bd)*.5+(f.seeThrough?1e12:0)};
  }
  if(scene.boundsOnly&&scene.tiles){
    const axes={angle,pitchAngle,rx,rz,dx,dy,dz,nx,ny,nz};
    const templates=projectGpuModels(scene,projectFace,scene.gpuOnly&&!scene.textCount&&!scene.hasFacing?axes:null);
    return cache[viewIndex]=projectTiles(scene,templates,axes);
  }
  const templates=scene.kinds.map(shape=>{
    const opaque=[],trans=[];
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    for(const f of shape.faces){
      let q=projected.get(f);
      if(q===undefined){q=projectFace(f);projected.set(f,q)}
      if(!q)continue;
      minX=Math.min(minX,q.x0);maxX=Math.max(maxX,q.x1);minY=Math.min(minY,q.y0);maxY=Math.max(maxY,q.y1);
      if(f.t.blend)trans.push(q);else opaque.push(q);
    }
    trans.sort((a,b)=>a.sort-b.sort);
    return {opaque,trans,minX,maxX,minY,maxY};
  });
  if(scene.tiles)return cache[viewIndex]=projectTiles(scene,templates,{angle,pitchAngle,rx,rz,dx,dy,dz,nx,ny,nz});
  const [cx,cy,cz]=scene.mid, batches=[];
  let alphaCount=0;
  for(const batch of scene.batches){
    const p=new Float64Array(batch.used*3);
    let lo=Infinity,hi=-Infinity;
    for(let i=0,j=0;i<batch.used;i++,j+=3){
      const shape=templates[batch.ids[i]];
      if(shape.minX===Infinity)continue;
      const x=batch.xyz[j]-cx,y=batch.xyz[j+1]-cy,z=batch.xyz[j+2]-cz;
      const ox=p[j]=x*rx+z*rz,oy=p[j+1]=x*dx+y*dy+z*dz;
      p[j+2]=x*nx+y*ny+z*nz;
      left=Math.min(left,ox+shape.minX);right=Math.max(right,ox+shape.maxX);
      lo=Math.min(lo,oy+shape.minY);hi=Math.max(hi,oy+shape.maxY);
      if(!scene.boundsOnly&&shape.trans.length)alphaCount++;
    }
    top=Math.min(top,lo);bottom=Math.max(bottom,hi);
    if(!scene.boundsOnly)batches.push({p,ids:batch.ids,bits:batch.bits,used:batch.used,lo,hi});
  }
  // A sorted index per transparent placement, no per-face sort buffers.
  const alpha=new Uint32Array(alphaCount);
  if(alphaCount){
    let pos=0;
    const depths=new Float64Array(batches.length*16384);
    for(let i=0;i<batches.length;i++){
      const batch=batches[i];
      for(let j=0;j<batch.used;j++){
        const t=templates[batch.ids[j]].trans;
        if(!t.length)continue;
        const index=i*16384+j;
        alpha[pos++]=index;depths[index]=batch.p[j*3+2]+(t[0].sort+t[t.length-1].sort)*.5;
      }
    }
    alpha.sort((a,b)=>depths[a]-depths[b]);
  }
  if(!Number.isFinite(left)){left=top=0;right=bottom=1}
  return cache[viewIndex]={left,right,top,bottom,angle,pitchAngle,rx,rz,dx,dy,dz,nx,ny,nz,batches,templates,alpha};
}
const textureAverages=new WeakMap();
function textureMean(t){
  let item=textureAverages.get(t);
  if(item)return item;
  let r=0,g=0,b=0,n=0;
  const a=t.rgba;
  for(let i=0;i<a.length;i+=4){
    const alpha=a[i+3];
    r+=a[i]*alpha;g+=a[i+1]*alpha;b+=a[i+2]*alpha;n+=alpha;
  }
  const weight=Math.max(n,1);
  item={w:1,h:1,blend:t.blend,opaque:n===255*a.length/4,rgba:new Uint8ClampedArray([r/weight,g/weight,b/weight,n*4/a.length])};
  textureAverages.set(t,item);
  return item;
}
function projectedTexture(f,filter){
  const {t,du,dv,eu,ev}=f;
  if(!filter||t.blend||t.w!==16||t.h!==16||Math.abs(du*ev-dv*eu)<.99)return t;
  const avg=textureMean(t);
  return avg.opaque?avg:t;
}
// Preserve the model-space centre when the view's height / width changes.
// Rounding one row at export can otherwise shift an off-centre 256x detail.
function reframePan(pan,modelRatio,before,after,fitChange=1){
  if(!modelRatio||!before||!after||(before===after&&fitChange===1))return pan;
  const scale=fitChange*Math.min(modelRatio,after)/Math.min(modelRatio,before);
  return [pan[0]*scale,pan[1]*scale*before/after];
}
// A local orbit keeps a world-space point at the same screen position.
// Camera units are fractions of the short side per block. This also works
// when an overscanned worker frame is replaced by a full-size export.
function orbitPlacement(opts,i,axes,origin,iw,ih,step=1){
  const p=opts.pivots?.[i];
  if(!p||!origin)return null;
  const x=(p.point[0]-origin[0])/step,y=(p.point[1]-origin[1])/step,z=(p.point[2]-origin[2])/step;
  return {u:x*axes.rx+z*axes.rz,v:x*axes.dx+y*axes.dy+z*axes.dz,
    scale:p.unit*Math.min(iw,ih)*opts.zoom*step};
}
function projectScene(scene,opts,angle,width,height,viewIndex){
  const view=viewGeometry(scene,angle,opts.pitch,viewIndex);
  const {left,right,top,bottom}=view;
  // With a close-up, the preview may include a small, off-screen border
  // for panning. Fit the model to the original window, not that border.
  const innerW=opts.visibleArea?Math.round(width*opts.visibleArea[0]):width;
  const innerH=opts.visibleArea?Math.round(height*opts.visibleArea[1]):height;
  const orbit=orbitPlacement(opts,viewIndex,view,scene.mid,innerW,innerH);
  const scale=orbit?.scale??Math.min(innerW/Math.max(.01,right-left),innerH/Math.max(.01,bottom-top))*(usesStage(opts)?.965:.9)*opts.zoom;
  // A single texel of stone should not flicker across a whole city block.
  // Keep cutouts, partial UVs, entities and transparent materials unchanged.
  const filter=scene.tiles&&scene.instances>3000000&&scale<1.4;
  if(scene.tiles&&!!view.filtered!==!!filter){
    const update=q=>{q.t=projectedTexture(q.f,filter)};
    if(view.templates.packed)for(const q of view.templates.quads)update(q);
    else for(const shape of view.templates)for(const q of shape.opaque)update(q);
    view.filtered=!!filter;
  }
  const ratio=Math.max(.01,bottom-top)/Math.max(.01,right-left);
  const offset=reframePan(opts.pan[viewIndex]||[0,0],orbit?1:ratio,opts.previewAspect,innerH/innerW);
  const tx=width*.5+innerW*offset[0]-(orbit?.u??(left+right)*.5)*scale;
  const ty=height*.5+innerH*offset[1]-(orbit?.v??(top+bottom)*.5)*scale;
  if(opts._guides&&Number.isFinite(tx+ty+scale)&&scale>0){
    const {rx,rz,dx,dy,dz,nx,ny,nz}=view;
    opts._guides[viewIndex]={rx,rz,dx,dy,dz,nx,ny,nz,origin:scene.mid,scale,tx,ty,width,height,innerW,innerH,
      center:[(width*.5-tx)/scale,(height*.5-ty)/scale],bounds:[left,right,top,bottom],sections:[]};
  }
  return {view,scale,tx,ty,ratio};
}
function rasterize(faces,scale,tx,yShift,zShift,adj,pixels,depth,w,h,exposure,blend,extra){
  for(let tIndex=0;tIndex<faces.length;tIndex++){
    const q=faces[tIndex];
    const ymin=Math.max(0,Math.floor(q.y0*scale+yShift)),
          ymax=Math.min(h,Math.ceil(q.y1*scale+yShift));
    if(ymin>=ymax)continue;
    const xmin=Math.max(0,Math.floor(q.x0*scale+tx)),
          xmax=Math.min(w,Math.ceil(q.x1*scale+tx));
    if(xmin>=xmax)continue;
    const inv=1/((q.ax*q.by-q.ay*q.bx)*scale),uX=q.by*inv,uY=-q.bx*inv,vX=-q.ay*inv,vY=q.ax*inv;
    const xbase=xmin+.5-(q.ox*scale+tx), ybase=.5-(q.oy*scale+yShift);
    const f=q.f,sh=adj?faceShading(f,adj):null,{tint,light}=f,{w:tw,h:th,rgba:tex}=q.t;
    const r=light*exposure*tint[0],g=light*exposure*tint[1],b=light*exposure*tint[2];
    for(let y=ymin;y<ymax;y++){
      let u=xbase*uX+(ybase+y)*uY,v=xbase*vX+(ybase+y)*vY;
      let i=y*w+xmin;
      for(let x=xmin;x<xmax;x++,i++,u+=uX,v+=vX){
        if(u< -1e-7||u>1.0000001||v< -1e-7||v>1.0000001)continue;
        const z=zShift+q.od+u*q.ad+v*q.bd;
        if(!f.seeThrough&&z<depth[i]-0.00001)continue;
        let a=(f.u+u*f.du+v*f.eu)*tw,d=(f.v+u*f.dv+v*f.ev)*th;
        if(a<-.000001||a>tw+.000001)a-=Math.floor(a/tw)*tw;
        if(d<-.000001||d>th+.000001)d-=Math.floor(d/th)*th;
        a=Math.max(0,Math.min(tw-1,Math.floor(a)));
        d=Math.max(0,Math.min(th-1,Math.floor(d)));
        const j=(d*tw+a)*4,alpha=tex[j+3];
        if(!alpha || (!blend&&alpha<80))continue;
        const ao=sh?(sh[0]*(1-u)+sh[1]*u)*(1-v)+(sh[3]*(1-u)+sh[2]*u)*v:1;
        const k=i*4;
        if(blend&&depth.front&&z>depth.front[i])depth.front[i]=z;
        if(extra){
          extra.put(i,z,tex[j]*r*ao,tex[j+1]*g*ao,tex[j+2]*b*ao,alpha);
        }else if(blend&&alpha<252){
          const sa=alpha/255,da=(1-sa)*pixels[k+3]/255,den=sa+da;
          pixels[k]=(tex[j]*r*ao*sa+pixels[k]*da)/den;
          pixels[k+1]=(tex[j+1]*g*ao*sa+pixels[k+1]*da)/den;
          pixels[k+2]=(tex[j+2]*b*ao*sa+pixels[k+2]*da)/den;
          pixels[k+3]=den*255;
        }else{
          pixels[k]=tex[j]*r*ao;pixels[k+1]=tex[j+1]*g*ao;pixels[k+2]=tex[j+2]*b*ao;pixels[k+3]=255;
          depth[i]=z;
        }
      }
    }
  }
}
function paintRows(proj,pixels,depth,width,height,rowOffset,light){
  if(proj.view.dense?.kind==='grid')return paintGrid(proj,pixels,depth,width,height,rowOffset,light);
  if(proj.view.tiles){
    let extra=(proj.view.stack||proj.view.dense)&&proj.view.templates.some(s=>s.trans.length)?displayOverlays(width*height):null;
    try{paintTiles(proj,pixels,depth,width,height,rowOffset,light,extra)}
    catch(e){
      if(!e.overlayLimit||height<2)throw e;
      // Too many *ordinary* translucent fragments overlap these rows.
      // Retry with smaller strips and the same camera and pixel centres.
      extra=null;
      const first=height>>1,limit=first*width;
      pixels.fill(0);depth.fill(-Infinity);
      const a=depth.subarray(0,limit),b=depth.subarray(limit);
      if(depth.front){depth.front.fill(-Infinity);a.front=depth.front.subarray(0,limit);b.front=depth.front.subarray(limit)}
      paintRows(proj,pixels.subarray(0,limit*4),a,width,first,rowOffset,light);
      paintRows(proj,pixels.subarray(limit*4),b,width,height-first,rowOffset+first,light);
      return;
    }
    if(proj.view.stack)paintDisplayStack(proj,pixels,depth,width,height,rowOffset,light,extra);
    if(proj.view.dense){
      const paint=proj.view.facing?paintFacing:proj.view.dense.kind==='sheet'?paintSheet:paintOverlap;
      paint(proj,pixels,depth,width,height,rowOffset,light,extra);
    }
    return;
  }
  const {scale,tx,ty,view:{templates,batches,alpha}}=proj;
  const base=ty-rowOffset;
  const fromY=-base/scale,toY=(height-base)/scale,fromX=-tx/scale,toX=(width-tx)/scale;
  for(const batch of batches){
    if(batch.lo>toY||batch.hi<fromY)continue;
    const {p,ids,bits,used}=batch;
    for(let i=0,j=0;i<used;i++,j+=3){
      const s=templates[ids[i]];
      if(!s.opaque.length)continue;
      const y=p[j+1],x=p[j];
      if(y+s.minY>toY||y+s.maxY<fromY||x+s.minX>toX||x+s.maxX<fromX)continue;
      rasterize(s.opaque,scale,tx+x*scale,base+y*scale,p[j+2],bits[i],pixels,depth,width,height,light,false);
    }
  }
  for(let a=0;a<alpha.length;a++){
    const k=alpha[a],batch=batches[k>>>14],i=k&16383,j=i*3,s=templates[batch.ids[i]];
    const y=batch.p[j+1],x=batch.p[j];
    if(y+s.minY>toY||y+s.maxY<fromY||x+s.minX>toX||x+s.maxX<fromX)continue;
    rasterize(s.trans,scale,tx+x*scale,base+y*scale,batch.p[j+2],batch.bits[i],pixels,depth,width,height,light,true);
  }
}
// Tile in rows so even high-resolution exports use a bounded working buffer.
function paintView(ctx,scene,opts,angle,startX,w,h,ss,viewIndex){
  if(scene.column)return paintColumnView(ctx,scene,opts,startX,w,h,ss,viewIndex);
  const width=w*ss,height=h*ss,proj=projectScene(scene,opts,angle,width,height,viewIndex);
  const stride=Math.min(h,Math.max(64,Math.floor(3200000/width/ss)));
  const aux=newCanvas(width,stride*ss),ac=aux.getContext('2d',{alpha:true});
  const layer=ac.createImageData(width,stride*ss),zbuf=new Float32Array(width*stride*ss);
  if(opts._guides&&(proj.view.stack||proj.view.dense||proj.view.templates.some?.(s=>s.trans?.length)))zbuf.front=new Float32Array(zbuf.length);
  for(let row=0;row<h;row+=stride){
    const rows=Math.min(stride,h-row);
    zbuf.fill(-Infinity);zbuf.front?.fill(-Infinity);layer.data.fill(0);
    paintRows(proj,layer.data,zbuf,width,rows*ss,row*ss,opts.light);
    const g=opts._guides?.[viewIndex];
    if(g){
      const cols=Math.ceil(w/4),depth=new Float32Array(cols*Math.ceil(rows/4)),half=Math.floor(ss/2);
      for(let y=0,n=0;y<rows;y+=4)for(let x=0;x<w;x+=4){
        const j=(y*ss+half)*width+(x*ss+half);
        const z=zbuf.front?Math.max(zbuf[j],zbuf.front[j]):zbuf[j];
        depth[n++]=Number.isFinite(z)?z:layer.data[j*4+3]?0:-Infinity;
      }
      g.ss=ss;g.sections.push({row,rows,cols,depth});
    }
    ac.putImageData(layer,0,0);
    ctx.drawImage(aux,0,0,width,rows*ss,startX,row,w,rows);
    if(scene.progress)scene.progress(Math.floor((viewIndex+(row+rows)/h)*(opts.dual?50:100)));
  }
  aux.width=aux.height=1;
  return proj.ratio;
}
const mcVersions={
  1343:'1.12.2',1519:'1.13',1628:'1.13.1',1631:'1.13.2',1952:'1.14',1976:'1.14.4',2225:'1.15',2230:'1.15.2',
  2566:'1.16',2567:'1.16.1',2578:'1.16.2',2580:'1.16.3',2584:'1.16.4',2586:'1.16.5',2724:'1.17',2730:'1.17.1',
  2860:'1.18',2865:'1.18.1',2975:'1.18.2',3105:'1.19',3117:'1.19.1',3120:'1.19.2',3218:'1.19.3',3337:'1.19.4',
  3463:'1.20',3465:'1.20.1',3578:'1.20.2',3698:'1.20.3',3700:'1.20.4',3837:'1.20.5',3839:'1.20.6',
  3953:'1.21',3955:'1.21.1',4080:'1.21.2',4082:'1.21.3',4189:'1.21.4',4325:'1.21.5',4435:'1.21.6',
  4438:'1.21.7',4440:'1.21.8',4554:'1.21.9',4556:'1.21.10',4671:'1.21.11',
  4786:'26.1',4788:'26.1.1',4790:'26.1.2',4903:'26.2',5023:'26.3',5136:'26.4',5141:'26.4.1'
};
function timeText(ts){
  const d=new Date(ts);
  if(!ts||!Number.isFinite(d.getTime()))return '—';
  const two=n=>String(n).padStart(2,'0');
  return [d.getFullYear(),two(d.getMonth()+1),two(d.getDate())].join('-')+' '+[d.getHours(),d.getMinutes(),d.getSeconds()].map(two).join(':');
}
function dimensions(opts,width){
  if(usesStage(opts)&&opts.frameRatio>0){
    const full=Math.max(2,Math.round(width/opts.frameRatio));
    const footer=opts.frameRatio>=1.3 ? Math.min(width*.067,full*.12) : Math.min(width*.123,full*.16);
    return [width,full,opts.info?full-Math.round(footer):full];
  }
  const top=opts.dual?Math.round(width/2):width;
  const full=top+(opts.info?Math.round(width*(opts.serial.trim() ? .21435 : .1858)):0);
  return [width,full,top];
}
function usesStage(opts){
  return Boolean(opts.dual?opts.dualWide:opts.singleWide);
}
function displayCaption(opts){
  return opts.displays===false||opts.displayType||opts.region>=0||opts.cut!=null?'展示实体总数':'方块展示实体';
}
function displaySummary(opts,data){
  const blocks=data.displayCount||0,texts=data.textCount||0;
  const fmt=n=>n.toLocaleString('en-US');
  if(blocks&&texts)return {label:'展示总数（方块 / 文字）',value:fmt(blocks)+' / '+fmt(texts)};
  if(texts)return {label:'文字展示总数',value:fmt(texts)};
  return blocks?{label:displayCaption(opts),value:fmt(blocks)}:null;
}
function drawStrip(ctx,opts,data,w,top){
  const info=displaySummary(opts,data);
  const h=ctx.canvas.height-top,wide=opts.frameRatio>=1.3;
  const font=h*(wide?.183:.147),family='Arial, "Microsoft YaHei", "PingFang SC", sans-serif';
  const title=opts.title.trim()||data.name,serial=opts.serial.trim(),author=opts.author.trim()||'—';
  const volume=data.totalBlocks+' / '+data.volume,size=data.size.join(' × ');
  const game=(opts.game.trim()||'未知')+'（数据版本 '+(data.dataVersion||'—')+'）';
  ctx.fillStyle='#fff';ctx.fillRect(0,top,w,h);
  ctx.save();ctx.textBaseline='middle';
  function field(label,value,x,end,y,headline=false){
    const left=w*x,max=w*end,cy=top+y*h;
    ctx.fillStyle='#535e68';ctx.font='500 '+font+'px '+family;
    const lw=Math.min(ctx.measureText(label).width,(max-left)*.5);
    if(label)ctx.fillText(label,left,cy,lw);
    const start=left+lw+(label?font*.63:0);
    ctx.fillStyle='#20252d';ctx.font='bold '+font*(headline?1.32:1.04)+'px '+family;
    ctx.fillText(String(value),start,cy,Math.max(1,max-start));
  }
  if(wide&&volume.length>20&&!serial&&!info){
    // Give trillion-cell counts their own space instead of squeezing both
    // values into the width reserved for a small schematic.
    field('',title,.024,.635,.335,true);
    field('方块数 / 体积',volume,.66,.976,.335);
    field('保存者游戏 ID',author,.024,.202,.718);
    field('尺寸',size,.22,.385,.718);
    field('游戏版本',game,.403,.617,.718);
    field('Litematic 版本',data.version,.635,.754,.718);
    field('创建时间',timeText(data.created),.772,.976,.718);
  }else if(wide){
    const end=serial?.635:.77;
    field('',title,.024,info?end-.195:end,.335,true);
    if(info)field(info.label,info.value,end-.175,end,.335);
    field('保存者游戏 ID',author,serial?.66:.795,serial?.842:.976,.335);
    if(serial)field('投影编号',serial,.863,.976,.335);
    field('方块数 / 体积',volume,.024,.21,.718);
    field('尺寸',size,.23,.378,.718);
    field('游戏版本',game,.398,.636,.718);
    field('Litematic 版本',data.version,.656,.78,.718);
    field('创建时间',timeText(data.created),.8,.976,.718);
  }else{
    const end=serial?.77:.975;
    field('',title,.025,info?end-.32:end,.221,true);
    if(info)field(info.label,info.value,end-.295,end,.221);
    if(serial)field('投影编号',serial,.796,.975,.221);
    field('保存者游戏 ID',author,.025,.31,.523);
    field('方块数 / 体积',volume,.34,.632,.523);
    field('尺寸',size,.663,.975,.523);
    field('创建时间',timeText(data.created),.025,.31,.79);
    field('游戏版本',game,.34,.72,.79);
    field('Litematic 版本',data.version,.755,.975,.79);
  }
  ctx.restore();
}
function drawInfo(ctx,opts,data,width,top){
  if(usesStage(opts)&&opts.frameRatio>0)return drawStrip(ctx,opts,data,width,top);
  const info=displaySummary(opts,data);
  const W=width,fs=W*.0165,step=W*.0284,left=W*.036,right=W*.504;
  ctx.fillStyle='#ffffff';ctx.fillRect(0,top,width,ctx.canvas.height-top);
  ctx.fillStyle='#20252d';ctx.textBaseline='alphabetic';
  function row(label,value,x,y,max,startX){
    const yy=top+W*.0533+y*step;
    ctx.font='bold '+fs+'px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(label+'：',x,yy);
    const start=Math.max(x+ctx.measureText(label+'：').width+W*.003,W*startX);
    ctx.font='bold '+(fs*1.04)+'px Arial, "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(String(value||'—'),start,yy,Math.max(1,max-start));
  }
  const end=W-left;
  row('投影名称',opts.title.trim()||data.name,left,0,end,.126);
  row('保存者游戏 ID',opts.author.trim()||'—',left,1,right-left*.5,.172);
  row('创建时间',timeText(data.created),right,1,end,.595);
  row('方块数 / 体积',data.totalBlocks+' / '+data.volume,left,2,right-left*.5,.172);
  row('尺寸',data.size.join(' × '),right,2,end,.595);
  row('Litematic 版本',String(data.version),left,3,right-left*.5,.172);
  row('游戏版本',(opts.game.trim()||'未知')+'（数据版本 '+(data.dataVersion||'—')+'）',right,3,end,.595);
  if(opts.serial.trim())row('投影编号',opts.serial.trim(),left,4,info?right-left*.5:end,.126);
  if(info)row(info.label,info.value,opts.serial.trim()?right:left,4,end,opts.serial.trim()?.595:.172);
}
function paintPoster(canvas,scene,opts,data,width,ss=1){
  const [w,h,top]=dimensions(opts,width);
  // Never reuse provisional depth order for the deliverable.
  if(scene.tiles&&scene.instances>3e6)scene={...scene,preciseOrder:true,views:[]};
  if(canvas.width!==w)canvas.width=w;
  if(canvas.height!==h)canvas.height=h;
  const ctx=canvas.getContext('2d');
  ctx.clearRect(0,0,w,h);
  if(opts.bg!=='transparent'){ctx.fillStyle=opts.bg;ctx.fillRect(0,0,w,top)}
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='low';
  const slice=opts.dual?w/2:w;
  paintView(ctx,scene,opts,opts.yaw,0,slice,top,ss,0);
  if(opts.dual)paintView(ctx,scene,opts,opts.yaw+180,slice,slice,top,ss,1);
  if(opts.info)drawInfo(ctx,opts,data,w,top);
  return canvas;
}
