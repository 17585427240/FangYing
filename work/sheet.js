'use strict';
// A flat mosaic often contains millions of separate, tightly tiled models.
// Each occupied cell points back to its entire source rectangle, so a 12x4
// area still has one texture stretched across it. No per-instance triangles.
function compileSheet({selection,lo,hi,count,base,unitX,unitY},planes){
  const list=Array.from(planes.values()).sort((a,b)=>a.z-b.z);
  for(let k=0;k<list.length;k++){
    list[k].index=k;
    if(k&&list[k-1].z+list[k-1].d>list[k].z)return null;
  }
  // A resampled image can have a different lattice spacing on each axis.
  // Saved position is double precision, size is float. Validate every edge
  // to 1/1000 of a cell before accepting the inferred lattice.
  const spanX=hi[0]-lo[0],spanY=hi[1]-lo[1];
  function rateFor(span,unit){
    const n=span/unit;
    if(Math.abs(n-Math.round(n))<.001)return Math.round(n)/span;
    return 2**Math.ceil(Math.log2(1/unit));
  }
  let rate=rateFor(spanX,unitX),rateY=rateFor(spanY,unitY);
  function fits(x,r){return Math.abs(x*r-Math.round(x*r))<.001}
  if(!selection.visit((x,y,z,w,h)=>{
    while(!fits(w,rate)||!fits(x-lo[0],rate)){
      rate*=2;if(rate*spanX>65535)return false;
    }
    while(!fits(h,rateY)||!fits(y-lo[1],rateY)){
      rateY*=2;if(rateY*spanY>65535)return false;
    }
  }))return null;
  const width=Math.round(spanX*rate),height=Math.round(spanY*rateY),size=width*height;
  if(!fits(spanX,rate)||!fits(spanY,rateY)||width>65535||height>65535||
     size*list.length>32*1024*1024||size*list.length<count)return null;
  const atlas=sheetAtlas(selection.states,base);
  if(!atlas)return null;
  const cells=new Uint32Array(size*list.length),rects=new Uint32Array((count+1)*3);
  let id=0;
  if(!selection.visit((x,y,z,w,h,d,slot)=>{
    x=Math.round((x-lo[0])*rate);y=Math.round((y-lo[1])*rateY);
    w=Math.round(w*rate);h=Math.round(h*rateY);
    if(w<=0||h<=0||x+w>width||y+h>height)return false;
    const start=planes.get(z).index*size+x+y*width;
    const j=3*(++id);
    rects[j]=x|(y<<16);rects[j+1]=w|(h<<16);rects[j+2]=slot;
    for(let r=0,p=start;r<h;r++,p+=width)for(let k=p;k<p+w;k++){
      if(cells[k])return false;
      cells[k]=id;
    }
  })||id!==count)return null;
  return {
    build(mid){
      const {low,high}=denseBounds(lo,hi,mid);
      const meta=new Float32Array(12+list.length*2),words=new Uint32Array(meta.buffer);
      meta.set(low);meta[3]=rate;meta.set(high,4);meta[10]=rateY;
      words.set([list.length,width,height],7);
      list.forEach(({z,d},i)=>{meta[12+2*i]=z-mid[2];meta[13+2*i]=z+d-mid[2]});
      return {kind:'sheet',count,low,high,meta,words,cells,rects,atlas,buffers:[meta,cells,rects,atlas]};
    },
    preview(draft){
      const faces=denseBoxModel(base).map(f=>{
        if(!f.n[2])return f;
        const t=sheetOverview(cells,rects,atlas,width,height,list.length,f.n[2]>0);
        return {...f,t,light:1,tint:[1,1,1],u:0,v:0,du:0,dv:1,eu:1,ev:0};
      });
      densePreviewBox(draft,lo,hi,faces);
    }
  };
}
// Canonical face coordinates are (z,y), (x,z), (x,y). Bake the model's UV
// rotation, tint and per-face shade. All 6 sides retain the original 16x16
// detail. Smaller levels are alpha-weighted to prevent sparkling on zoom.
function sheetAtlas(states,base){
  const atlas=new Uint32Array(states.length*6*341);
  const byte=x=>Math.min(255,Math.max(0,Math.round(x)));
  for(let slot=0;slot<states.length;slot++){
    const {faces}=base(states[slot]);
    if(faces.length!==6)return null;
    let mask=0;
    for(const f of faces){
      const {n,o,a,b,u,v,du,dv,eu,ev,t,tint,light}=f;
      const axis=n.findIndex(x=>Math.abs(x)===1);
      if(axis<0||!f.p.every(p=>p.every(x=>x===0||x===1))||t.w!==16||t.h!==16)return null;
      const side=axis*2+(n[axis]>0?1:0),start=(slot*6+side)*341;
      mask|=1<<side;
      const i=axis===0?2:0,j=axis===1?2:1;
      for(let y=0,k=start;y<16;y++)for(let x=0;x<16;x++,k++){
        const dx=(x+.5)/16-o[i],dy=(y+.5)/16-o[j];
        const s=dx*a[i]+dy*a[j],r=dx*b[i]+dy*b[j];
        const tx=Math.max(0,Math.min(15,Math.floor(16*(u+s*du+r*eu))));
        const ty=Math.max(0,Math.min(15,Math.floor(16*(v+s*dv+r*ev))));
        const p=4*(tx+16*ty),src=t.rgba;
        atlas[k]=byte(src[p]*tint[0]*light)|(byte(src[p+1]*tint[1]*light)<<8)|
          (byte(src[p+2]*tint[2]*light)<<16)|(src[p+3]<<24);
      }
      for(let step=2,k=start+256;step<=16;step*=2){
        for(let y=0;y<16;y+=step)for(let x=0;x<16;x+=step,k++){
          let r=0,g=0,b=0,w=0;
          for(let j=0;j<step;j++)for(let i=0;i<step;i++){
            const c=atlas[start+(y+j)*16+x+i],alpha=c>>>24;
            r+=(c&255)*alpha;g+=((c>>>8)&255)*alpha;b+=((c>>>16)&255)*alpha;w+=alpha;
          }
          if(w)atlas[k]=byte(r/w)|(byte(g/w)<<8)|(byte(b/w)<<16)|(byte(w/(step*step))<<24);
        }
      }
    }
    if(mask!==63)return null;
  }
  return atlas;
}
function sheetOverview(cells,rects,atlas,width,height,layers,front){
  const scale=Math.min(1,1024/width,1536/height),w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
  const rgba=new Uint8ClampedArray(4*w*h),area=width*height;
  let blend=false;
  for(let y=0,k=0;y<h;y++)for(let x=0;x<w;x++,k+=4){
    const sx=Math.floor((x+.5)*width/w),sy=height-1-Math.floor((y+.5)*height/h);
    const i=sy*width+(front?sx:width-1-sx);
    let r=0,g=0,b=0,a=0;
    for(let l=0;l<layers&&a<.99999;l++){
      const id=cells[(front?layers-l-1:l)*area+i];
      if(!id)continue;
      const col=atlas[(rects[id*3+2]*6+(front?5:4))*341+340];
      const wt=(1-a)*(col>>>24)/255;
      r+=wt*(col&255);g+=wt*((col>>>8)&255);b+=wt*((col>>>16)&255);a+=wt;
    }
    if(a){rgba[k]=r/a;rgba[k+1]=g/a;rgba[k+2]=b/a;rgba[k+3]=255*a}
    if(a<.99999)blend=true;
  }
  return {w,h,rgba,blend};
}

