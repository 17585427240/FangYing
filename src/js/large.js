'use strict';
// For dense, city-sized projects a random sample leaves gaps when dragging.
// Build a bounded, lower-resolution voxel shell from the same visible blocks.
// This buffer is never used by the full renderer, statistics or PNG export.
function draftColor(faces){
  const face=faces.find(f=>f.n[1]>.95&&f.t.w===16)||faces.find(f=>f.n[1]>.4)||faces[0];
  const avg=textureMean(face.t).rgba;
  const channel=k=>Math.max(0,Math.min(255,Math.round(avg[k]*face.tint[k])));
  return channel(0)|(channel(1)<<8)|(channel(2)<<16)|0xff000000;
}
// For widely separated fragments, a dense grid can be impractical. A
// bounded set of coloured points also handles entities and sliced models.
// The orthographic silhouette is a linear projection. At any Y only
// vertices of the horizontal convex hull can attain an extremum. Keeping
// independent layers also preserves the interactive cut-plane control.
function layerHulls(sorted){
  const pts=[],stack=[];
  const crossXZ=(x,y,z)=>(((y>>>10)&1023)-((x>>>10)&1023))*((z&1023)-(x&1023))-
    ((y&1023)-(x&1023))*(((z>>>10)&1023)-((x>>>10)&1023));
  function push(p){
    const n=stack.length;
    if(n&&stack[n-1]===p)return;
    while(stack.length>1&&crossXZ(stack[stack.length-2],stack[stack.length-1],p)<=0)stack.pop();
    stack.push(p);
  }
  for(let first=0;first<sorted.length;){
    let end=first+1;
    while(end<sorted.length&&sorted[first]>>>20===sorted[end]>>>20)end++;
    stack.length=0;
    for(let i=first;i<end;i++)push(sorted[i]);
    for(let i=0;i<stack.length;i++)pts.push(stack[i]);
    stack.length=0;
    for(let i=end-1;i>=first;i--)push(sorted[i]);
    for(let i=1;i+1<stack.length;i++)pts.push(stack[i]);
    first=end;
  }
  return new Uint32Array(pts);
}
function sparseDraft(xyz,ids,kinds,used){
  let x=Infinity,y=Infinity,z=Infinity,X=-Infinity,Y=-Infinity,Z=-Infinity;
  for(let i=0,j=0;i<used;i++,j+=3){
    x=Math.min(x,xyz[j]);X=Math.max(X,xyz[j]);
    y=Math.min(y,xyz[j+1]);Y=Math.max(Y,xyz[j+1]);
    z=Math.min(z,xyz[j+2]);Z=Math.max(Z,xyz[j+2]);
  }
  const step=Math.max(1,Math.ceil(Math.max(X-x,Y-y,Z-z)/1023));
  const points=new Uint32Array(used*2),outline=new Uint32Array(used),colors=new Map();
  for(let i=0,j=0;i<used;i++,j+=3){
    const a=Math.floor((xyz[j]-x)/step),b=Math.floor((xyz[j+1]-y)/step),c=Math.floor((xyz[j+2]-z)/step);
    const id=ids[i];
    if(!colors.has(id))colors.set(id,draftColor(kinds[id].faces));
    points[i*2]=outline[i]=a|(c<<10)|(b<<20);
    points[i*2+1]=colors.get(id);
  }
  const level={points,outline:layerHulls(outline.sort()),step,ox:x,oy:y,oz:z,w:Math.floor((X-x)/step)+1,h:Math.floor((Y-y)/step)+1,d:Math.floor((Z-z)/step)+1};
  return {high:level,low:level};
}
// Project the visible surface area along one axis. A button, rail or plant
// only covers part of a cell, so some of the layer behind remains visible.
function surfaceTone(faces,side){
  const axis=side>>1,u=(axis+1)%3,v=(axis+2)%3,sign=(side&1)?1:-1;
  let r=0,g=0,b=0,area=0;
  for(const f of faces){
    const projected=sign*(f.a[u]*f.b[v]-f.a[v]*f.b[u]);
    if(projected<=1e-6)continue;
    const t=textureMean(f.t).rgba,k=projected*t[3]/255;
    r+=t[0]*f.tint[0]*k;g+=t[1]*f.tint[1]*k;b+=t[2]*f.tint[2]*k;
    area+=k;
  }
  if(!area)return 0;
  return Math.min(255,Math.round(r/area))|(Math.min(255,Math.round(g/area))<<8)|
    (Math.min(255,Math.round(b/area))<<16)|(Math.min(255,Math.round(area*255))<<24);
}
function makeOverview(regions,complex=false,fine=null){
  if(!regions.length||typeof textureMean!=='function'||(!complex&&regions.reduce((n,r)=>n+r.nonAir,0)<=120000))return null;
  let ox=Infinity,oy=Infinity,oz=Infinity,hx=-Infinity,hy=-Infinity,hz=-Infinity;
  for(const r of regions){
    ox=Math.min(ox,r.x);oy=Math.min(oy,r.y1);oz=Math.min(oz,r.z);
    hx=Math.max(hx,r.x2);hy=Math.max(hy,r.y2);hz=Math.max(hz,r.z2);
  }
  const x=hx-ox,y=hy-oy,z=hz-oz;
  let step=fine?.step||1;
  const dims=()=>[Math.ceil(x/step),Math.ceil(y/step),Math.ceil(z/step)];
  let [w,h,d]=dims();
  if(fine&&(w>2048||d>2048||h>1024||w*h*d*4>fine.bytes*.8||step>256))return null;
  while(!fine&&(Math.max(w,h,d)>1024||w*h*d>18*1024*1024||w*d+w*h+h*d>1100000)){
    step*=2;
    if(step>256)return null;
    [w,h,d]=dims();
  }
  const shift=Math.log2(step),mask=step-1;
  let grid=new Uint32Array(w*h*d);
  // Prefer centrally placed, high surfaces. Ties are deterministic.
  const score=new Uint8Array(step**3);
  for(let a=0,i=0;a<step;a++)for(let b=0;b<step;b++)for(let c=0;c<step;c++)
    score[i++]=1+Math.floor((a*136+58*(step-Math.abs(b*2+1-step))+58*(step-Math.abs(c*2+1-step)))/step);
  function add(t,b){
    const {pos,used,ids,lengths}=b,dx=t.x-ox,dy=t.y-oy,dz=t.z-oz;
    const layer=w*d,n=lengths?lengths.length:used;
    // The full-resolution grid has just one possible score. Keep the first
    // occupant for overlapping regions, as in the weighted path below.
    if(step===1){
      const origin=dx+dz*w+dy*layer;
      for(let i=0;i<n;i++){
        const id=ids[i],p=pos[i];
        if(id>=0xffffff)continue;
        const k=origin+(p&31)+((p>>5)&31)*w+(p>>10)*layer;
        const value=0x1000001+id;
        if(!grid[k])grid[k]=value;
        if(lengths)for(let j=1;j<lengths[i];j++)if(!grid[k+j])grid[k+j]=value;
      }
      return;
    }
    for(let i=0;i<n;i++){
      const p=pos[i],a=dx+(p&31),c=dz+((p>>5)&31),e=dy+(p>>10),id=ids[i];
      if(id>=0xffffff)continue;
      const row=(c>>shift)*w+(e>>shift)*layer,q0=(((e&mask)<<shift)+(c&mask))*step;
      if(!lengths||lengths[i]===1){
        const k=row+(a>>shift),q=score[q0+(a&mask)];
        if(q>grid[k]>>>24)grid[k]=(q<<24)|(id+1);
        continue;
      }
      const stop=a+lengths[i];
      // The score is unimodal along X. A run has a single shape, so just
      // inspect its point closest to the centre of each touched coarse cell.
      for(let x=a;x<stop;){
        const cell=x>>shift,end=Math.min(stop,(cell+1)*step),k=row+cell;
        const best=Math.min(end-1,Math.max(x,cell*step+(step>>1)-1));
        const q=score[q0+(best&mask)];
        if(q>grid[k]>>>24)grid[k]=(q<<24)|(id+1);
        x=end;
      }
    }
  }
  function shrink(){
    const W=Math.ceil(w/2),H=Math.ceil(h/2),D=Math.ceil(d/2);
    const next=new Uint32Array(W*H*D);
    for(let a=0,i=0;a<h;a++)for(let b=0;b<d;b++)for(let c=0;c<w;c++,i++){
      const val=grid[i];
      if(val)next[((a>>1)*D+(b>>1))*W+(c>>1)]=val;
    }
    step*=2;grid=next;w=W;h=H;d=D;
  }
  // Dense indices replace millions of hash lookups at the surface of a
  // large model. Keep the sparse path for exceptionally broad palettes.
  let colors;
  // Separate the six exposed directions once in the worker. An interior
  // face will never be visible, even after rotating to the opposite side.
  // Keep a hard upper bound on both GPU upload size and scratch memory.
  function shell(level,original){
    const {points}=level,layer=w*d;
    const masks=new Uint8Array(points.length/2),counts=new Uint32Array(6);
    let total=0;
    for(let i=0;i<points.length;i+=2){
      const code=points[i],a=code&1023,b=code>>>20,c=(code>>>10)&1023;
      const k=a+b*layer+c*w;
      const mask=(a===0||!grid[k-1]?1:0)|(a===w-1||!grid[k+1]?2:0)|
        (b===0||!grid[k-layer]?4:0)|(b===h-1||!grid[k+layer]?8:0)|
        (c===0||!grid[k-w]?16:0)|(c===d-1||!grid[k+w]?32:0);
      masks[i/2]=mask;
      for(let j=0;j<6;j++)if(mask&(1<<j)){counts[j]++;total++}
    }
    if(total>2600000||!total)return;
    const starts=new Uint32Array(6),scratch=new Uint32Array(total*2);
    for(let j=1;j<6;j++)starts[j]=starts[j-1]+counts[j-1];
    const next=starts.slice(),stride=[1,-1,layer,-layer,w,-w];
    const dense=original.length<=524288;
    const tones=Array.from({length:6},()=>dense?new Int32Array(original.length):new Map());
    const byFace=Array.from({length:6},()=>new Map());
    function tint(k,side,steps,fallback){
      const map=tones[side],delta=stride[side];
      let r=0,g=0,b=0,weight=0;
      for(let p=0;p<steps&&grid[k];p++,k+=delta){
        const id=(grid[k]&0xffffff)-1;
        let tone=dense?map[id]:map.get(id);
        if(!tone){
          const fs=original[id],known=byFace[side];
          tone=known.get(fs);
          if(tone===undefined){
            tone=fs?.length?surfaceTone(fs,side):0;
            // A completely uncovered surface contributes zero opacity.
            if(!tone)tone=1;
            // The per-id cache is sufficient once this optional alias
            // table fills, including on very wide palettes.
            if(known.size<32768)known.set(fs,tone);
          }
          if(dense)map[id]=tone;else map.set(id,tone);
        }
        const alpha=(tone>>>24)*(1-weight)/255;
        r+=(tone&255)*alpha;g+=(tone>>>8&255)*alpha;b+=(tone>>>16&255)*alpha;
        weight+=alpha;
        if(weight>.997)break;
      }
      if(weight<.01)return fallback;
      return Math.round(r/weight)|(Math.round(g/weight)<<8)|(Math.round(b/weight)<<16)|0xff000000;
    }
    for(let i=0;i<points.length;i+=2){
      const mask=masks[i/2],code=points[i],a=code&1023,b=code>>>20,c=(code>>>10)&1023;
      const k=a+b*layer+c*w,base=points[i+1];
      for(let side=0;side<6;side++)if(mask&(1<<side)){
        const len=side===0?w-a:side===1?a+1:side===2?h-b:side===3?b+1:side===4?d-c:c+1;
        const color=tint(k,side,step===1?Math.min(6,len):1,base);
        const n=next[side]++*2;
        scratch[n]=code;scratch[n+1]=color;
        if(side===3||!(mask&8))points[i+1]=color;
      }
    }
    level.shell={starts,counts,faces:scratch};
  }
  function pack(original,cap){
    const layer=w*d,points=new Uint32Array(2*cap);
    let n=0;
    for(let a=0,i=0;a<h;a++)for(let b=0;b<d;b++)for(let c=0;c<w;c++,i++){
      if(!grid[i])continue;
      if(a&&a<h-1&&b&&b<d-1&&c&&c<w-1&&grid[i+1]&&grid[i-1]&&grid[i+w]&&grid[i-w]&&grid[i+layer]&&grid[i-layer])continue;
      if(n>=points.length)return null;
      const id=(grid[i]&0xffffff)-1;
      let color=colors instanceof Int32Array?colors[id]:colors.get(id);
      if(!color){
        const faces=original[id];
        if(!faces?.length)continue;
        color=draftColor(faces);
        if(colors instanceof Int32Array)colors[id]=color;else colors.set(id,color);
      }
      points[n++]=c|(b<<10)|(a<<20);
      points[n++]=color;
    }
    const outline=[];
    // Two extrema per X run suffice for every linear camera transform.
    for(let i=0;i<n;i+=2){
      const code=points[i],row=code>>>10;
      if(!i||row!==(points[i-2]>>>10)||i+2>=n||row!==(points[i+2]>>>10))outline.push(code);
    }
    return {points:points.slice(0,n),outline:layerHulls(outline),step,ox,oy,oz,w,h,d};
  }
  // On machines without WebGL, reduce the corrected outer colours rather
  // than reselecting a single arbitrary block from each larger voxel.
  function reduceColors(high,low){
    const shift=Math.round(Math.log2(low.step/high.step));
    const p=low.points,q=high.points,sums=new Uint32Array(p.length*2);
    // The grid will not be sampled again after this reduction.
    grid.fill(0);
    for(let i=0;i<p.length;i+=2){
      const n=p[i];
      grid[(n&1023)+w*((n>>>10&1023)+d*(n>>>20))]=i*2+1;
    }
    for(let i=0;i<q.length;i+=2){
      const n=q[i],c=q[i+1];
      const j=grid[((n&1023)>>shift)+w*(((n>>>10&1023)>>shift)+d*((n>>>20)>>shift))]-1;
      if(j<0)continue;
      sums[j]+=c&255;sums[j+1]+=c>>>8&255;sums[j+2]+=c>>>16&255;sums[j+3]++;
    }
    for(let i=0,j=0;i<p.length;i+=2,j+=4){
      const count=sums[j+3];
      if(count)p[i+1]=Math.round(sums[j]/count)|(Math.round(sums[j+1]/count)<<8)|(Math.round(sums[j+2]/count)<<16)|0xff000000;
    }
  }
  function finish(original){
    colors=original.length<=1048576?new Int32Array(original.length):new Map();
    let high,low;
    while(!(high=pack(original,1650000)))shrink();
    if(high.points.length<2048){grid=null;return null}
    shell(high,original);
    low=high;
    if(high.points.length>650000){
      do{shrink()}while(!(low=pack(original,325000)));
      reduceColors(high,low);
    }
    grid=null;
    return {high,low};
  }
  return fine?{grid,w,h,d,step,add}:{add,finish};
}
// Query only neighbouring region bounds. Keep the original file order even
// for overlapping regions: later placements have priority over earlier ones.
function regionLookup(items){
  const touches=(r,x,y,z,X,Y,Z)=>r.x<X&&r.x2>x&&r.y1<Y&&r.y2>y&&r.z<Z&&r.z2>z;
  if(items.length<128)return (x,y,z,X,Y,Z)=>items.filter(r=>touches(r,x,y,z,X,Y,Z));
  const order=Array.from(items.keys());
  function build(start,end){
    let x=Infinity,y1=Infinity,z=Infinity,x2=-Infinity,y2=-Infinity,z2=-Infinity;
    for(let i=start;i<end;i++){
      const r=items[order[i]];
      x=Math.min(x,r.x);y1=Math.min(y1,r.y1);z=Math.min(z,r.z);
      x2=Math.max(x2,r.x2);y2=Math.max(y2,r.y2);z2=Math.max(z2,r.z2);
    }
    const node={x,y1,z,x2,y2,z2,start,end};
    if(end-start>12){
      const w=x2-x,h=y2-y1,d=z2-z;
      const center=w>=d&&w>=h?r=>r.x+r.x2:d>=h?r=>r.z+r.z2:r=>r.y1+r.y2;
      const sorted=order.slice(start,end).sort((a,b)=>center(items[a])-center(items[b]));
      for(let i=0;i<sorted.length;i++)order[start+i]=sorted[i];
      const mid=(start+end)>>>1;
      node.left=build(start,mid);node.right=build(mid,end);
    }
    return node;
  }
  const root=build(0,items.length);
  return (x,y,z,X,Y,Z)=>{
    const found=[];
    function visit(node){
      if(!touches(node,x,y,z,X,Y,Z))return;
      if(node.left){visit(node.left);visit(node.right);return}
      for(let i=node.start;i<node.end;i++){
        const k=order[i];if(touches(items[k],x,y,z,X,Y,Z))found.push(k);
      }
    }
    visit(root);
    return found.sort((a,b)=>a-b).map(i=>items[i]);
  };
}
// Huge files stay bit-packed. A 32³ tile plus a one-block border is the
// only unpacked neighbourhood. Overlaps use the last non-air placement.
function tileRuns(tile,scratch){
  return tile.mesh||(tile.runPage?readRunTile(tile.runPage,scratch):null);
}
function makeLargeScene(lib,data,options,progress=()=>{},cacheLimit=768*1048576,mode='direct'){
  const shard=mode==='part'||mode==='partJS',collector=mode==='collect';
  const refs=[];
  const {base,variantFor,entityVariant,kinds,skip,missing,skipped,simplified}=makeScene(lib,{compilerOnly:true,dataVersion:data.dataVersion,entities:data.entities,textCount:data.textCount},options);
  const T=32,D=T+2,P=D*D;
  const families=new Map();
  let packedPart=null,bitBase=null;
  const shared=mode==='shared';
  const wholeRegion=shared||mode==='single';
  const backend=(mode==='part'||wholeRegion)&&typeof voxelKernel==='function'?voxelKernel({
    block:n=>resolve(packedPart,n),
    sign:(n,x,y,z)=>type({...packedPart.palette[n],nbt:packedPart.tileMap.get((y*packedPart.sz+z)*packedPart.sx+x)}),
    variant(id,key,ptr){
      let mask=0;
      for(let i=0;i<near.length;i++)if(key&(1<<i))mask|=near[i].flag;
      const r=defs[id],v=variantFor(r,mask);
      v.layers=v.faces.reduce((flags,f)=>flags|(f.t.blend?2:1),0);
      if(v.id>=0){
        if(shard)refs[v.id]={def:r.definition,mask};
        else original[v.id]=r.faces;
      }
      const i=ptr>>>2,a=kernel.words;
      a[i]=v.id;a[i+1]=v.ao;a[i+2]=v.faces.length;a[i+3]=v.layers;
    }
  }):null;
  let kernel=backend,kernelTiles=0,allSolidsCull=true;
  const neighboursByMask=new Map();
  const grid=kernel?.grid||new Int32Array(D*P),owners=kernel?.owners||new Uint16Array(grid.length);
  const offsets=dirs=>dirs.map(([x,y,z])=>({d:y*P+z*D+x,flag:neighbourBit(x,y,z)}));
  const near=offsets(axisOffsets),far=offsets(otherOffsets);
  const pos=kernel?.pos||new Uint16Array(T**3),ids=kernel?.ids||new Uint32Array(T**3),ao=kernel?.ao||new Uint32Array(T**3);
  const tiles=[],defs=[null],shapes=new Map(),original=[];
  const runPos=new Uint16Array(T**3),runLength=new Uint8Array(T**3),runIds=new Uint32Array(T**3),runAO=new Uint32Array(T**3);
  // A decoded run buffer is reused for an opaque pass. The translucent
  // merge can hold several tiles at once so it requests an independent copy.
  const runScratch={};
  function getTile(t,retain=false){
    const b=tileRuns(t,retain&&!t.runPage?.span?null:runScratch);
    if(!b)return buildTile(t,false);
    if(!b.lengths)return b;
    const p=retain?new Uint16Array(b.used):pos;
    const shape=retain?new Uint32Array(b.used):ids;
    const shading=b.ao?(retain?new Uint32Array(b.used):ao):null;
    let k=0;
    for(let i=0;i<b.lengths.length;i++){
      const start=b.pos[i],n=b.lengths[i],id=b.ids[i],a=shading?b.ao[i]:0;
      for(let j=0;j<n;j++,k++){
        p[k]=start+j;shape[k]=id;
        if(shading)shading[k]=a;
      }
    }
    return {used:b.used,pos:p,ids:shape,ao:shading};
  }
  const clip=sectionBox(options),limitY=clip.y1;
  const regions=data.packed.filter(r=>(options.region<0||r.region===options.region)&&r.nonAir!==0&&r.origin[1]<limitY).map(r=>{
    const [x,y,z]=r.origin,[sx,sy,sz]=r.size;
    const y1=y+Math.floor((r.first||0)/(sx*sz)),y2=y+Math.floor((r.last??sx*sy*sz-1)/(sx*sz))+1;
    const top=Math.min(limitY,y2);
    return {...r,x,y,z,sx,sy,sz,x2:x+sx,y1:Math.max(y1,clip.y0),y2:top,z2:z+sz,lookup:new Int32Array(r.palette.length)};
  }).filter(r=>r.y1<r.y2&&r.x<clip.x1&&r.x2>clip.x0&&r.z<clip.z1&&r.z2>clip.z0);
  const overlaps=(r,x,y,z,x2,y2,z2)=>r.x<x2&&r.x2>x&&r.y1<y2&&r.y2>y&&r.z<z2&&r.z2>z;
  const findRegions=regionLookup(regions);
  let count=0,entities=0,instances=0,faceCount=0,nonGeometry=0,cacheBytes=0,streamed=0;
  let lx=Infinity,ly=Infinity,lz=Infinity,hx=-Infinity,hy=-Infinity,hz=-Infinity;
  function type(def){
    const r=lib.meshTypes?lib.meshTypes[def]:base(def);
    if(shapes.has(r))return shapes.get(r);
    r.cull=r.faces.reduce((a,f)=>a|f.mask,0);
    r.self=/glass|ice|slime_block|honey_block|nether_portal/.test(r.name);
    r.fullyCulled=r.faces.every(f=>f.mask);
    r.near=r.cull?near.filter(o=>o.flag&r.cull):[];
    r.variants=[];
    const id=defs.length*(r.solid?1:-1);
    if(id>0&&!r.fullyCulled)allSolidsCull=false;
    if(shard)r.definition=def;
    // fill() only writes numerical IDs. If a new ID cannot fit in the
    // fixed WASM type table, keep the filled grid, mesh this tile in JS
    // and continue there. No recompile, lost tiles or second full scene.
    if(kernel&&defs.length>=16384)kernel=null;
    if(kernel){
      let bits=0;
      for(let i=0;i<near.length;i++)if(near[i].flag&r.cull)bits|=1<<i;
      if(r.self&&!families.has(r.name))families.set(r.name,families.size+1);
      kernel.engine.defineType(defs.length,bits,families.get(r.name)||0,r.fullyCulled?1:0);
    }
    defs.push(r);shapes.set(r,id);
    return id;
  }
  const EMPTY=0x7fffffff,SIGN=EMPTY-1,INVISIBLE=EMPTY-2;
  function resolve(r,index){
    const def=r.palette[index];
    if(!def)return EMPTY;
    if(lib.meshTypes)return def<0?INVISIBLE:type(def);
    if(skip.test(def.name))return INVISIBLE;
    if(def.name.endsWith('_sign')&&r.tileMap.size)return SIGN;
    return type(def);
  }
  const oppositeWord=word=>word+((word&4)?-4:4);
  function lookupAt(r,i){
    const bit=i*r.bits,word=Math.floor(bit/32)*4,shift=bit&31;
    let v=r.states.getUint32(oppositeWord(word))>>>shift;
    if(shift+r.bits>32)v|=r.states.getUint32(oppositeWord(word+4))<<(32-shift);
    return r.palette[v&r.mask];
  }
  function blockAt(x,y,z){
    if(x<clip.x0||x>=clip.x1||z<clip.z0||z>=clip.z1)return;
    const possible=regions.length<128?regions:findRegions(x,y,z,x+1,y+1,z+1);
    for(let i=possible.length-1;i>=0;i--){
      const r=possible[i];
      if(!overlaps(r,x,y,z,x+1,y+1,z+1))continue;
      const b=lookupAt(r,((y-r.y)*r.sz+z-r.z)*r.sx+x-r.x);
      if(b&&!skip.test(b.name))return b;
    }
  }
  // Contiguous X runs are decoded directly from Mojang's big-endian longs.
  function fill(r,t,initial,overlap){
    const {sx,sz,bits,mask,states,lookup}=r;
    const x1=Math.max(t.x-1,r.x),x2=Math.min(t.x+t.w+1,r.x2);
    const y1=Math.max(t.y-1,r.y1),y2=Math.min(t.y+t.h+1,r.y2);
    const z1=Math.max(t.z-1,r.z),z2=Math.min(t.z+t.d+1,r.z2);
    if(x1>=x2||y1>=y2||z1>=z2)return false;
    const emptyRun=!r.palette[0]&&32%bits===0?32/bits:0;
    let hit=false;
    const active=t.rows|(t.rows>>>1)|(t.rows<<1);
    for(let y=y1;y<y2;y++){
      if(y>=t.y&&y<t.y+32&&!(active&(1<<(y-t.y))))continue;
      if(y<t.y&&!(t.rows&1)||y===t.y+32&&!(t.rows&0x80000000))continue;
      for(let z=z1;z<z2;z++){
      let k=((y-t.y+1)*D+z-t.z+1)*D+x1-t.x+1;
      if(r.rim){
        const {base,alongZ,codes}=r.rim;
        const row=(y-r.y-base)*(alongZ?sz:sx);
        for(let x=x1;x<x2;x++,k++){
          const index=codes[row+(alongZ?z-r.z:x-r.x)];
          let id=lookup[index];
          if(!id)id=lookup[index]=resolve(r,index);
          if(id===EMPTY||id===INVISIBLE)continue;
          grid[k]=id;hit=true;
          if(overlap)owners[k]=r.region;
        }
        continue;
      }
      if(r.solidFill){
        grid.fill(r.solidFill,k,k+x2-x1);
        if(overlap)owners.fill(r.region,k,k+x2-x1);
        hit=true;continue;
      }
      let i=((y-r.y)*sz+z-r.z)*sx+x1-r.x,bit=i*bits;
      let view=states;
      if(states.pages){
        const page=Math.floor(bit/8388608),start=page*8388608;
        if(bit+(x2-x1)*bits<=start+8388608){
          const p=states.pages[page];
          if(p.constant){
            if(!p.hi&&!p.lo&&!r.palette[0])continue;
          }else{
            if(page!==states.last){
              states.page=p;states.view=states.pool.get(p);states.last=page;
            }
            bit-=start;view=states.view;
          }
        }
      }
      for(let x=x1;x<x2;x++,k++,i++,bit+=bits){
        const word=Math.floor(bit/32)*4,shift=bit&31;
        const wordValue=view.getUint32(oppositeWord(word));
        if(!wordValue&&emptyRun&&!shift){
          x+=emptyRun-1;k+=emptyRun-1;i+=emptyRun-1;bit+=32-bits;
          continue;
        }
        let v=wordValue>>>shift;
        if(shift+bits>32)v|=view.getUint32(oppositeWord(word+4))<<(32-shift);
        const index=v&mask;
        let id=lookup[index];
        if(!id)id=lookup[index]=resolve(r,index);
        if(id===EMPTY)continue;
        if(id===INVISIBLE){
          if(initial&&r===t.r&&x>=t.x&&x<t.x+t.w&&y>=t.y&&y<t.y+t.h&&z>=t.z&&z<t.z+t.d)nonGeometry++;
          continue;
        }
        if(id===SIGN)id=type({...r.palette[index],nbt:r.tileMap.get(i)});
        grid[k]=id;hit=true;
        if(overlap)owners[k]=r.region;
      }
      }
    }
    return hit;
  }
  function buildTile(t,initial){
    const region=t.r,overlap=region.overlap;
    const cutX=t.x<=clip.x0||t.x+t.w>=clip.x1,cutZ=t.z<=clip.z0||t.z+t.d>=clip.z1;
    if(!cutX&&!cutZ&&!overlap&&region.solidInterior&&t.x>region.x&&t.y>region.y1&&t.z>region.z&&
       t.x+t.w<region.x2&&t.y+t.h<region.y2&&t.z+t.d<region.z2){
      // Only interior tiles qualify. Boundary tiles still account for bounds.
      if(initial)count+=t.w*t.h*t.d;
      return null;
    }
    grid.fill(0);
    for(const r of region.neighbours){
      let filled;
      if(kernel&&r===packedPart&&bitBase!=null){
        const x=t.x-r.x,y=t.y-r.y,z=t.z-r.z;
        const bit=((y*r.sz+z)*r.sx+x)*r.bits-bitBase;
        const result=kernel.engine.fill(r.sx,r.sz,x,y,z,t.w,t.h,t.d,r.y1-r.y,r.y2-r.y,r.bits,bit,t.rows,overlap?r.region:-1);
        nonGeometry+=result>>>1;filled=result&1;
      }else filled=fill(r,t,initial,overlap);
      if(!filled&&r===region)return null;
    }
    // Remove the cut-away half including its halo *before* generating
    // face masks. Otherwise internal walls are invisible at tile borders.
    if(cutX){
      const a=Math.min(D,Math.max(0,clip.x0-t.x+1)),b=Math.max(0,Math.min(D,clip.x1-t.x+1));
      for(let j=0;j<P;j++){
        const base=j*D;
        if(a>0)grid.fill(0,base,base+a);
        if(b<D)grid.fill(0,base+b,base+D);
      }
    }
    if(cutZ){
      const a=Math.min(D,Math.max(0,clip.z0-t.z+1))*D,b=Math.max(0,Math.min(D,clip.z1-t.z+1))*D;
      for(let j=0;j<D;j++){
        const base=j*P;
        if(a>0)grid.fill(0,base,base+a);
        if(b<P)grid.fill(0,base+b,base+P);
      }
    }
    const priorFaces=faceCount;
    let used=0,maxID=0,hasAO=false,layers=0;
    if(kernel){
      used=kernel.engine.mesh(t.w,t.h,t.d,t.rows,overlap?t.r.region:-1,allSolidsCull&&!shared?1:0);
      kernelTiles++;
      const s=kernel.stats;
      if(s[4]){
        maxID=s[1];hasAO=s[2]!==0;layers=s[3];count+=s[4];
        lx=Math.min(lx,t.x+s[5]);ly=Math.min(ly,t.y+s[6]);lz=Math.min(lz,t.z+s[7]);
        hx=Math.max(hx,t.x+s[8]);hy=Math.max(hy,t.y+s[9]);hz=Math.max(hz,t.z+s[10]);
        faceCount+=s[11]>>>0;
      }
    }else for(let y=0;y<t.h;y++)if(t.rows&(1<<y))for(let z=0;z<t.d;z++){
      let k=(y+1)*P+(z+1)*D+1;
      for(let x=0;x<t.w;x++,k++){
        const id=grid[k];
        if(!id||(overlap&&owners[k]!==t.r.region))continue;
        if(initial){
          count++;
          lx=Math.min(lx,x+t.x);ly=Math.min(ly,y+t.y);lz=Math.min(lz,z+t.z);
          hx=Math.max(hx,x+t.x);hy=Math.max(hy,y+t.y);hz=Math.max(hz,z+t.z);
        }
        const r=defs[Math.abs(id)];
        if(r.fullyCulled&&grid[k-1]>0&&grid[k+1]>0&&grid[k-D]>0&&grid[k+D]>0&&grid[k-P]>0&&grid[k+P]>0)continue;
        // A block needs at most 64 combinations of its six direct neighbours.
        // Only expand that small index to a 27-bit mask on the first use.
        let key=0;
        for(let i=0;i<r.near.length;i++){
          const n=grid[k+r.near[i].d];
          if(n>0||(n<0&&r.self&&defs[-n].name===r.name))key|=1<<i;
        }
        let variant=r.variants[key];
        if(!variant){
          let mask=0;
          for(let j=0;j<r.near.length;j++)if(key&(1<<j))mask|=r.near[j].flag;
          variant=r.variants[key]=variantFor(r,mask);
          let neighbours=neighboursByMask.get(variant.ao);
          if(!neighbours){
            neighbours=far.filter(o=>o.flag&variant.ao);
            neighboursByMask.set(variant.ao,neighbours);
          }
          variant.neighbours=neighbours;
          variant.layers=variant.faces.reduce((flags,f)=>flags|(f.t.blend?2:1),0);
          if(variant.id>=0)original[variant.id]=r.faces;
          if(shard&&variant.id>=0)refs[variant.id]={def:r.definition,mask};
        }
        if(variant.id<0)continue;
        let adj=0;
        for(let i=0;i<variant.neighbours.length;i++){
          const o=variant.neighbours[i];
          if(grid[k+o.d]>0)adj|=o.flag;
        }
        if(adj)hasAO=true;
        if(initial){faceCount+=variant.faces.length;layers|=variant.layers}
        pos[used]=(y<<10)|(z<<5)|x;ids[used]=variant.id;ao[used++]=adj;
        maxID=Math.max(maxID,variant.id);
      }
    }
    if(!used)return null;
    if(initial){t.layers=layers;t.faceCount=faceCount-priorFaces}
    const bytes=(maxID<65536?4:6)+(hasAO?4:0);
    const size=used*bytes;
    if(initial&&used>=64){
      let runs=0;
      for(let i=0;i<used;){
        const p=pos[i],id=ids[i],adj=ao[i],start=i;
        const end=Math.min(used,i+32-(p&31));
        i++;
        while(i<end&&pos[i]===p+i-start&&ids[i]===id&&ao[i]===adj)i++;
        runPos[runs]=p;runLength[runs]=i-start;
        runIds[runs]=id;runAO[runs]=adj;runs++;
      }
      const packedSize=runs*(bytes+1);
      if(packedSize<size*.90&&cacheBytes+packedSize<=cacheLimit){
        cacheBytes+=packedSize;
        t.mesh={used,pos:runPos.slice(0,runs),lengths:runLength.slice(0,runs),
          ids:maxID<65536?new Uint16Array(runIds.subarray(0,runs)):runIds.slice(0,runs),ao:hasAO?runAO.slice(0,runs):null};
        return {used,pos,ids,ao:hasAO?ao:null};
      }
    }
    if(initial&&cacheBytes+size>cacheLimit){
      // The tile can always be regenerated from the original packed file.
      streamed++;
      return {used,pos,ids,ao:hasAO?ao:null};
    }
    if(initial)cacheBytes+=size;
    return {used,pos:pos.slice(0,used),ids:maxID<65536?new Uint16Array(ids.subarray(0,used)):ids.slice(0,used),
      ao:hasAO?ao.slice(0,used):null};
  }

  // Only a bounded sample crosses the worker boundary during interaction.
  // It is never used to generate the stationary preview or exported PNG.
  const complex=shared||regions.some(r=>r.palette.length>4096);
  const surfaceRegions=!shard&&options.cut!=null?regions.map(r=>({...r,x:Math.max(r.x,clip.x0),z:Math.max(r.z,clip.z0),
    x2:Math.min(r.x2,clip.x1),z2:Math.min(r.z2,clip.z1)})):regions;
  // A mixed block/entity scene has no terrain-only overview. When the
  // entire scene fits, preserve every placement (including off-grid XYZ)
  // so WebGL can draw an exact preview instead of an enlarged sample.
  const mixedSize=(data.blocks?.length||0)+(data.entityCount??data.entities.length);
  const textHeavy=!shard&&mixedSize<=350000&&regions.some(r=>r.tileMap?.size>=256);
  const exactMixed=!shard&&(textHeavy||data.entityCount||data.entities.length)&&mixedSize<=350000;
  const cap=exactMixed?Math.max(120000,mixedSize):120000;
  const overview=!shard&&!(exactMixed&&!complex)&&makeOverview(surfaceRegions,complex);
  const xyz=new Float64Array(3*cap),draftIds=new Uint32Array(cap),draftAO=new Uint32Array(cap);
  let seed=18708431,pick=0,weight=1;
  function random(){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    return (seed+.5)/4294967296;
  }
  function sample(t,b){
    if(overview){
      if(b.pos)overview.add(t,b);
      instances+=b.used;
    }else sampleRuns(t,b);
  }
  function sampleRuns(t,b){
    // Reservoir sampling with a geometrically distributed skip. The complete
    // mesh stays compressed: even long uniform runs only need to be visited
    // if a placement in that run was actually chosen for the moving preview.
    const start=instances;
    instances+=b.used;
    let run=0,base=start;
    while(pick<instances){
      const n=pick<cap?pick:Math.floor(random()*cap),j=n*3;
      let i=pick-start;
      if(b.xyz){
        xyz[j]=b.xyz[3*i];xyz[j+1]=b.xyz[3*i+1];xyz[j+2]=b.xyz[3*i+2];
      }else{
        let p;
        if(b.lengths){
          while(base+b.lengths[run]<=pick)base+=b.lengths[run++];
          i=run;p=b.pos[i]+pick-base;
        }else p=b.pos[i];
        xyz[j]=t.x+(p&31);xyz[j+1]=t.y+(p>>>10);xyz[j+2]=t.z+((p>>>5)&31);
      }
      draftIds[n]=b.ids[i];draftAO[n]=b.ao?b.ao[i]:0;
      pick++;
      if(pick>=cap){
        weight*=Math.exp(Math.log(random())/cap);
        pick+=Math.floor(Math.log(random())/Math.log1p(-weight));
      }
    }
  }
  let done=0,last=-1;
  for(const r of regions){
    r.startY=r.y+Math.floor((r.y1-r.y)/T)*T;
    r.startX=r.x+Math.floor(Math.max(0,clip.x0-r.x)/T)*T;r.endX=Math.min(r.x2,clip.x1);
    r.startZ=r.z+Math.floor(Math.max(0,clip.z0-r.z)/T)*T;r.endZ=Math.min(r.z2,clip.z1);
  }
  const total=regions.reduce((n,r)=>n+Math.ceil((r.endX-r.startX)/T)*Math.ceil((r.y2-r.startY)/T)*Math.ceil((r.endZ-r.startZ)/T),0);
  for(const r of regions){
    if(r.uniform!=null){
      const id=resolve(r,r.uniform);
      if(id>0&&defs[id]?.fullyCulled)r.solidFill=id;
    }
    if(r.filled){
      r.solidInterior=r.filled.every(index=>{
        const id=resolve(r,index);
        return id>0&&!!defs[id]?.fullyCulled;
      });
    }
  }
  for(const r of regions){
    r.neighbours=findRegions(r.x-1,r.y1-1,r.z-1,r.x2+1,r.y2+1,r.z2+1);
    r.overlap=r.neighbours.some(b=>b!==r&&overlaps(b,r.x,r.y1,r.z,r.x2,r.y2,r.z2));
  }
  const byID=collector?new Map(regions.map(r=>[r.region,r])):null;
  if(collector)return {consume,finish};
  for(const r of regions){
    if(shard&&!r.work)continue;
    if(kernel){packedPart=r;bitBase=prepareVoxel(kernel,r,wholeRegion)}
    const yEnd=shard?r.work[1]:r.y2;
    for(let y=shard?r.work[0]:r.startY;y<yEnd;y+=T)for(let z=r.startZ;z<r.endZ;z+=T)for(let x=r.startX;x<r.endX;x+=T){
      const percent=Math.floor(100*done++/total);
      if(percent!==last){last=percent;progress(percent)}
      const rows=r.rows?r.rows[(((y-r.y)/T)*r.tz+(z-r.z)/T)*r.tx+(x-r.x)/T]:-1;
      if(!rows)continue;
      const t={x,y,z,r,rows,w:Math.min(T,r.x2-x),h:Math.min(T,r.y2-y),d:Math.min(T,r.z2-z)};
      const b=buildTile(t,true);
      if(!b)continue;
      if(!shard)sample(t,b);
      if(shard&&streamed)throw Error('单批网格超过并行处理预算');
      if(b.pos!==pos)t.mesh=b;
      tiles.push(t);
    }
    for(const part of r.neighbours){
      const states=part.states;
      if(states.pages){states.last=-1;states.view=states.page=null}
    }
  }
  if(backend)backend.callbacks=null;
  if(shard){
    return packMeshPart(tiles,refs,{fast:!!kernel,lx,ly,lz,hx,hy,hz,count,faceCount,nonGeometry,missing:[...missing]});
  }
  // Regenerate any uncached tiles from their own source pages. The shared
  // kernel workspace can be reused immediately by the next scene.
  kernel=null;packedPart=null;
  function consume(packet){
    const {stats,refs,info,positions,identifiers,lengths,shade}=packet;
    count+=stats.count;faceCount+=stats.faceCount;nonGeometry+=stats.nonGeometry;
    lx=Math.min(lx,stats.lx);ly=Math.min(ly,stats.ly);lz=Math.min(lz,stats.lz);
    hx=Math.max(hx,stats.hx);hy=Math.max(hy,stats.hy);hz=Math.max(hz,stats.hz);
    for(const name of stats.missing)missing.add(name);
    const map=new Uint32Array(refs.length);
    for(let i=0;i<refs.length;i++){
      const {def,mask}=refs[i],r=base(def),v=variantFor(r,mask);
      if(v.id<0)throw Error('分区模型合并失败');
      map[i]=v.id;original[v.id]=r.faces;
    }
    const local=identifiers.BYTES_PER_ELEMENT===2&&kinds.length>65535?new Uint32Array(identifiers.length):identifiers;
    for(let i=0;i<identifiers.length;i++)local[i]=map[identifiers[i]];
    const bytes=positions.byteLength+local.byteLength+lengths.byteLength+shade.byteLength;
    const keep=cacheBytes+bytes<=cacheLimit;
    if(keep)cacheBytes+=bytes;
    let p=0,l=0,a=0;
    for(let i=0;i<info.length;i+=8){
      const r=byID.get(info[i]),x=info[i+1],y=info[i+2],z=info[i+3],rows=info[i+4],layers=info[i+5],used=info[i+6],n=Math.abs(info[i+7]);
      const t={x,y,z,r,rows,layers:layers&3,faceCount:layers>>>2,w:Math.min(T,r.x2-x),h:Math.min(T,r.y2-y),d:Math.min(T,r.z2-z)};
      const b=t.mesh={used,pos:positions.subarray(p,p+n),ids:local.subarray(p,p+n),ao:null};
      if(info[i+7]<0){b.ao=shade.subarray(a,a+n);a+=n}
      if(n<used){b.lengths=lengths.subarray(l,l+n);l+=n}
      p+=n;
      sample(t,b);
      if(!keep){t.mesh=null;streamed++}
      tiles.push(t);
    }
  }
  return finish();
  function finish(){
  if(collector)tiles.sort((a,b)=>a.r.region-b.r.region||a.y-b.y||a.z-b.z||a.x-b.x);
  let batch;
  const firstEntityTile=tiles.length;
  function place(x,y,z,variant){
    if(!batch||batch.used===batch.ids.length){
      const size=Math.min(8192,data.entityCount??data.entities.length);
      batch={xyz:new Float64Array(size*3),ids:new Uint32Array(size),used:0};
      tiles.push({mesh:batch});
    }
    batch.xyz.set([x,y,z],3*batch.used);batch.ids[batch.used++]=variant.id;
    faceCount+=variant.faces.length;
  }
  let textCount=0,textRadius=0;
  if(options.entities||options.textDisplays){
    for(const e of data.entities){
      if(e.name==='minecraft:text_display'?options.textDisplays===false:!options.entities)continue;
      if(e.name==='minecraft:block_display')continue;
      if((options.region>=0&&e.region!==options.region)||!sectionIncludes(options,e)||!Number.isFinite(e.x+e.y+e.z)||Math.max(Math.abs(e.x),Math.abs(e.y),Math.abs(e.z))>1e9)continue;
      const variant=entityVariant(e,blockAt);
      if(!variant)continue;
      if(!count){
        lx=Math.min(lx,e.x);ly=Math.min(ly,e.y);lz=Math.min(lz,e.z);
        hx=Math.max(hx,e.x);hy=Math.max(hy,e.y);hz=Math.max(hz,e.z);
      }
      place(e.x,e.y,e.z,variant);entities++;
      if(variant.textDisplay)textCount++;
    }
  }
  if(textCount)for(let i=firstEntityTile;i<tiles.length;i++){
    const {removed,radius}=compactTextBatch(tiles[i].mesh,kinds);
    textRadius=Math.max(textRadius,radius);faceCount-=removed;
  }
  const display=data.displayCount&&options.displays!==false?
    compileDisplays(data,options,base,variantFor,skip,skipped,place):null;
  const displays=display?.count||0;
  for(let i=firstEntityTile;i<tiles.length;i++)sample(tiles[i],tiles[i].mesh);
  const mid=count||entities?[(lx+hx)*.5,(ly+hy)*.5,(lz+hz)*.5]:
    displays?display.lo.map((v,i)=>(v+display.hi[i])*.5):[0,0,0];
  const displayRadius=displays?8+mid.reduce((n,v,i)=>n+Math.max(Math.abs(display.lo[i]-v),Math.abs(display.hi[i]-v)),0):0;
  const stack=display?.stack?buildDisplayStack(display.stack,mid):null;
  const dense=display?.dense?.build(mid,{tiles,kinds,lib,count,instances,entities});
  const facts={mid,instances,faceCount,count,entities,hasFacing:!!display?.hasFacing,textCount,textRadius,displays,displayRadius,nonGeometry,missing:[...missing],skipped:[...skipped],simplified:[...simplified],cacheBytes,streamed,tileCount:tiles.length,kernelTiles};
  const used=dense?.includesTiles?0:Math.min(instances,cap);
  // Send exactly one interaction representation. Structured-cloning the
  // unused graph of a 20k-state palette can cost more than the entire mesh.
  const draft={kinds:[],textCount,textRadius,mid,batches:[],instances:0,faceCount:0,grow:Math.min(6,Math.pow(Math.max(1,instances/cap),.37))};
  if(overview&&!entities&&!displays&&(instances>cap||complex))draft.overview=overview.finish(original);
  if(!draft.overview&&used){
    // A full shell and a random sample are mutually exclusive. Visit the
    // compressed runs for sampling only when a shell was unavailable.
    if(overview){
      instances=0;
      for(const t of tiles)sampleRuns(t,t.mesh||getTile(t));
      if(instances!==facts.instances)throw Error('预览采样与方块数量不符');
    }
    const remap=new Map(),mapped=new Uint32Array(used);
    // Multiple NBT messages share the board and many of their projected
    // line quads. Bound both the reference list and the actual clone cost.
    const sharedSigns=textHeavy&&instances<=cap&&faceCount<=2500000?new Set():null;
    let cost=0;
    for(let i=0;i<used;i++){
      const id=draftIds[i],fs=(instances>cap&&original[id])||kinds[id].faces;
      let n=remap.get(fs);
      if(n==null){
        cost+=fs.length;
        if(sharedSigns)for(const f of fs)sharedSigns.add(f);
        const tooMany=sharedSigns?(cost>300000||sharedSigns.size>64000||remap.size>=20000):(cost>32000||remap.size>=4096);
        if(tooMany&&typeof textureMean==='function'){
          draft.overview=sparseDraft(xyz,draftIds,kinds,used);
          draft.kinds.length=0;draft.faceCount=0;break;
        }
        n=draft.kinds.length;draft.kinds.push({faces:fs});remap.set(fs,n);
      }
      mapped[i]=n;draft.faceCount+=fs.length;
    }
    if(!draft.overview){
      draft.instances=used;
      // The fallback rasterizer reserves 14 bits per placement in a batch.
      for(let i=0;i<used;i+=16384){
        const end=Math.min(used,i+16384);
        draft.batches.push({xyz:xyz.slice(i*3,end*3),ids:mapped.slice(i,end),bits:draftAO.slice(i,end),used:end-i,lo:ly,hi:hy});
      }
    }
  }
  draft.displayRadius=displayRadius;
  if(dense){
    display.dense.preview(draft);
    facts.instances+=dense.count;facts.faceCount+=dense.count*6;
    facts.displayMode=dense.kind;
    facts.displayBytes=dense.buffers.reduce((sum,a)=>sum+(a?.byteLength||0),0);
    facts.picture=dense.kind==='sheet'&&!count&&!entities;
  }
  if(stack){
    addDisplayPreview(draft,display.stack);
    facts.instances+=stack.count;facts.faceCount+=stack.count*6;
    facts.stackCount=stack.count;
  }
  // Once all geometry is cached the full page cache is no longer needed.
  if(!streamed)for(const r of regions)if(r.states.pages){
    r.states.last=-1;r.states.view=r.states.page=null;
    r.states.pool.hot.clear();
  }
  const proxy={...facts,large:true,draft,kinds:draft.kinds,batches:draft.batches,motion:draft};
  const high=draft.overview?.high;
  const refine=high?.shell&&high.step>1&&!streamed&&!entities&&!displays&&typeof fineShell==='function'?
    (task,budget)=>fineShell(surfaceRegions,tiles,original,high.step/2,budget,task):null;
  return {...facts,tiles:dense?.includesTiles?[]:tiles,kinds:dense?.includesTiles?[]:kinds,getTile,proxy,stack,dense,refine};
  }
}
