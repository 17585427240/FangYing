// While the camera moves on a CPU-only system, reuse a tiny depth image of
// each unique block. Regenerate it for the current view, never for each copy.
'use strict';
// Keep the on-screen canvas at the still frame's exact backing resolution.
// A small model only needs a small offscreen rectangle. Match the 2x2 HD
// sample grid there instead of spending the budget on empty margins.
function motionPlan(layout,opts,model,hardware){
  const {width,top,fit}=layout,cols=opts.dual?2:1,sw=width/cols;
  const fraction=opts.pivots?.some(Boolean)?1:Math.min(1,opts.zoom*fit);
  const w=Math.min(sw,Math.ceil(sw*fraction)+4),h=Math.min(top,Math.ceil(top*fraction)+4);
  const tiny=model.faceCount<14000;
  const pixels=hardware?(opts.boost?.motion*1e6||2600000):tiny?900000:model.instances>150000?420000:670000;
  const side=hardware?(opts.boost?6144:4096):tiny?1500:1152;
  const samples=Math.min(hardware||tiny?2:1.5,side/(w*cols),side/h,Math.sqrt(pixels/(w*h*cols)));
  const rw=Math.max(1,Math.floor(w*samples)),rh=Math.max(1,Math.floor(h*samples));
  const rects=[],pan=[];
  for(let i=0;i<cols;i++){
    const x=sw*(.5+opts.pan[i][0]),y=top*(.5+opts.pan[i][1]);
    const left=clamp(Math.round(x-w*.5),0,sw-w);
    const start=clamp(Math.round(y-h*.5),0,top-h);
    rects.push([i*sw+left,start]);
    pan.push([(x-left-w*.5)/sw,(y-start-h*.5)/top]);
  }
  const present=(ctx,source)=>{
    for(let i=0;i<cols;i++){
      const [x,y]=rects[i];
      ctx.drawImage(source,i*rw,0,rw,rh,x,y,w,h);
    }
  };
  const spec={...opts,pan,visibleArea:[sw/w,top/h],present};
  return {opts:spec,width:rw*cols,top:rh};
}
function draftCamera(data,angle,pitch,view){
  const cameras=data.cameras||(data.cameras=[]);
  let cam=cameras[view];
  if(cam&&cam.pitch===pitch&&cam.angle===angle)return cam;
  const geo=viewGeometry({kinds:data.kinds,batches:[],mid:data.mid,preview:true},angle,pitch,0);
  const yaw=angle*Math.PI/180,el=pitch*Math.PI/180;
  const s=Math.sin(yaw),c=Math.cos(yaw),h=Math.sin(el),k=Math.cos(el);
  const rx=-c,rz=s,dx=-s*h,dy=-k,dz=-c*h,nx=-s*k,ny=h,nz=-c*k;
  const [cx,cy,cz]=data.mid;
  const buffers=cam?.buffers||[],groups=[];
  let blockCount=0,entityCount=0,textCount=0;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(let bi=0;bi<data.batches.length;bi++){
    const b=data.batches[bi],xyz=b.xyz,ids=b.ids;
    const p=buffers[bi]||(buffers[bi]=new Float32Array(b.used*3));
    const group={b,p,loX:Infinity,hiX:-Infinity,loY:Infinity,hiY:-Infinity};
    for(let i=0,j=0;i<b.used;i++,j+=3){
      const x=xyz[j]-cx,y=xyz[j+1]-cy,z=xyz[j+2]-cz;
      const u=p[j]=x*rx+z*rz,v=p[j+1]=x*dx+y*dy+z*dz;
      p[j+2]=x*nx+y*ny+z*nz;
      const t=geo.templates[ids[i]];
      group.loX=Math.min(group.loX,u+t.minX);group.hiX=Math.max(group.hiX,u+t.maxX);
      group.loY=Math.min(group.loY,v+t.minY);group.hiY=Math.max(group.hiY,v+t.maxY);
    }
    if(b.entity){entityCount+=b.used+(b.extra||0);textCount+=b.textCount||0}else blockCount+=b.used;
    groups.push(group);
    left=Math.min(left,group.loX);right=Math.max(right,group.hiX);
    top=Math.min(top,group.loY);bottom=Math.max(bottom,group.hiY);
  }
  return cameras[view]={buffers,groups,angle,pitch,rx,rz,dx,dy,dz,templates:geo.templates,left,right,top,bottom,blockCount,entityCount,textCount,stamps:cam?.stamps||[],grow:data.grow||1};
}
function draftBounds(cam,cut){
  if(cut==null)return cam;
  if(cam.slice?.cut===cut)return cam.slice;
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity,blockCount=0,entityCount=0,textCount=0;
  for(const group of cam.groups){
    const {b,p}=group;
    if(b.lo>=cut+1)continue;
    if(b.hi<cut+1){
      left=Math.min(left,group.loX);right=Math.max(right,group.hiX);
      top=Math.min(top,group.loY);bottom=Math.max(bottom,group.hiY);
      if(b.entity){entityCount+=b.used+(b.extra||0);textCount+=b.textCount||0}else blockCount+=b.used;
    }else{
      let n=0;
      for(let i=0,j=0;i<b.used;i++,j+=3){
        if(b.xyz[j+1]>=cut+1)continue;
        if(b.texts?.[i]){n+=b.texts[i]-1;textCount+=b.texts[i]}
        const t=cam.templates[b.ids[i]];
        left=Math.min(left,p[j]+t.minX);right=Math.max(right,p[j]+t.maxX);
        top=Math.min(top,p[j+1]+t.minY);bottom=Math.max(bottom,p[j+1]+t.maxY);n++;
      }
      if(b.entity)entityCount+=n;else blockCount+=n;
    }
  }
  return cam.slice={cut,left,right,top,bottom,blockCount,entityCount,textCount};
}
function makeStamp(cam,id,scale,light){
  const shape=cam.templates[id];
  if(!Number.isFinite(shape.minX))return null;
  let st=cam.stamps[id];
  if(st&&st.shape===shape&&st.scale===scale&&st.light===light)return st;
  const a=(shape.maxX-shape.minX)*scale*cam.grow,b=(shape.maxY-shape.minY)*scale*cam.grow;
  const w=Math.max(1,Math.ceil(a+.24)),h=Math.max(1,Math.ceil(b+.24)),n=w*h;
  if(!st||st.rgba.length<n*4){
    const rgba=new Uint8ClampedArray(n*4);
    st=cam.stamps[id]={rgba,ink:new Uint32Array(rgba.buffer),depth:new Float32Array(n)};
  }
  st.ink.fill(0,0,n);st.depth.fill(-Infinity,0,n);
  const midX=(shape.minX+shape.maxX)*.5,midY=(shape.minY+shape.maxY)*.5;
  const grow=scale*cam.grow+Math.min(.68,.27*scale),tx=w*.5-midX*grow,ty=h*.5-midY*grow;
  rasterize(shape.opaque,grow,tx,ty,0,0,st.rgba,st.depth,w,h,light,false);
  if(shape.trans.length){
    rasterize(shape.trans,grow,tx,ty,0,0,st.rgba,st.depth,w,h,light,true);
    for(let i=0;i<n;i++)if(st.ink[i]&&st.depth[i]===-Infinity)st.depth[i]=shape.trans[0].sort;
  }
  st.shape=shape;st.w=w;st.h=h;st.scale=scale;st.light=light;
  st.left=midX*scale-w*.5;st.top=midY*scale-h*.5;
  return st;
}
function fastBuffer(w,h){
  let buf=fastBuffer.last;
  if(!buf||buf.image.width!==w||buf.image.height!==h){
    const image=new ImageData(w,h);
    buf=fastBuffer.last={image,ink:new Uint32Array(image.data.buffer),depth:new Float32Array(w*h)};
  }
  buf.ink.fill(0);buf.depth.fill(-Infinity);
  return buf;
}
function draftView(ctx,data,opts,view,start,w,h){
  const cam=draftCamera(data,opts.yaw+180*view,opts.pitch,view);
  const dims=draftBounds(cam,topSection(opts)?opts.cut:null),{left,right,top,bottom}=dims;
  if(!Number.isFinite(left))return dims;
  const vw=Math.round(w*(opts.visibleArea?.[0]||1)),vh=Math.round(h*(opts.visibleArea?.[1]||1));
  const orbit=orbitPlacement(opts,view,cam,data.mid,vw,vh);
  const scale=orbit?.scale??Math.min(vw/Math.max(.01,right-left),vh/Math.max(.01,bottom-top))*(usesStage(opts)?.965:.9)*opts.zoom;
  const pan=opts.pan[view]||[0,0];
  const tx=w*.5+vw*pan[0]-(orbit?.u??(left+right)*.5)*scale,ty=h*.5+vh*pan[1]-(orbit?.v??(top+bottom)*.5)*scale;
  const {image,ink,depth}=fastBuffer(w,h);
  const clip=opts.cut==null||!topSection(opts)?Infinity:opts.cut+1,light=opts.light;
  const stamps=Array(cam.templates.length);
  let totalPixels=0;
  for(const {p,b} of cam.groups){
    if(b.lo>=clip)continue;
    const partial=b.hi>=clip;
    for(let i=0,j=0;i<b.used;i++,j+=3){
      if(partial&&b.xyz[j+1]>=clip)continue;
      const id=b.ids[i],x=p[j]*scale+tx,y=p[j+1]*scale+ty;
      if(x< -scale*3||x>w+scale*3||y< -scale*3||y>h+scale*3){
        const t=cam.templates[id];
        const extended=(data.textCount&&t.trans[0]?.f.textDisplay)||t.opaque[0]?.f.billboard||t.trans[0]?.f.billboard;
        if(!extended||x+t.maxX*scale<0||x+t.minX*scale>w||y+t.maxY*scale<0||y+t.minY*scale>h)continue;
      }
      let st=stamps[id];
      if(st===undefined){
        const t=cam.templates[id];
        if(!Number.isFinite(t.minX)){stamps[id]=null;continue}
        totalPixels+=(1+scale*(t.maxX-t.minX))*(1+scale*(t.maxY-t.minY));
        if(totalPixels>3500000||scale>85){
          cam.stamps.length=0;
          return false;
        }
        st=stamps[id]=makeStamp(cam,id,scale,light);
      }
      if(!st)continue;
      const x0=Math.round(x+st.left),y0=Math.round(y+st.top),z=p[j+2];
      const xMin=Math.max(0,-x0),xMax=Math.min(st.w,w-x0),yMax=Math.min(st.h,h-y0);
      const colors=st.ink,zs=st.depth;
      for(let v=Math.max(0,-y0);v<yMax;v++){
        let src=v*st.w+xMin,dst=(y0+v)*w+x0+xMin;
        for(let u=xMin;u<xMax;u++,src++,dst++){
          const col=colors[src];if(!col)continue;
          const d=z+zs[src];if(d<depth[dst])continue;
          depth[dst]=d;ink[dst]=col;
        }
      }
    }
  }
  ctx.putImageData(image,start,0);
  return dims;
}
function overviewCamera(level,opts,view,w,h){
  const yaw=(opts.yaw+180*view)*Math.PI/180,pitch=opts.pitch*Math.PI/180;
  const s=Math.sin(yaw),c=Math.cos(yaw),a=Math.sin(pitch),b=Math.cos(pitch);
  const rx=-c,rz=s,dx=-s*a,dy=-b,dz=-c*a,nx=-s*b,ny=a,nz=-c*b;
  const clip=opts.cut==null||!topSection(opts)?Infinity:Math.floor((opts.cut-level.oy)/level.step);
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  // Grid coordinates refer to voxel centres, as in the GPU shader.
  const ext=level.outline;
  for(let i=0;i<ext.length;i++){
    const n=ext[i],x=n&1023,y=n>>>20,z=(n>>>10)&1023;
    if(y>clip)continue;
    const u=rx*x+rz*z,v=dx*x+dy*y+dz*z;
    x0=Math.min(x0,u);x1=Math.max(x1,u);
    y0=Math.min(y0,v);y1=Math.max(y1,v);
  }
  if(!Number.isFinite(x0))return null;
  const spanX=Math.abs(rx)+Math.abs(rz),spanY=Math.abs(dx)+Math.abs(dy)+Math.abs(dz);
  const vw=Math.round(w*(opts.visibleArea?.[0]||1)),vh=Math.round(h*(opts.visibleArea?.[1]||1));
  const half=level.step*.5;
  const orbit=orbitPlacement(opts,view,{rx,rz,dx,dy,dz},[level.ox+half,level.oy+half,level.oz+half],vw,vh,level.step);
  const scale=orbit?.scale??Math.min(vw/(x1-x0+spanX),vh/(y1-y0+spanY))*(usesStage(opts)?.965:.9)*opts.zoom;
  const pan=opts.pan[view],tx=w*.5+vw*pan[0]-(orbit?.u??.5*(x0+x1))*scale,ty=h*.5+vh*pan[1]-(orbit?.v??.5*(y0+y1))*scale;
  return {rx,rz,dx,dy,dz,nx,ny,nz,clip,scale,tx,ty,spanX,spanY};
}
// Software fallback for machines without a hardware WebGL context. Project
// a bounded voxel shell through a depth buffer; the worker handles details.
function overviewDraft(ctx,level,opts,view,start,w,h){
  const camera=overviewCamera(level,opts,view,w,h);
  if(!camera){ctx.clearRect(start,0,w,h);return}
  const {rx,rz,dx,dy,dz,nx,ny,nz,scale,tx,ty,clip,spanX,spanY}=camera;
  const {image,ink,depth}=fastBuffer(w,h);
  const sx=rx*scale,sz=rz*scale,vx=dx*scale,vy=dy*scale,vz=dz*scale;
  const halfX=spanX*scale*.5,halfY=spanY*scale*.5;
  const light=opts.light*(.78+.24*Math.abs(ny)),points=level.points;
  for(let i=0;i<points.length;i+=2){
    const code=points[i],x=code&1023,y=code>>>20,z=(code>>>10)&1023;
    if(y>clip)continue;
    const u=tx+sx*x+sz*z,v=ty+vx*x+vy*y+vz*z;
    const x0=Math.max(0,Math.round(u-halfX)),x1=Math.min(w,Math.round(u+halfX));
    if(x0>=x1)continue;
    const y0=Math.max(0,Math.round(v-halfY)),y1=Math.min(h,Math.round(v+halfY));
    if(y0>=y1)continue;
    const d=nx*x+ny*y+nz*z,p=points[i+1];
    const rgb=0xff000000|Math.min(255,(p&255)*light)|(Math.min(255,(p>>>8&255)*light)<<8)|(Math.min(255,(p>>>16&255)*light)<<16);
    for(let j=y0;j<y1;j++){
      let k=j*w+x0;
      for(let col=x0;col<x1;col++,k++)if(d>=depth[k]){depth[k]=d;ink[k]=rgb}
    }
  }
  ctx.putImageData(image,start,0);
}
function quickModel(canvas,scene,opts,w,h,forceDraft){
  const ctx=canvas.getContext('2d');
  const data=scene.motion;
  if(data?.column){
    const c=data.column,cols=opts.dual?2:1,sw=w/cols;
    c.trees??=[];
    for(let i=0;i<cols;i++){
      const m=prepareColumnRays(columnView(c,opts,i,sw,h)),img=ctx.createImageData(sw,h);
      m.mix=0;
      m.mean=[m.nx,m.ny,m.nz].map((n,j)=>{
        const color=c.tones[2*j+(n>0?1:0)],k=opts.light*[.77,n>0?1.02:.54,.875][j];
        const part=shift=>Math.min(255,Math.round((color>>>shift&255)*k))<<shift;
        return part(0)|part(8)|part(16)|0xff000000;
      });
      paintColumnPixels(c,m,img.data,0,h,1);ctx.putImageData(img,i*sw,0);
    }
    return {blockCount:scene.count,entityCount:0};
  }
  if(data?.overview){
    const slice=opts.dual?w/2:w;
    overviewDraft(ctx,data.overview.low,opts,0,0,slice,h);
    if(opts.dual)overviewDraft(ctx,data.overview.low,opts,1,slice,slice,h);
    return {blockCount:scene.count,entityCount:scene.entities};
  }
  if(data&&(forceDraft||scene.faceCount>14000)&&data.kinds.length<12000){
    const slice=opts.dual?w/2:w;
    const first=draftView(ctx,data,opts,0,0,slice,h);
    if(first&&(!opts.dual||draftView(ctx,data,opts,1,slice,slice,h)))return first;
  }
  ctx.clearRect(0,0,w,h);
  const width=opts.dual?w/2:w;
  const shown=scene.draft||(forceDraft&&topSection(opts)?sliceScene(fullScene,opts.cut):scene);
  paintView(ctx,shown,opts,opts.yaw,0,width,h,1,0);
  if(opts.dual)paintView(ctx,shown,opts,opts.yaw+180,width,width,h,1,1);
  return {blockCount:shown.count,entityCount:shown.entities,textCount:shown.textCount};
}
