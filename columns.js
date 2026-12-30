'use strict';
// Exact vertical repetition. Recognise it from the decoded palette and every
// repeated word, never from a name, description, metadata count or sample.
// Each footprint contains runs [x0,z0,x1,z1) in local placement coordinates.
function columnFootprint(r){
  if(r.columnRuns!==undefined)return r.columnRuns;
  const [sx,sy,sz]=r.size,layer=sx*sz;
  if(r.uniform!=null)return r.columnRuns={index:r.uniform,boxes:new Int32Array([0,0,sx,sz])};
  if(r.usedStates!==1||r.tileMap.size||layer>16777216||layer*r.bits%64!==0)return null;
  const bytes=layer*r.bits/8,states=r.states;
  for(let at=bytes;at<bytes*sy;at+=bytes){
    for(let i=0;i<bytes;i+=4)if(states.getUint32(i)!==states.getUint32(i+at))return r.columnRuns=null;
  }
  let used=0,index=-1;
  const boxes=[];
  for(let z=0,k=0;z<sz;z++){
    let start=-1;
    for(let x=0;x<sx;x++,k++){
      const bit=k*r.bits,byte=Math.floor(bit/32)*4;
      const shift=bit&31;
      let code=states.getUint32(byte^4)>>>shift;
      if(shift+r.bits>32)code|=states.getUint32((byte+4)^4)<<(32-shift);
      code&=r.mask;
      if(r.palette[code]){
        index=code;used++;
        if(start<0)start=x;
      }else if(start>=0){
        boxes.push(start,z,x,z+1);start=-1;
      }
    }
    if(start>=0)boxes.push(start,z,sx,z+1);
    if(boxes.length>1e6)return null;
  }
  if(index<0||used*sy!==r.nonAir)return null;
  return r.columnRuns={index,boxes:new Int32Array(boxes)};
}
// Merge touching spans and identical consecutive rows. No rounding at the
// original piece boundaries, even where several subregions meet.
function joinColumns(parts,clip=sectionBox({})){
  let x0=Infinity,z0=Infinity,x1=-Infinity,z1=-Infinity;
  const rows=new Map();
  let work=0;
  for(const {origin:[ox,,oz],boxes} of parts){
    for(let i=0;i<boxes.length;i+=4){
      const a=Math.max(clip.x0,ox+boxes[i]),b=Math.max(clip.z0,oz+boxes[i+1]),
        c=Math.min(clip.x1,ox+boxes[i+2]),d=Math.min(clip.z1,oz+boxes[i+3]);
      if(a>=c||b>=d)continue;
      x0=Math.min(a,x0);x1=Math.max(c,x1);z0=Math.min(b,z0);z1=Math.max(d,z1);
      if((work+=d-b)>1e6||x1-x0>131072||z1-z0>131072)return null;
      for(let z=b;z<d;z++){
        let list=rows.get(z);if(!list)rows.set(z,list=[]);
        list.push([a,c]);
      }
    }
  }
  const out=[];
  let last=[],area=0;
  for(let z=z0;z<z1;z++){
    const list=rows.get(z);
    if(!list){last=[];continue}
    list.sort((a,b)=>a[0]-b[0]);
    const spans=[];
    for(const [x,X] of list){
      const i=spans.length-1;
      if(i>=0&&x-x0<=spans[i])spans[i]=Math.max(spans[i],X-x0);
      else spans.push(x-x0,X-x0);
    }
    const same=last.length===spans.length&&spans.every((v,i)=>v===last[i]);
    for(let i=0;i<spans.length;i+=2){
      if(same)out[out.length-2*(spans.length-i)+3]++;
      else out.push(spans[i],z-z0,spans[i+1],z-z0+1);
      area+=spans[i+1]-spans[i];
    }
    last=spans;
    if(out.length>1048576)return null;
  }
  return {x0,z0,width:x1-x0,depth:z1-z0,area,boxes:new Float32Array(out)};
}
// A view's traversal order is fixed for an orthographic camera. Every row
// group has a disjoint Z range. Within it the X spans are disjoint too.
// The escape offset skips the entire subtree when its bounds miss a ray.
function columnTree(boxes,key){
  const count=boxes.length/4,order=new Uint32Array(count);
  for(let i=0;i<count;i++)order[i]=i;
  order.sort((a,b)=>((key&2)?-1:1)*(boxes[4*a+1]-boxes[4*b+1])||
    ((key&1)?-1:1)*(boxes[4*a]-boxes[4*b]));
  const nodes=new Float32Array((2*count-1)*8);
  let used=0;
  function split(a,b){
    const at=used++*8;
    if(b-a===1){
      const i=order[a]*4;
      for(let k=0;k<4;k++)nodes[at+k]=boxes[i+k];
    }else{
      const mid=(a+b)>>>1;
      const l=split(a,mid),r=split(mid,b);
      for(let k=0;k<4;k++)nodes[at+k]=(k<2?Math.min:Math.max)(nodes[l+k],nodes[r+k]);
    }
    nodes[at+4]=used;
    return at;
  }
  split(0,count);
  return nodes;
}
function makeColumnScene(lib,data,options,force=false){
  if(!data.packed||(!force&&data.blocks.length<2000000)||data.entities?.length||data.displayCount)return null;
  const active=data.packed.filter(r=>r.nonAir&&(options.region<0||options.region===r.region));
  if(!active.length)return null;
  const clip=sectionBox(options),baseY=active[0].origin[1],full=active[0].size[1],oy=Math.max(baseY,clip.y0);
  const height=Math.min(baseY+full,clip.y1)-oy;
  if(height<1||height>131072||active.some(r=>r.origin[1]!==baseY||r.size[1]!==full||r.usedStates!==1||r.tileMap.size))return null;
  const {base,missing,skip}=makeScene(lib,{compilerOnly:true},options);
  let proto;
  const parts=[];
  for(const r of active){
    const runs=columnFootprint(r);
    if(!runs)return null;
    const def=r.palette[runs.index];
    if(!def||skip.test(def.name))return null;
    const b=base(def);
    if(proto&&proto!==b)return null;
    if(!proto){
      proto=b;
      if(b.solid||!b.faces.length||b.faces.length>128||/glass|ice|slime_block|honey_block|nether_portal/.test(b.name)||
         b.faces.some(f=>f.t.blend||f.p.some(p=>p.some(v=>v<0||v>1))||
          Math.abs(f.a[0]*f.b[0]+f.a[1]*f.b[1]+f.a[2]*f.b[2])>1e-7))return null;
    }
    parts.push({origin:r.origin,boxes:runs.boxes});
  }
  const c=joinColumns(parts,clip);
  if(!c||!c.area)return null;
  const {width,depth,boxes}=c,faces=proto.faces;
  const count=c.area*height,faceCount=count*faces.length,mid=[c.x0+width*.5,oy+height*.5,c.z0+depth*.5];
  c.height=height;c.oy=oy;c.faces=faces;c.trees=[];c.nodes=c.trees[0]=columnTree(boxes,0);
  const tones=new Uint32Array(6);
  for(let s=0;s<6;s++)tones[s]=surfaceTone(faces,s)||draftColor(faces);
  const motionColumn={width,height,depth,x0:c.x0,z0:c.z0,boxes:boxes.slice(),tones,oy,walls:columnExterior(boxes),
    faces:faces.map(({o,a,b,n,p,light,tint,t,u,v,du,dv,eu,ev})=>({o,a,b,n,p,light,tint,t,u,v,du,dv,eu,ev}))};
  const draft={column:motionColumn,mid,grow:1,batches:[],kinds:[],instances:boxes.length/4,faceCount:boxes.length*1.5};
  const facts={mid,instances:count,count,faceCount,entities:0,displays:0,nonGeometry:0,missing:[...missing],skipped:[],
    cacheBytes:boxes.byteLength+c.nodes.byteLength*4,streamed:0,tileCount:boxes.length/4,kernelTiles:0,columnCount:c.area,repeat:height};
  const proxy={...facts,large:true,draft,kinds:[],batches:[],motion:draft};
  return {...facts,column:c,tiles:[],kinds:[],proxy};
}
// Fit by the exact occupied spans and the visible quads in one unit model.
// All arithmetic before the GPU upload uses double precision and local axes.
function columnCamera(c,opts,idx,w,h){
  const angle=opts.yaw+180*idx,pitchAngle=opts.pitch;
  const yaw=angle*Math.PI/180,pitch=pitchAngle*Math.PI/180;
  const clean=x=>Math.abs(x)<1e-9?0:x;
  const s=clean(Math.sin(yaw)),co=clean(Math.cos(yaw)),a=clean(Math.sin(pitch)),b=clean(Math.cos(pitch));
  const rx=-co,rz=s,dx=-s*a,dy=-b,dz=-co*a,nx=-s*b,ny=a,nz=-co*b;
  let L=Infinity,R=-Infinity,T=Infinity,B=-Infinity;
  const height=opts.cut==null||!topSection(opts)?c.height:Math.max(1,Math.min(c.height,opts.cut-c.oy+1));
  for(let i=0;i<c.boxes.length;i+=4){
    const x=c.boxes[i],z=c.boxes[i+1],X=c.boxes[i+2]-1,Z=c.boxes[i+3]-1;
    L=Math.min(L,Math.min(rx*x,rx*X)+Math.min(rz*z,rz*Z));
    R=Math.max(R,Math.max(rx*x,rx*X)+Math.max(rz*z,rz*Z));
    T=Math.min(T,Math.min(dx*x,dx*X)+Math.min(dz*z,dz*Z));
    B=Math.max(B,Math.max(dx*x,dx*X)+Math.max(dz*z,dz*Z));
  }
  T+=Math.min(0,dy*(height-1));B+=Math.max(0,dy*(height-1));
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  const faces=[];
  if(c.faces)for(const f of c.faces){
    const n=f.n[0]*nx+f.n[1]*ny+f.n[2]*nz;
    if(n<1e-8)continue;
    for(const [x,y,z] of f.p){
      const u=x*rx+z*rz,v=x*dx+y*dy+z*dz;
      left=Math.min(left,u);right=Math.max(right,u);top=Math.min(top,v);bottom=Math.max(bottom,v);
    }
    faces.push({f,n});
  }
  if(!faces.length){
    left=Math.min(0,rx)+Math.min(0,rz);right=Math.max(0,rx)+Math.max(0,rz);
    top=Math.min(0,dx)+Math.min(0,dy)+Math.min(0,dz);bottom=Math.max(0,dx)+Math.max(0,dy)+Math.max(0,dz);
  }
  const view={angle,pitchAngle,rx,rz,dx,dy,dz,nx,ny,nz,left:L+left,right:R+right,top:T+top,bottom:B+bottom};
  const proj=projectScene({views:[view,view],mid:[c.x0||0,c.oy,c.z0||0]},opts,angle,w,h,idx);
  const center=(c.width*nx+height*ny+c.depth*nz)*.5;
  return {...view,...proj,center,height,w,h,faces,light:opts.light};
}
function columnView(c,opts,idx,w,h){
  const m=columnCamera(c,opts,idx,w,h);
  const key=(m.nx>0?1:0)+(m.nz>0?2:0);
  m.key=key;m.nodes=c.trees[key]||(c.trees[key]=columnTree(c.boxes,key));
  return m;
}
// Visible unit surfaces, with texture coordinates and light shared by all
// occurrences. For a parallel ray the plane equation reduces to a dot product.
function prepareColumnRays(m){
  const data=new Float32Array(m.faces.length*24);
  const colors=[];
  for(let i=0;i<m.faces.length;i++){
    const {f,n}=m.faces[i],t=f.t,at=24*i;
    const basis=a=>{const k=a[0]*a[0]+a[1]*a[1]+a[2]*a[2];return a.map(x=>x/k)};
    data.set([...f.o,colors.length,...f.n.map(v=>v/n),t.w,...basis(f.a),t.h,...basis(f.b),0,
      f.u,f.v,f.du,f.dv,f.eu,f.ev,0,0],at);
    const a=t.rgba,k=m.light*f.light;
    for(let j=0;j<a.length;j+=4){
      const tone=n=>Math.max(0,Math.min(255,Math.round(a[j+n]*k*f.tint[n])));
      colors.push(a[j+3]>=80?tone(0)|(tone(1)<<8)|(tone(2)<<16)|0xff000000:0);
    }
  }
  m.planes=data;m.atlas=Uint32Array.from(colors);
  m.ix=m.nx?1/m.nx:1e18;m.iy=m.ny?1/m.ny:1e18;m.iz=m.nz?1/m.nz:1e18;
  // At cardinal and 45-degree directions the cell traversal itself repeats.
  const dirs=[m.nx,m.ny,m.nz].map(Math.abs).filter(v=>v>1e-9);
  m.period=dirs.every(v=>Math.abs(v-dirs[0])<1e-10)?1+dirs.length:0;
  m.nextX=m.nx>0?-1:1;m.nextY=m.ny>0?-1:1;m.nextZ=m.nz>0?-1:1;
  return m;
}
function traceColumnBox(m,px,py,pz,x0,z0,x1,z1,height,near,far){
  const {planes,atlas,nx,ny,nz,ix,iy,iz}=m;
  let x=Math.max(x0,Math.min(x1-1,Math.floor(px+nx*near))),
      y=Math.max(0,Math.min(height-1,Math.floor(py+ny*near))),
      z=Math.max(z0,Math.min(z1-1,Math.floor(pz+nz*near)));
  const count=m.period||x1-x0+z1-z0+height+1;
  for(let pass=0;pass<count;pass++){
    let best=-Infinity,pixel=0;
    for(let i=0;i<planes.length;i+=24){
      const ax=px-x-planes[i],ay=py-y-planes[i+1],az=pz-z-planes[i+2];
      const t=-(ax*planes[i+4]+ay*planes[i+5]+az*planes[i+6]);
      if(t<best||t>near+.00001||t<far-.00001)continue;
      const a=ax+nx*t,b=ay+ny*t,c=az+nz*t;
      const u=a*planes[i+8]+b*planes[i+9]+c*planes[i+10];
      if(u<-.00001||u>1.00001)continue;
      const v=a*planes[i+12]+b*planes[i+13]+c*planes[i+14];
      if(v<-.00001||v>1.00001)continue;
      let s=planes[i+16]+u*planes[i+18]+v*planes[i+20],r=planes[i+17]+u*planes[i+19]+v*planes[i+21];
      if(s<-.000001||s>1.000001)s-=Math.floor(s);
      if(r<-.000001||r>1.000001)r-=Math.floor(r);
      const w=planes[i+7],h=planes[i+11],col=atlas[planes[i+3]+Math.max(0,Math.min(w-1,Math.floor(s*w)))+
        w*Math.max(0,Math.min(h-1,Math.floor(r*h)))];
      if(col){best=t;pixel=col}
    }
    if(pixel){if(m.pick)m.hit=m.center+best;return pixel}
    const a=nx?(x+(nx>0?0:1)-px)*ix:-Infinity,b=ny?(y+(ny>0?0:1)-py)*iy:-Infinity,
      c=nz?(z+(nz>0?0:1)-pz)*iz:-Infinity;
    near=Math.max(a,b,c);
    if(near<=far+1e-9)break;
    if(a>=near-1e-9)x+=m.nextX;
    if(b>=near-1e-9)y+=m.nextY;
    if(c>=near-1e-9)z+=m.nextZ;
    if(x<x0||x>=x1||y<0||y>=height||z<z0||z>=z1)break;
  }
  return 0;
}
// Integrate the *actual model* over one repeating period for subpixel
// coverage. At close range each individual face and UV is tested directly.
function columnFilter(m){
  const out=new Uint32Array(3),dirs=[m.nx,m.ny,m.nz];
  for(let axis=0;axis<3;axis++){
    if(Math.abs(dirs[axis])<1e-9)continue;
    let r=0,g=0,b=0,k=0;
    const n=24,edge=dirs[axis]>0?64:0;
    for(let j=0;j<n;j++)for(let i=0;i<n;i++){
      const u=32+(i+.5)/n,v=32+(j+.5)/n;
      const col=traceColumnBox(m,axis===0?edge:u,axis===1?edge:axis===2?v:u,axis===2?edge:v,0,0,64,64,64,0,-100);
      if(!col)continue;
      r+=col&255;g+=col>>>8&255;b+=col>>>16&255;k++;
    }
    if(k)out[axis]=Math.round(r/k)|(Math.round(g/k)<<8)|(Math.round(b/k)<<16)|(Math.round(255*k/(n*n))<<24);
  }
  return out;
}
function columnRay(m,sx,sy){
  const u=(sx-m.tx)/m.scale,v=(sy-m.ty)/m.scale;
  const {nx,ny,nz,ix,iy,iz,nodes}=m;
  const px=m.rx*u+m.dx*v+nx*m.center,py=m.dy*v+ny*m.center,pz=m.rz*u+m.dz*v+nz*m.center;
  if(!ny&&(py<0||py>=m.height))return 0;
  const y0=ny>0?-py*iy:ny<0?(m.height-py)*iy:-Infinity;
  const y1=ny>0?(m.height-py)*iy:ny<0?-py*iy:Infinity;
  for(let at=0;at<nodes.length;){
    const x=nodes[at],z=nodes[at+1],X=nodes[at+2],Z=nodes[at+3],jump=nodes[at+4]*8;
    const a=(x-px)*ix,b=(X-px)*ix,c=(z-pz)*iz,d=(Z-pz)*iz;
    const xt=Math.max(a,b),zt=Math.max(c,d);
    const far=Math.max(y0,Math.min(a,b),Math.min(c,d)),near=Math.min(y1,xt,zt);
    if(near<=far){at=jump;continue}
    at+=8;
    if(at!==jump)continue;
    const mean=m.mean?.[near===y1?1:near===xt?0:2]||0;
    if(mean&&m.mix===0)return mean;
    const col=traceColumnBox(m,px,py,pz,x,z,X,Z,m.height,near,far);
    if(!col)continue;
    if(!mean||m.mix>=1)return col;
    const t=m.mix,r=1-t;
    return Math.round((col&255)*t+(mean&255)*r)|(Math.round((col>>>8&255)*t+(mean>>>8&255)*r)<<8)|
      (Math.round((col>>>16&255)*t+(mean>>>16&255)*r)<<16)|0xff000000;
  }
  return 0;
}
function initColumnFilter(m,ss){
  if(!m.planes)prepareColumnRays(m);
  m.mix=Math.max(0,Math.min(1,(m.scale/ss-.16)/1.04));
  if(m.mix<1)m.mean=columnFilter(m);
  return m;
}
function paintColumnPixels(c,m,data,start,rows,ss){
  if(!m.planes)initColumnFilter(m,ss);
  const w=m.w/ss,output=new Uint32Array(data.buffer,data.byteOffset,data.length/4);
  let at=0;
  for(let y=start;y<start+rows;y++)for(let x=0;x<w;x++){
    if(ss===1){output[at++]=columnRay(m,x+.5,y+.5);continue}
    let r=0,g=0,b=0,a=0;
    for(let j=0;j<ss;j++)for(let i=0;i<ss;i++){
      const col=columnRay(m,x*ss+i+.5,y*ss+j+.5),k=col>>>24;
      r+=(col&255)*k;g+=(col>>>8&255)*k;b+=(col>>>16&255)*k;a+=k;
    }
    output[at++]=a?Math.round(r/a)|(Math.round(g/a)<<8)|(Math.round(b/a)<<16)|(Math.round(a/(ss*ss))<<24):0;
  }
}
function paintColumnView(ctx,scene,opts,startX,w,h,ss,i){
  const m=initColumnFilter(columnView(scene.column,opts,i,w*ss,h*ss),ss);
  const aux=newCanvas(w,Math.min(h,128)),ac=aux.getContext('2d');
  for(let y=0;y<h;y+=128){
    const rows=Math.min(128,h-y),out=ac.createImageData(w,rows);
    paintColumnPixels(scene.column,m,out.data,y,rows,ss);ac.putImageData(out,0,0);
    ctx.drawImage(aux,0,0,w,rows,startX,y,w,rows);
    scene.progress?.(Math.floor((i+(y+rows)/h)*100/(opts.dual?2:1)));
  }
  aux.width=aux.height=1;
  return m.ratio;
}
// Keep the tiny traversal tables on the GPU. Readback is bounded by a
// strip, even at 8K. Camera changes cancel at strip boundaries.
async function drawColumnGPU(state,model,opts,width,top,ss,ctx,job,stats,allocFor){
  const {device,timed}=state,U=GPUBufferUsage;
  if(!state.columnPipeline){
    const module=device.createShaderModule({code:globalThis.fyColumnsWGSL});
    const info=await module.getCompilationInfo(),errors=info.messages.filter(m=>m.type==='error');
    if(errors.length)throw Error(errors.map(e=>e.lineNum+' '+e.message).join(' / '));
    state.columnPipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'drawColumn'}});
  }
  const pipeline=state.columnPipeline,c=model.scene.column;
  const cols=opts.dual?2:1,w=width/cols;
  Object.assign(stats,{backend:'webgpu',adapter:state.adapter,bytes:model.bytes,pages:0,runs:c.boxes.length/4,
    repeat:c.height,strips:0,ss,project:0,gpuMs:null,ratios:[],filter:[],materialBytes:0});
  const temporary=[],alloc=allocFor(device,temporary);
  try{
    const budget=opts.boost?1600000:700000;
    const step=Math.max(1,Math.min(top,Math.floor(budget/w)));
    const maxBytes=w*step*4,clockOffset=Math.ceil(maxBytes/8)*8;
    const out=alloc(maxBytes,U.STORAGE|U.COPY_SRC);
    const readback=alloc(clockOffset+(timed?16:0),U.MAP_READ|U.COPY_DST);
    const querySet=timed?device.createQuerySet({type:'timestamp',count:2}):null;
    if(timed)temporary.push(querySet);
    const stamp=timed?alloc(16,U.QUERY_RESOLVE|U.COPY_SRC):null;
    const uniforms=alloc(112,U.UNIFORM|U.COPY_DST);
    for(let i=0;i<cols;i++){
      if(job?.canceled)return;
      const begin=performance.now(),m=initColumnFilter(columnView(c,opts,i,w*ss,top*ss),ss);
      stats.ratios[i]=m.ratio;stats.filter.push(m.mix);
      let nodes=model.trees[m.key];
      if(!nodes){
        nodes=model.trees[m.key]=allocFor(device,model.objects)(m.nodes);
        model.bytes+=nodes.size;
      }
      const planes=alloc(m.planes),colors=alloc(m.atlas);
      const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
        entries:[uniforms,nodes,planes,colors,out].map((buffer,binding)=>({binding,resource:{buffer}}))});
      const a=new Float32Array(28),u=new Uint32Array(a.buffer);
      a.set([m.rx/m.scale,0,m.rz/m.scale,m.tx,m.dx/m.scale,m.dy/m.scale,m.dz/m.scale,m.ty,
        m.nx,m.ny,m.nz,m.center,m.ix,m.iy,m.iz,m.height]);
      u.set([w,0,0,ss,m.nodes.length/8,m.planes.length/24,m.period,0],16);
      if(m.mean)u.set(m.mean,24);
      a[27]=m.mix;
      stats.project+=performance.now()-begin;stats.bytes=model.bytes;stats.pages=model.trees.filter(Boolean).length;
      for(let row=0;row<top;row+=step){
        if(job?.canceled)return;
        const rows=Math.min(step,top-row),bytes=w*rows*4;
        u[17]=row;u[18]=rows;
        device.queue.writeBuffer(uniforms,0,a);
        const encoder=device.createCommandEncoder();
        const pass=encoder.beginComputePass({timestampWrites:timed?{querySet,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}:undefined});
        pass.setPipeline(pipeline);pass.setBindGroup(0,group);
        pass.dispatchWorkgroups(Math.ceil(w/8),Math.ceil(rows/8));pass.end();
        encoder.copyBufferToBuffer(out,0,readback,0,bytes);
        if(timed){
          encoder.resolveQuerySet(querySet,0,2,stamp,0);
          encoder.copyBufferToBuffer(stamp,0,readback,clockOffset,16);
        }
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        try{
          const data=readback.getMappedRange();
          if(timed){
            const times=new BigUint64Array(data,clockOffset,2),ms=Number(times[1]-times[0])/1e6;
            if(ms>0&&ms<60000)stats.gpuMs=(stats.gpuMs||0)+ms;
          }
          if(!job?.canceled)ctx.putImageData(new ImageData(new Uint8ClampedArray(data,0,bytes),w,rows),w*i,row);
        }finally{readback.unmap()}
        stats.strips++;model.scene.progress?.(Math.floor((i+(row+rows)/top)*100/cols));
        if(state.error)throw Error(state.error);
      }
    }
  }finally{while(temporary.length)temporary.pop().destroy()}
}
// For the interactive mesh, side walls between touching bands would be
// hidden by the previous band. Split at real footprint changes so zooming
// in never draws thousands of redundant, screen-filling walls.
function columnExterior(boxes){
  const start=new Map(),end=new Map(),bounds=[[],[]];
  function insert(dict,z,i){
    if(!dict.has(z))dict.set(z,[]);
    dict.get(z).push(i);
  }
  for(let i=0;i<boxes.length;i+=4){insert(start,boxes[i+1],i);insert(end,boxes[i+3],i)}
  for(let side=0;side<2;side++){
    const own=side?end:start,other=side?start:end,out=bounds[side];
    for(const [z,list] of own){
      const neighbours=other.get(z)||[];
      let j=0;
      for(const i of list){
        let x=boxes[i],X=boxes[i+2];
        while(j<neighbours.length&&boxes[neighbours[j]+2]<=x)j++;
        for(let a=j;a<neighbours.length&&x<X;a++){
          const p=neighbours[a],n=boxes[p];
          if(n>=X)break;
          if(n>x)out.push(x,z,n,z);
          x=Math.max(x,boxes[p+2]);
        }
        if(x<X)out.push(x,z,X,z);
      }
    }
  }
  return bounds.map(v=>Float32Array.from(v));
}
