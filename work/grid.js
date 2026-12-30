'use strict';
// Filled, tightly tiled regions of non-occluding cutout models. Expanding
// them into tens of billions of quads is wasteful even with face culling.
// Keep a lossless dictionary of 32^3 blocks and project the palette only.
const gridCache=new WeakMap();
function gridDictionary(parts,lo,span,indices){
  const kernel=voxelKernel(null);
  if(!kernel?.engine.bricks)return null;
  const tx=span[0]/32,tz=span[2]/32,total=tx*tz*(span[1]/32);
  if(total>4194304)return null;
  const tiles=new Uint32Array(total).fill(0xffffffff),blocks=[];
  const input=new Uint32Array(kernel.data.buffer,kernel.data.byteOffset,kernel.data.byteLength/4);
  const scratch=new Uint32Array(kernel.codePage.buffer,kernel.codePage.byteOffset,kernel.codePage.byteLength/4);
  for(const r of parts){
    const [sx,sy,sz]=r.size,[ox,oy,oz]=r.origin.map((v,i)=>(v-lo[i])/32);
    const ready=voxelDictionaries.get(r.states),codes=ready?.tiles||scratch,first=blocks.length;
    if(!ready&&prepareVoxel(kernel,{...r,sx,sy,sz},true)!==0)return null;
    const n=ready?ready.cells.length/32768:kernel.engine.bricks(sx,sy,sz,r.bits);
    if(n<1||n+first>3840)return null; // stay below the 128 MiB portable binding limit
    const stride=sx/32*r.bits,layer=stride*sz,bits=r.bits,mask=(1<<bits)-1,map=indices.get(r);
    const direct=ready&&r.filled.every(id=>map[id]===id);
    for(let k=0;k<n;k++){
      if(ready){
        const src=ready.cells.subarray(k*32768,(k+1)*32768);
        if(direct)blocks.push(src);
        else{
          const dst=new Uint8Array(32768);
          for(let i=0;i<32768;i++)dst[i]=map[src[i]];
          blocks.push(dst);
        }
        continue;
      }
      const values=new Uint8Array(32768);
      const start=kernel.firstSeen[k+1];
      let dest=0;
      for(let y=0;y<32;y++)for(let z=0;z<32;z++){
        const row=start+y*layer+z*stride;
        for(let bit=0;bit<bits*32;bit+=bits){
          const j=row+(bit>>5),shift=bit&31;
          let id=input[j]>>>shift;
          if(shift+bits>32)id|=input[j+1]<<(32-shift);
          values[dest++]=map[id&mask];
        }
      }
      blocks.push(values);
    }
    let j=0;
    for(let y=oy;y<oy+sy/32;y++)for(let z=oz;z<oz+sz/32;z++)for(let x=ox;x<ox+sx/32;x++){
      const t=(y*tz+z)*tx+x;
      if(tiles[t]!==0xffffffff)return null;
      tiles[t]=first+codes[j++];
    }
  }
  if(tiles.includes(0xffffffff))return null;
  const cells=new Uint8Array(blocks.length*32768);
  for(let i=0;i<blocks.length;i++)cells.set(blocks[i],i*32768);
  for(const r of parts)voxelDictionaries.delete(r.states);
  return {tiles,cells,tx,tz,lo,span,unique:blocks.length};
}
function gridCell(g,x,y,z){
  const i=g.tiles[((y>>>5)*g.tz+(z>>>5))*g.tx+(x>>>5)];
  return g.cells[(i<<15)|((y&31)<<10)|((z&31)<<5)|(x&31)];
}
// Account for partial bricks when clipping a coordinate range. Only
// identical full interiors share the per-model face total.
function gridFaces(g,counts,start,end){
  const cache=new Uint32Array(g.unique);
  let answer=0;
  for(let y=start[1]&~31;y<end[1];y+=32)for(let z=start[2]&~31;z<end[2];z+=32)for(let x=start[0]&~31;x<end[0];x+=32){
    const tile=g.tiles[((y>>>5)*g.tz+(z>>>5))*g.tx+(x>>>5)];
    const x0=Math.max(0,start[0]-x),y0=Math.max(0,start[1]-y),z0=Math.max(0,start[2]-z);
    const x1=Math.min(32,end[0]-x),y1=Math.min(32,end[1]-y),z1=Math.min(32,end[2]-z);
    const whole=(x1-x0)*(y1-y0)*(z1-z0)===32768;
    let sum=whole?cache[tile]:0;
    if(!sum){
      for(let a=y0;a<y1;a++)for(let b=z0;b<z1;b++){
        const i=(tile<<15)|(a<<10)|(b<<5);
        for(let j=i+x0;j<i+x1;j++)sum+=counts[g.cells[j]];
      }
      if(whole)cache[tile]=sum;
    }
    answer+=sum;
  }
  return answer;
}
function gridPreviewFace(g,start,size,tones,f){
  const a=f.n.findIndex(v=>Math.abs(v)===1),b=(a+1)%3,c=(a+2)%3;
  const w=Math.min(1024,size[b]),h=Math.min(1024,size[c]);
  const uvw=start.slice(),rgba=new Uint8ClampedArray(w*h*4),out=new Uint32Array(rgba.buffer);
  if(f.n[a]>0)uvw[a]+=size[a]-1;
  for(let y=0,i=0;y<h;y++){
    uvw[c]=start[c]+Math.floor((y+.5)*size[c]/h);
    for(let x=0;x<w;x++){
      uvw[b]=start[b]+Math.floor((x+.5)*size[b]/w);
      out[i++]=tones[gridCell(g,uvw[0],uvw[1],uvw[2])];
    }
  }
  return {...f,t:{w,h,rgba,blend:false},u:f.o[b],v:f.o[c],du:f.a[b],dv:f.a[c],eu:f.b[b],ev:f.b[c]};
}
function makeGridScene(lib,data,options,force=false){
  if(!data.packed?.length||!force&&data.blocks.length<2000000||data.entities?.length||data.displayCount)return null;
  const parts=data.packed.filter(r=>r.nonAir),defs=[],indices=new Map(),keys=new Map();
  if(!parts.length)return null;
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  let volume=0;
  for(const r of parts){
    if(!r.filled||r.tileMap.size||r.bits>8||r.size.some(v=>!v||v%32)||r.states.byteLength>96*1048576)return null;
    volume+=r.nonAir;
    for(let k=0;k<3;k++){
      lo[k]=Math.min(lo[k],r.origin[k]);hi[k]=Math.max(hi[k],r.origin[k]+r.size[k]);
    }
    const ids=new Uint8Array(r.palette.length);
    for(const id of r.filled.slice().sort((a,b)=>a-b)){
      const b=r.palette[id],key=b.name+'|'+JSON.stringify(b.props,Object.keys(b.props||{}).sort());
      if(!keys.has(key)){
        if(defs.length===256)return null;
        keys.set(key,defs.length);defs.push(b);
      }
      ids[id]=keys.get(key);
    }
    indices.set(r,ids);
  }
  const span=hi.map((v,i)=>v-lo[i]);
  if(span[0]*span[1]*span[2]!==volume||span.some(v=>v>32768)||
     parts.some(r=>r.origin.some((v,k)=>(v-lo[k])%32)))return null;
  const {base,skip,missing}=makeScene(lib,{compilerOnly:true},options);
  const models=[],tones=[],counts=[];
  let extra=0;
  for(const b of defs){
    if(skip.test(b.name))return null;
    const {solid,faces}=base(b);
    if(solid||!faces.length||faces.length>128)return null;
    for(const f of faces){
      if(f.t.blend)return null;
      for(const [x,y,z] of f.p){
        if(x< -1e-7||x>1.0000001||z< -1e-7||z>1.0000001||y< -1e-7||y>1.125)return null;
        if(y>1.0000001)extra=Math.max(extra,y-1);
      }
    }
    models.push(faces);tones.push(draftColor(faces));counts.push(faces.length);
  }
  const region=options.region>=0?parts.find(r=>r.region===options.region):null;
  if(options.region>=0&&!region)return null;
  const clip=sectionBox(options),min=region?region.origin:lo,max=region?min.map((v,i)=>v+region.size[i]):hi;
  const left=min.map((v,k)=>Math.max(v,clip['xyz'[k]+'0'])),right=max.map((v,k)=>Math.min(v,clip['xyz'[k]+'1']));
  const size=right.map((v,i)=>v-left[i]),start=left.map((v,i)=>v-lo[i]),end=right.map((v,i)=>v-lo[i]);
  if(size.some(v=>v<=0||!Number.isInteger(v)))return null;
  if(!gridCache.has(data))gridCache.set(data,gridDictionary(parts,lo,span,indices));
  const grid=gridCache.get(data);
  if(!grid)return null;
  const mid=left.map((v,k)=>v+size[k]/2),count=size[0]*size[1]*size[2];
  const faceCount=gridFaces(grid,counts,start,end);
  const info=new Uint32Array(grid.tiles.length+16);
  info.set([...size,...start,grid.tx,grid.tz]);
  new Float32Array(info.buffer)[8]=extra;
  info.set(grid.tiles,16);
  const buffers=[info,new Uint32Array(grid.cells.buffer),null,null];
  const {low,high}=denseBounds(left,right,mid);high[1]+=extra;
  const dense={kind:'grid',low,high,grid,models,start,size,extra,buffers};
  const draft={mid,kinds:[],batches:[],instances:0,faceCount:0,grow:1,grid:true};
  const faces=denseBoxModel(base).map(f=>gridPreviewFace(grid,start,size,tones,f));
  densePreviewBox(draft,left,right,faces);
  const bytes=info.byteLength+grid.cells.byteLength;
  const facts={mid,count,instances:count,faceCount,entities:0,displays:0,nonGeometry:0,missing:[...missing],skipped:[],
    displayBytes:bytes,displayRadius:size[0]+size[1]+size[2]+4,displayMode:'grid',streamed:0,cacheBytes:0,
    tileCount:grid.tiles.length,kernelTiles:grid.tiles.length,gridCount:grid.unique,gridModels:models.length};
  const proxy={...facts,large:true,draft,kinds:draft.kinds,batches:draft.batches,motion:draft};
  return {...facts,tiles:[],kinds:[],dense,proxy};
}