// March only within the thickness of the current plane, skipping to the far
// edge of each rectangle. A shallow ray can cross several neighbours, and
// a true edge-on view can enter the plane through an X or Y face.
function paintSheet(proj,pixels,depth,width,height,rowOffset,light,extra){
  const {scale,tx,ty,view:{dense,rx,rz,dx,dy,dz,nx,ny,nz}}=proj;
  const {cells,rects,meta:m,words,atlas}=dense;
  const rate=m[3],rateY=m[10],layers=words[7],w=words[8],h=words[9],size=w*h;
  const ix=Math.abs(nx)<1e-8?1e25:1/nx,iy=Math.abs(ny)<1e-8?1e25:1/ny,iz=Math.abs(nz)<1e-8?1e25:1/nz;
  for(let y=0,i=0;y<height;y++){
    const v=(y+rowOffset+.5-ty)/scale;
    for(let x=0;x<width;x++,i++){
      const u=(x+.5-tx)/scale;
      const px=rx*u+dx*v,py=dy*v,pz=rz*u+dz*v;
      const ax=(m[0]-px)*ix,bx=(m[4]-px)*ix,ay=(m[1]-py)*iy,by=(m[5]-py)*iy;
      const hx=Math.max(ax,bx),hy=Math.max(ay,by),entry=Math.min(hx,hy);
      const far=Math.max(depth[i],Math.min(ax,bx),Math.min(ay,by));
      let remain=1,r=0,g=0,b=0,other=extra?extra.heads[i]:0;
      for(let j=0;j<layers&&remain>=.00001&&entry>far;j++){
        const layer=iz>0?layers-1-j:j,z0=m[12+layer*2],z1=m[13+layer*2];
        const parallel=Math.abs(nz)<1e-8;
        // Integrate the fraction of a sample covered by a subpixel sheet.
        // Otherwise an exact side view can fall entirely between samples.
        const cover=parallel?Math.min(1,Math.min(.5,(z1-pz)*scale)-Math.max(-.5,(z0-pz)*scale)):1;
        if(cover<=0)continue;
        const reserved=Math.max(0,remain-cover);
        const az=parallel?-Infinity:(z0-pz)*iz,bz=parallel?Infinity:(z1-pz)*iz,hz=Math.max(az,bz);
        let near=Math.min(entry,hz);
        const end=Math.max(far,Math.min(az,bz));
        if(near<=end)continue;
        let face=near===hx?0:near===hy?1:2;
        let fx=(px+nx*near-m[0])*rate,fy=(py+ny*near-m[1])*rateY;
        let cx=Math.min(w-1,Math.max(0,ix>0?Math.ceil(fx)-1:Math.floor(fx)));
        let cy=Math.min(h-1,Math.max(0,iy>0?Math.ceil(fy)-1:Math.floor(fy)));
        for(let step=0;step<=w+h&&cx>=0&&cy>=0&&cx<w&&cy<h;step++){
          const id=cells[layer*size+cx+cy*w];
          let x0=cx,y0=cy,sw=1,sh=1;
          if(id){
            const k=id*3,o=rects[k],s=rects[k+1];
            x0=o&65535;y0=o>>>16;sw=s&65535;sh=s>>>16;
            const z=parallel&&cover<1?.5:(pz+nz*near-z0)/(z1-z0);
            const a=face===0?z:(fx-x0)/sw,bb=face===1?z:(fy-y0)/sh;
            const side=face*2+((face===0?ix:face===1?iy:iz)>0?1:0);
            const dim=face===2?Math.min(sw/rate,sh/rateY)*scale:(z1-z0)*scale;
            const span=dim>=12?16:dim>=6?8:dim>=3?4:dim>=1.5?2:1;
            const start=(6*rects[k+2]+side)*341+(1024-4*span*span)/3;
            const col=atlas[start+Math.min(span-1,Math.max(0,Math.floor(a*span)))+span*Math.min(span-1,Math.max(0,Math.floor(bb*span)))];
            if(depth.front&&(col>>>24)&&near>depth.front[i])depth.front[i]=near;
            while(other&&extra.z[other]>=near){
              const t=extra.rgba[other],wt=remain*(t>>>24)/255;
              r+=(t&255)*wt;g+=((t>>>8)&255)*wt;b+=((t>>>16)&255)*wt;
              remain-=wt;other=extra.next[other];
            }
            const wt=Math.max(0,remain-reserved)*(col>>>24)/255;
            r+=Math.min(255,(col&255)*light)*wt;g+=Math.min(255,((col>>>8)&255)*light)*wt;
            b+=Math.min(255,((col>>>16)&255)*light)*wt;remain-=wt;
            if(remain-reserved<.00001)break;
          }
          const edgeX=ix>0?x0:x0+sw,edgeY=iy>0?y0:y0+sh;
          const ex=Math.abs(nx)<1e-8?-Infinity:(m[0]+edgeX/rate-px)*ix;
          const ey=Math.abs(ny)<1e-8?-Infinity:(m[1]+edgeY/rateY-py)*iy;
          near=Math.max(ex,ey);
          if(near<=end)break;
          face=ex>=ey?0:1;
          fx=(px+nx*near-m[0])*rate;fy=(py+ny*near-m[1])*rateY;
          cx=ex>=ey?edgeX-(ix>0?1:0):Math.max(x0,Math.min(x0+sw-1,Math.floor(fx)));
          cy=ey>=ex?edgeY-(iy>0?1:0):Math.max(y0,Math.min(y0+sh-1,Math.floor(fy)));
        }
      }
      while(other&&remain>=.00001){
        const t=extra.rgba[other],wt=remain*(t>>>24)/255;
        r+=(t&255)*wt;g+=((t>>>8)&255)*wt;b+=((t>>>16)&255)*wt;
        remain-=wt;other=extra.next[other];
      }
      if(remain<1)densePixel(pixels,i,r,g,b,remain);
    }
  }
}
