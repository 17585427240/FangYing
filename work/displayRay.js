'use strict';
// Standard translucent blocks can be in front of, behind, or inside an
// entity stack. Retain only those fragments, never the high-depth panes.
function displayOverlays(length){
  const heads=new Uint32Array(length);
  const out={heads,next:new Uint32Array(4096),z:new Float32Array(4096),rgba:new Uint32Array(4096)};
  let used=0;
  const byte=v=>Math.min(255,Math.max(0,Math.round(v)));
  out.put=(pixel,depth,r,g,b,a)=>{
    if(++used===out.next.length){
      if(used>=4194304)throw Object.assign(Error('普通透明方块的叠加过多，请减小导出尺寸。'),{overlayLimit:true});
      for(const k of ['next','z','rgba']){
        const previous=out[k];out[k]=new previous.constructor(used*2);out[k].set(previous);
      }
    }
    const {next,z,rgba}=out;
    let p=heads[pixel],last=0;
    while(p&&z[p]>depth){last=p;p=next[p]}
    next[used]=p;z[used]=depth;rgba[used]=byte(r)|(byte(g)<<8)|(byte(b)<<16)|(a<<24);
    if(last)next[last]=used;else heads[pixel]=used;
  };
  return out;
}

// Trace the per-pixel orthographic ray from the camera to the nearest
// solid block. A subtree miss follows its escape link in constant space.
// A residual transmission below 1/100000 cannot affect an 8-bit channel
// by more than 0.003 before rounding.
function paintDisplayStack(proj,pixels,depth,width,height,rowOffset,light,extra){
  const {scale,tx,ty,view:{stack,rx,rz,dx,dy,dz,nx,ny,nz}}=proj;
  const {nodes:a,words,texels,axis,shift,mask}=stack;
  const ix=Math.abs(nx)<1e-8?1e25:1/nx,iy=Math.abs(ny)<1e-8?1e25:1/ny,iz=Math.abs(nz)<1e-8?1e25:1/nz;
  const reverse=[nx,ny,nz][axis]>0?1:0,link=reverse?7:3;
  const filter=a[1]>0&&a[1]*scale<.125&&Math.abs([nx,ny,nz][axis])<1e-8;
  const lightX=.77*light,lightY=(ny>0?1.02:.54)*light,lightZ=.875*light;
  for(let y=0,i=0;y<height;y++){
    const v=(y+rowOffset+.5-ty)/scale;
    for(let x=0;x<width;x++,i++){
      const u=(x+.5-tx)/scale;
      let px=u*rx+v*dx,py=v*dy,pz=u*rz+v*dz;
      if(filter){
        const c=axis===0?px:axis===1?py:pz;
        if(c>=a[0]&&c<a[4]){
          const center=a[0]+Math.floor((c-a[0])/a[1])*a[1]+a[2]*.5;
          if(axis===0)px=center;else if(axis===1)py=center;else pz=center;
        }
      }
      const stop=depth[i];
      let node=1,remain=1,r=0,g=0,b=0,other=extra?extra.heads[i]:0;
      while(node){
        const j=node*8;
        const x0=a[j],y0=a[j+1],z0=a[j+2],x1=a[j+4],y1=a[j+5],z1=a[j+6];
        const hx=(ix<0?x0-px:x1-px)*ix,hy=(iy<0?y0-py:y1-py)*iy,hz=(iz<0?z0-pz:z1-pz)*iz;
        const near=Math.min(hx,hy,hz);
        if(near<stop||(ix<0?x1-px:x0-px)*ix>near||(iy<0?y1-py:y0-py)*iy>near||(iz<0?z1-pz:z0-pz)*iz>near){
          node=words[j+link]&mask;continue;
        }
        const slot=words[j+3]>>>shift;
        if(!slot){node=node*2+reverse;continue}
        if(depth.front&&near>depth.front[i])depth.front[i]=near;
        while(other&&extra.z[other]>=near){
          const t=extra.rgba[other],w=remain*(t>>>24)/255;
          r+=(t&255)*w;g+=((t>>>8)&255)*w;b+=((t>>>16)&255)*w;
          remain-=w;other=extra.next[other];
        }
        let s,t,exposure;
        if(near===hx){
          const z=(pz+nz*near-z0)/Math.max(1e-12,z1-z0);
          s=nx>0?1-z:z;t=1-(py+ny*near-y0)/Math.max(1e-12,y1-y0);exposure=lightX;
        }else if(near===hy){
          s=(px+nx*near-x0)/Math.max(1e-12,x1-x0);
          const z=(pz+nz*near-z0)/Math.max(1e-12,z1-z0);
          t=ny>0?z:1-z;exposure=lightY;
        }else{
          const q=(px+nx*near-x0)/Math.max(1e-12,x1-x0);
          s=nz>0?q:1-q;t=1-(py+ny*near-y0)/Math.max(1e-12,y1-y0);exposure=lightZ;
        }
        const sx=Math.max(0,Math.min(15,s*16|0)),sy=Math.max(0,Math.min(15,t*16|0));
        const cell=filter?(axis===0||axis===2&&near===hx?256+sy:272+sx):sx+16*sy;
        const col=texels[(slot-1)*288+cell],w=remain*(col>>>24)/255;
        r+=Math.min(255,(col&255)*exposure)*w;
        g+=Math.min(255,((col>>>8)&255)*exposure)*w;
        b+=Math.min(255,((col>>>16)&255)*exposure)*w;
        remain-=w;
        if(remain<.00001)break;
        node=words[j+link]&mask;
      }
      while(other&&remain>=.00001){
        const t=extra.rgba[other],w=remain*(t>>>24)/255;
        r+=(t&255)*w;g+=((t>>>8)&255)*w;b+=((t>>>16)&255)*w;
        remain-=w;other=extra.next[other];
      }
      if(remain===1)continue;
      const k=i*4,w=remain*pixels[k+3]/255,alpha=1-remain+w;
      pixels[k]=(r+pixels[k]*w)/alpha;pixels[k+1]=(g+pixels[k+1]*w)/alpha;
      pixels[k+2]=(b+pixels[k+2]*w)/alpha;pixels[k+3]=alpha*255;
    }
  }
}