// Conservative 2D bins of the projected faces of ONE block. Every entry
// retains its full inverse projection, UV, texture, lighting and depth.
// A second set covers parts crossing the upper cell boundary (wire sides).
const gridBins=24;
// For cardinal side views the local ray repeats exactly after 32 steps.
// Only skip a copy after the full previous brick produced no hit. Match
// the brick below too, to preserve geometry crossing an upper Y boundary.
function gridAxisRuns(view){
  const {nx,ny,nz,dense:{grid:g,extra}}=view;
  if(Math.abs(ny)>1e-10||Math.min(Math.abs(nx),Math.abs(nz))>1e-10)return null;
  const alongX=Math.abs(nx)>.5,step=alongX?1:g.tx,width=alongX?g.tx:g.tz;
  if(width<2)return null;
  const sign=(alongX?nx:nz)>0?-1:1,layer=g.tx*g.tz;
  const list=new Uint32Array(g.tiles.length);
  for(let j=0;j<list.length;j++){
    const i=sign<0?j:list.length-1-j;
    const k=Math.floor(i/step)%width,other=i+sign*step;
    if(k+sign<0||k+sign>=width||g.tiles[i]!==g.tiles[other])continue;
    if(extra&&i>=layer&&g.tiles[i-layer]!==g.tiles[other-layer])continue;
    list[i]=32+list[other];
  }
  return {list,axis:alongX?1:3};
}
function prepareGridView(view){
  if(view.gridIndex)return view.gridIndex;
  const {dense:{models,extra},rx,rz,dx,dy,dz,nx,ny,nz}=view;
  const dim=gridBins,area=dim*dim,bank=area*models.length;
  const slots=Array(extra?bank*2:bank),sprites=new Map(),quads=[];
  const l=Math.min(rx,0)+Math.min(rz,0),t=Math.min(dx,0)+Math.min(dy,0)+Math.min(dz,0);
  const du=(Math.abs(rx)+Math.abs(rz))/dim,dv=(Math.abs(dx)+Math.abs(dy)+Math.abs(dz))/dim;
  let length=0,links=0;
  const bin=v=>Math.max(0,Math.min(dim-1,Math.floor(v)));
  for(let id=0;id<models.length;id++)for(const f of models[id]){
    const {o:[x,y,z],a,b,n,t:sprite}=f;
    if(n[0]*nx+n[1]*ny+n[2]*nz<1e-8)continue;
    const ox=x*rx+z*rz,oy=x*dx+y*dy+z*dz,od=x*nx+y*ny+z*nz;
    const ax=a[0]*rx+a[2]*rz,ay=a[0]*dx+a[1]*dy+a[2]*dz,ad=a[0]*nx+a[1]*ny+a[2]*nz;
    const bx=b[0]*rx+b[2]*rz,by=b[0]*dx+b[1]*dy+b[2]*dz,bd=b[0]*nx+b[1]*ny+b[2]*nz;
    const det=ax*by-ay*bx;
    if(Math.abs(det)<1e-10)continue;
    const ux=by/det,uy=-bx/det,vx=-ay/det,vy=ax/det;
    if(!sprites.has(sprite)){sprites.set(sprite,length);length+=sprite.w*sprite.h}
    const yMax=y+Math.max(a[1],0)+Math.max(b[1],0),yMin=y+Math.min(a[1],0)+Math.min(b[1],0);
    const aMargin=(Math.abs(ux)*du+Math.abs(uy)*dv)*.5+1e-5;
    const bMargin=(Math.abs(vx)*du+Math.abs(vy)*dv)*.5+1e-5;
    const hMargin=(Math.abs(ux*a[1]+vx*b[1])*du+Math.abs(uy*a[1]+vy*b[1])*dv)*.5+1e-5;
    for(let up=0;up<=(yMax>1.0000001?1:0);up++){
      if(!up&&yMin>1.0000001)continue;
      const u=ox-l,v=oy-up*dy-t;
      const x0=bin((u+Math.min(0,ax)+Math.min(0,bx)-1e-5)/du),x1=bin((u+Math.max(0,ax)+Math.max(0,bx)+1e-5)/du);
      const y0=bin((v+Math.min(0,ay)+Math.min(0,by)-1e-5)/dv),y1=bin((v+Math.max(0,ay)+Math.max(0,by)+1e-5)/dv);
      const pos=20*quads.length;
      quads.push({f,values:[ox,oy-up*dy,od-up*ny,ad,ux,uy,vx,vy,f.u,f.v,f.du,f.dv,f.eu,f.ev,bd,0,
        f.tint[0]*f.light,f.tint[1]*f.light,f.tint[2]*f.light,0]});
      for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
        const U=(i+.5)*du-u,V=(j+.5)*dv-v;
        const s=ux*U+uy*V,r=vx*U+vy*V;
        if(s< -aMargin||r< -bMargin||s>1+aMargin||r>1+bMargin)continue;
        const h=y-up+s*a[1]+r*b[1];
        if(h< -hMargin||h>1+hMargin)continue;
        (slots[bank*up+area*id+j*dim+i]??=[]).push(pos);links++;
      }
    }
  }
  if(links+slots.length+8>=16777216)throw Error('方块模型的投影索引过大。');
  const runs=gridAxisRuns(view),base=slots.length+8+links;
  const index=new Uint32Array(base+(runs?.list.length||0));
  new Float32Array(index.buffer).set([l,t,1/du,1/dv]);
  index.set([bank,dim],4);
  if(runs){index[6]=runs.axis;index[7]=base;index.set(runs.list,base)}
  let at=8+slots.length;
  for(let i=0;i<slots.length;i++){
    const list=slots[i];
    if(!list)continue;
    index[8+i]=at*256+list.length;
    index.set(list,at);at+=list.length;
  }
  const start=quads.length*20,colors=new Uint32Array(Math.max(4,Math.ceil((start+length)/4)*4)),q=new Float32Array(colors.buffer);
  for(let i=0;i<quads.length;i++){
    const {f,values}=quads[i],k=i*20;
    q.set(values,k);colors[k+15]=start+sprites.get(f.t);colors[k+19]=f.t.w|(f.t.h<<16);
  }
  const bytes=new Uint8Array(colors.buffer);
  for(const [tex,offset] of sprites)bytes.set(tex.rgba,(start+offset)*4);
  return view.gridIndex=[index,colors];
}

// CPU fallback and independent reference for the WebGPU traversal. Work in
// voxel-local coordinates so zoom and negative world origins cost nothing.
function gridTracer(view,light){
  const [index,colors]=prepareGridView(view);
  const header=new Float32Array(index.buffer),f=new Float32Array(colors.buffer);
  const {dense:{grid:g,size:[w,h,d],start:[ox,oy,oz],extra},rx,rz,dx,dy,dz}=view;
  const clean=v=>Math.abs(v)<1e-8?0:v,nx=clean(view.nx),ny=clean(view.ny),nz=clean(view.nz);
  const ix=nx?1/nx:0,iy=ny?1/ny:0,iz=nz?1/nz:0;
  const sx=Math.sign(nx),sy=Math.sign(ny),sz=Math.sign(nz),dim=index[5],area=dim*dim;
  let depth,rgba,face;
  function hit(slot,u,v,front,back){
    const bucket=index[slot],at=bucket>>>8,end=at+(bucket&255);
    for(let j=at;j<end;j++){
      const k=index[j],x=u-f[k],y=v-f[k+1];
      const a=f[k+4]*x+f[k+5]*y,b=f[k+6]*x+f[k+7]*y;
      if(a< -1e-6||a>1.000001||b< -1e-6||b>1.000001)continue;
      const z=f[k+2]+a*f[k+3]+b*f[k+14];
      if(z<depth||z>front+.00001||z<back-.00001)continue;
      const wh=colors[k+19],tw=wh&65535,th=wh>>>16;
      let s=f[k+8]+a*f[k+10]+b*f[k+12],t=f[k+9]+a*f[k+11]+b*f[k+13];
      if(s<-.000001||s>1.000001)s-=Math.floor(s);
      if(t<-.000001||t>1.000001)t-=Math.floor(t);
      const c=colors[colors[k+15]+Math.min(tw-1,Math.max(0,Math.floor(s*tw)))+tw*Math.min(th-1,Math.max(0,Math.floor(t*th)))];
      if((c>>>24)<80)continue;
      depth=z;rgba=c;face=k;
    }
  }
  return function trace(u,v,pixels,buffer,i){
    const x0=u*rx+v*dx+w*.5,y0=v*dy+h*.5,z0=u*rz+v*dz+d*.5;
    if(!nx&&(x0<0||x0>=w)||!ny&&(y0<0||y0>=h+extra)||!nz&&(z0<0||z0>=d))return;
    let enter=Math.min(nx?((nx>0?w:0)-x0)*ix:Infinity,ny?((ny>0?h+extra:0)-y0)*iy:Infinity,nz?((nz>0?d:0)-z0)*iz:Infinity);
    const end=Math.max(nx?((nx>0?0:w)-x0)*ix:-Infinity,ny?((ny>0?0:h+extra)-y0)*iy:-Infinity,nz?((nz>0?0:d)-z0)*iz:-Infinity);
    if(enter<=end)return;
    const first=enter;
    let x=Math.min(w-1,Math.max(0,Math.floor(x0+nx*enter)));
    let y=Math.min(extra?h:h-1,Math.max(0,Math.floor(y0+ny*enter)));
    let z=Math.min(d-1,Math.max(0,Math.floor(z0+nz*enter)));
    while(x>=0&&y>=0&&z>=0&&x<w&&y<h+extra&&z<d&&enter>end){
      const a=nx?(x+(nx<0?1:0)-x0)*ix:-Infinity;
      const b=ny?(y+(ny<0?1:0)-y0)*iy:-Infinity;
      const c=nz?(z+(nz<0?1:0)-z0)*iz:-Infinity;
      const next=Math.max(a,b,c,end);
      const px=x0+nx*enter-x,py=y0+ny*enter-y,pz=z0+nz*enter-z;
      const r=rx*px+rz*pz,s=dx*px+dy*py+dz*pz,front=nx*px+ny*py+nz*pz;
      const bin=8+Math.max(0,Math.min(dim-1,Math.floor((r-header[0])*header[2])))+dim*Math.max(0,Math.min(dim-1,Math.floor((s-header[1])*header[3])));
      depth=-Infinity;
      if(y<h)hit(bin+gridCell(g,x+ox,y+oy,z+oz)*area,r,s,front,front+next-enter);
      if(extra&&y>0&&py+Math.min(0,ny*(next-enter))<extra+.00001)
        hit(bin+index[4]+gridCell(g,x+ox,y-1+oy,z+oz)*area,r,s,front,front+next-enter);
      if(depth!==-Infinity){
        const k=4*i;
        pixels[k]=(rgba&255)*light*f[face+16];pixels[k+1]=((rgba>>>8)&255)*light*f[face+17];
        pixels[k+2]=((rgba>>>16)&255)*light*f[face+18];pixels[k+3]=255;
        buffer[i]=enter+depth-front;return;
      }
      let jump=0;
      if(index[6]&&y<h&&first-next>=31.99999){
        const edge=index[6]===1?x+ox+(sx<0?1:0):z+oz+(sz<0?1:0);
        if(!(edge&31))jump=index[index[7]+(((y+oy)>>>5)*g.tz+((z+oz)>>>5))*g.tx+((x+ox)>>>5)];
      }
      if(a>=next-1e-10)x-=sx*(1+jump);if(b>=next-1e-10)y-=sy;if(c>=next-1e-10)z-=sz*(1+jump);
      enter=next-jump;
    }
  };
}
function paintGrid(proj,pixels,depth,width,height,rowOffset,light){
  const {scale,tx,ty,view}=proj,trace=gridTracer(view,light);
  for(let y=0,i=0;y<height;y++){
    const v=(y+rowOffset+.5-ty)/scale;
    for(let x=0;x<width;x++)trace((x+.5-tx)/scale,v,pixels,depth,i++);
  }
}
