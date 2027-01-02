'use strict';
// Volumetric glass stress case. All boxes have a common interior point.
// Sweeping each outward direction, previous boxes extend at least as far
// along the normal. In each quadrant their footprints are rectangles from
// the common point to (u,v). At fixed u we maintain the K highest v's.
// A portion covered by K earlier volumes is invisible from *every* angle:
// a ray entering it already crossed K front faces, or hit a solid first.
// Threshold is derived from the weakest texel, never a fixed entity quota.
function compileOverlap({selection,lo,hi,count,base},commonMin,commonMax){
  const {states}=selection;
  if(!states.every(s=>/^minecraft:[a-z_]+_stained_glass$/.test(s.name)))return null;
  const atlas=new Uint32Array(256*states.length),rgba=new Uint8Array(atlas.buffer);
  let alpha=255;
  for(let k=0;k<states.length;k++){
    const {faces}=base(states[k]),t=faces[0]?.t;
    if(faces.length!==6||!t?.blend||t.w!==16||t.h!==16||!faces.every(f=>f.t===t))return null;
    rgba.set(t.rgba,k*1024);
    for(let i=3;i<t.rgba.length;i+=4)alpha=Math.min(alpha,t.rgba[i]);
  }
  if(!alpha)return null;
  const limit=Math.max(1,Math.ceil(Math.log(.00001)/Math.log(1-alpha/255)));
  if(limit>128)return null;
  let model,previewLow=lo,previewHigh=hi;
  return {
    build(mid,scene){
      const {low,high}=denseBounds(lo,hi,mid);
      const center=commonMin.map((x,i)=>Math.fround((x+commonMax[i])*.5-mid[i]));
      const extra=ordinaryGlass(scene);
      const boxes=new Float32Array(8*(count+(extra?.count||0))),bits=new Uint32Array(boxes.buffer);
      let j=0;
      selection.visit((x,y,z,w,h,d,slot)=>{
        boxes[j]=x-mid[0];boxes[j+1]=y-mid[1];boxes[j+2]=z-mid[2];bits[j+3]=slot;
        boxes[j+4]=x+w-mid[0];boxes[j+5]=y+h-mid[1];boxes[j+6]=z+d-mid[2];j+=8;
      });
      let colors=atlas;
      if(extra){
        colors=new Uint32Array(atlas.length+extra.textures.length*256);
        colors.set(atlas);
        const bytes=new Uint8Array(colors.buffer);
        extra.textures.forEach((t,i)=>bytes.set(t.rgba,atlas.byteLength+i*1024));
        extra.each((x,y,z,id)=>{
          boxes[j]=x-mid[0];boxes[j+1]=y-mid[1];boxes[j+2]=z-mid[2];
          bits[j+3]=states.length+id;
          for(let k=0;k<3;k++){
            boxes[j+4+k]=boxes[j+k]+1;
            low[k]=Math.min(low[k],boxes[j+k]);high[k]=Math.max(high[k],boxes[j+4+k]);
          }
          j+=8;
        });
        previewLow=low.map((v,i)=>v+mid[i]);previewHigh=high.map((v,i)=>v+mid[i]);
      }
      const {clips,ranges}=overlapSurfaces(boxes,center,limit,count);
      const live=overlapCompact(boxes,clips);
      return model={kind:'overlap',count,low,high,limit,boxes:live,bits:new Uint32Array(live.buffer),clips,ranges,atlas:colors,
        includesTiles:!!extra,buffers:[live,null,clips,colors]};
    },
    preview(draft){
      const faces=denseBoxModel(base).map(f=>overlapPreviewFace(model,f));
      densePreviewBox(draft,previewLow,previewHigh,faces);
    }
  };
}
// A small ordinary glass grid can sit inside the volume. Keep its complete
// faces in the same three streams. This avoids overflowing the generic
// per-pixel fragment buffer and retrying hundreds of single-row strips.
function ordinaryGlass(scene){
  if(!scene?.count||scene.entities||scene.count>32768||scene.instances!==scene.count)return null;
  const {kinds,tiles,lib,count}=scene;
  const valid=new Set();
  for(const [path,t] of lib.atlas)if(/^block\/[a-z_]+_stained_glass$/.test(path)&&t.w===16&&t.h===16)valid.add(t);
  const textures=[];
  for(const {faces} of kinds){
    const t=faces[0]?.t;
    if(faces.length!==6||!valid.has(t)||!faces.every(f=>f.t===t))return null;
    textures.push(t);
  }
  if(tiles.some(t=>!t.mesh?.pos||t.mesh.ao))return null;
  function each(accept){
    for(const t of tiles){
      const {pos,ids,lengths,used}=t.mesh;
      for(let i=0,n=lengths?.length??used;i<n;i++){
        const p=pos[i],m=lengths?lengths[i]:1;
        for(let k=0;k<m;k++)accept(t.x+(p&31)+k,t.y+(p>>>10),t.z+((p>>>5)&31),ids[i]);
      }
    }
  }
  return {count,each,textures};
}
// Stable numeric ordering of one float component; two 16-bit passes.
// Stable ties retain the input order for exactly coincident panes.
function overlapOrder(bits,slot,reverse,ids,scratch,keys,bins){
  const mask=reverse?-1:0;
  bins.fill(0);
  for(let i=0,j=slot;i<ids.length;i++,j+=8){
    const b=bits[j],k=keys[i]=(b^((b>>31)|0x80000000)^mask)>>>0;
    bins[k&65535]++;bins[65536+(k>>>16)]++;
  }
  let x=0,y=0;
  for(let i=0;i<65536;i++){
    const a=bins[i],b=bins[65536+i];bins[i]=x;bins[65536+i]=y;x+=a;y+=b;
  }
  for(let i=0;i<ids.length;i++)scratch[bins[keys[i]&65535]++]=i;
  for(let i=0;i<ids.length;i++){
    const id=scratch[i];ids[bins[65536+(keys[id]>>>16)]++]=id;
  }
}
// Clips can reference a small fraction of the input boxes. Keep their
// exact uncut UV bases, in original order. Offsets are in 8-word units.
function overlapCompact(boxes,clips){
  const remap=new Uint32Array(boxes.length/8);
  let live=0;
  for(let i=5;i<clips.length;i+=6){
    const k=clips[i]/8;
    if(!remap[k]){remap[k]=1;live++}
  }
  if(live===remap.length)return boxes;
  const result=new Float32Array(live*8),dst=new Uint32Array(result.buffer),src=new Uint32Array(boxes.buffer);
  for(let k=0,j=0;k<remap.length;k++)if(remap[k]){
    remap[k]=j;
    for(let h=0;h<8;h++)dst[j++]=src[k*8+h];
  }
  for(let i=5;i<clips.length;i+=6)clips[i]=remap[clips[i]/8];
  return result;
}
function overlapSurfaces(boxes,center,limit,count){
  const bits=new Uint32Array(boxes.buffer);
  const ids=new Uint32Array(count),tmp=new Uint32Array(count),keys=new Uint32Array(count),bins=new Uint32Array(131072);
  const ranges=[0];
  let out=new Float32Array(6*32768),size=0;
  // Store only the clipped coverage; sample UVs from the unclipped box.
  function emit(j,z,u0,v0,u1,v1){
    if(size===out.length){
      if(size>=6*4194304)throw Error('透明展示实体的相交面过多，请按材质或子区域筛选。');
      const a=new Float32Array(out.length*2);a.set(out);out=a;
    }
    out[size++]=z;out[size++]=Math.min(u0,u1);out[size++]=Math.min(v0,v1);
    out[size++]=Math.max(u0,u1);out[size++]=Math.max(v0,v1);out[size++]=j;
  }
  function quadrant(a,b,c,su,sv){
    const u=su*center[b],v=sv*center[c],bu=b+(su>0?4:0),cv=c+(sv>0?4:0);
    const ends=[Infinity],values=[new Float32Array(limit).fill(v)],spare=[];
    // At any fixed u, the Kth height can only rise as we sweep. Cache
    // conservative rectangles using actual frontier ends. The bucket
    // selects a hint, never a rounded geometric bound.
    const cap=256,step=cap/Math.max(1e-12,2*(su*boxes[ids[0]*8+bu]-u));
    const height=new Float32Array(cap),edge=new Float32Array(cap).fill(-Infinity);
    for(let i=0;i<count;i++){
      const j=ids[i]*8,U=su*boxes[j+bu],V=sv*boxes[j+cv];
      if(!(U>u&&V>v))continue;
      const index=Math.min(cap-1,Math.floor((U-u)*step));
      if(U<=edge[index]&&V<=height[index])continue;
      let l=0,r=ends.length-1;
      while(l<r){
        const m=(l+r)>>>1;
        if(ends[m]<U)l=m+1;else r=m;
      }
      height[index]=values[l][limit-1];edge[index]=ends[l];
      if(height[index]>=V)continue;
      if(ends[l]!==U){
        const copy=spare.pop()||new Float32Array(limit);
        copy.set(values[l]);ends.splice(l,0,U);values.splice(l,0,copy);
      }
      let end=U,threshold=values[l][limit-1],start=U;
      for(;l>=0;l--){
        const top=values[l],lower=top[limit-1];
        if(lower>=V)break;
        // The Kth frontier rises monotonically as u approaches the
        // center. Start a new strip after a 16x drop in visible height.
        // Extra coverage is wholly behind K earlier surfaces. Intervals of
        // this face stay disjoint, so its alpha is never applied twice.
        if(V-lower<(V-threshold)/16){
          emit(j,boxes[j+a],su*start,sv*threshold,su*end,sv*V);
          end=start;threshold=lower;
        }
        start=l?ends[l-1]:u;
        let t=limit-1;
        for(;t>0&&top[t-1]<V;t--)top[t]=top[t-1];
        top[t]=V;
        // Adjacent equal profiles describe a single interval. Keeping the
        // frontier compact is essential for a long sequence of nested boxes.
        if(ends.length>l+1&&top[0]===values[l+1][0]&&top[limit-1]===values[l+1][limit-1]){
          let equal=true;
          for(let k=1;k<limit-1;k++)if(top[k]!==values[l+1][k]){equal=false;break}
          if(equal){spare.push(top);ends.splice(l,1);values.splice(l,1)}
        }
      }
      emit(j,boxes[j+a],su*start,sv*threshold,su*end,sv*V);
    }
  }
  // Each quadrant is initially ordered. Merge all four after clipping.
  for(let face=0;face<6;face++){
    const axis=face>>1,rev=face&1,a=axis+(rev?4:0),b=(axis+1)%3,c=(axis+2)%3;
    overlapOrder(bits,a,rev,ids,tmp,keys,bins);
    const first=size;
    for(const su of [-1,1])for(const sv of [-1,1])quadrant(a,b,c,su,sv);
    for(let j=count*8;j<boxes.length;j+=8)emit(j,boxes[j+a],boxes[j+b],boxes[j+c],boxes[j+4+b],boxes[j+4+c]);
    const order=new Uint32Array((size-first)/6);
    for(let k=0;k<order.length;k++)order[k]=first+k*6;
    order.sort((i,j)=>(rev?out[j]-out[i]:out[i]-out[j])||out[i+5]-out[j+5]);
    const sorted=new Float32Array(size-first);
    for(let i=0,k=0;i<order.length;i++){
      const j=order[i];for(let h=0;h<6;h++)sorted[k++]=out[j+h];
    }
    out.set(sorted,first);ranges.push(size);
  }
  return {clips:out.slice(0,size),ranges};
}

// For rays parallel to n, B*|nA|-A*sign(nA)*nB is constant (likewise C).
// In this sheared coordinate system each face perpendicular to A projects
// as an axis-aligned rectangle. Cells keep the global near-to-far ordering.
// Neither zoom, pan, image dimensions nor export strips change this index.
function overlapGrid(view,dim=128){
  const {low,high,clips:q,ranges}=view.dense,n=[view.nx,view.ny,view.nz];
  const area=dim*dim,offset=24,total=area*3;
  const counts=new Uint32Array(total),rect=new Uint32Array(q.length/6),coeffs=new Float32Array(offset);
  const sizes=[];
  let references=0;
  for(let a=0;a<3;a++){
    const b=(a+1)%3,c=(a+2)%3,axis=Math.abs(n[a]);
    if(axis<1e-8)continue;
    const face=a*2+(n[a]>0?1:0),start=ranges[face],end=ranges[face+1],base=a*area;
    const k=1+6*a;
    for(const [p,h] of [[b,k],[c,k+3]]){
      const shear=-n[p]*Math.sign(n[a]);
      const min=axis*low[p]+Math.min(shear*low[a],shear*high[a]);
      const max=axis*high[p]+Math.max(shear*low[a],shear*high[a]);
      const mult=dim/Math.max(max-min,1e-15);
      coeffs[h]=axis*mult;coeffs[h+1]=shear*mult;coeffs[h+2]=-min*mult;
    }
    const A=coeffs[k],B=coeffs[k+1],C=coeffs[k+2],D=coeffs[k+3],E=coeffs[k+4],F=coeffs[k+5];
    sizes.push({start,end,base});
    for(let j=start;j<end;j+=6){
      const ux=B*q[j]+C,vy=E*q[j]+F;
      const x0=Math.max(0,Math.min(dim-1,Math.floor(A*q[j+1]+ux-.001)));
      const y0=Math.max(0,Math.min(dim-1,Math.floor(D*q[j+2]+vy-.001)));
      const x1=Math.max(0,Math.min(dim-1,Math.floor(A*q[j+3]+ux+.001)));
      const y1=Math.max(0,Math.min(dim-1,Math.floor(D*q[j+4]+vy+.001)));
      references+=(x1-x0+1)*(y1-y0+1);
      if(references>12000000&&dim>1)return overlapGrid(view,dim>>1);
      rect[j/6]=x0|(y0<<8)|(x1<<16)|(y1<<24);
      for(let y=y0,r=base+y0*dim;y<=y1;y++,r+=dim)for(let x=x0;x<=x1;x++)counts[r+x]++;
    }
  }
  const cells=new Uint32Array(offset+total+1+references);
  cells.set(new Uint32Array(coeffs.buffer));cells[0]=dim;
  let p=offset+total+1;
  for(let i=0;i<total;i++){
    const n=counts[i];
    cells[offset+i]=counts[i]=p;p+=n;
  }
  cells[offset+total]=p;
  for(const {start,end,base} of sizes)for(let j=start;j<end;j+=6){
    const box=rect[j/6],x0=box&255,y0=(box>>>8)&255,x1=(box>>>16)&255,y1=box>>>24;
    for(let y=y0,r=base+y0*dim;y<=y1;y++,r+=dim)for(let x=x0;x<=x1;x++)cells[counts[r+x]++]=j;
  }
  return cells;
}
function overlapTexel(dense,axis,positive,j,u,v){
  const {bits,boxes,atlas}=dense,b=(axis+1)%3,c=(axis+2)%3;
  u=(u-boxes[j+b])/(boxes[j+4+b]-boxes[j+b]);v=(v-boxes[j+c])/(boxes[j+4+c]-boxes[j+c]);
  const s=axis===0?(positive?1-v:v):axis===1?v:positive?u:1-u;
  const t=axis===0?1-u:axis===1?(positive?u:1-u):1-v;
  return atlas[bits[j+3]*256+Math.min(15,Math.max(0,s*16|0))+16*Math.min(15,Math.max(0,t*16|0))];
}
// A moving camera uses six precomposited axial views. The still renderer
// instead merges the three visible streams at each sample in actual depth.
function overlapPreviewFace(dense,f){
  const {low,high,ranges,clips:q}=dense;
  const a=f.n.findIndex(x=>Math.abs(x)===1),b=(a+1)%3,c=(a+2)%3;
  const positive=f.n[a]>0,face=2*a+(positive?1:0);
  const w=128,h=128,du=(high[b]-low[b])/w,dv=(high[c]-low[c])/h;
  const rgba=new Uint8ClampedArray(w*h*4),values=new Float32Array(w*h*4);
  for(let i=ranges[face];i<ranges[face+1];i+=6){
    const x0=Math.max(0,Math.ceil((q[i+1]-low[b])/du-.5)),y0=Math.max(0,Math.ceil((q[i+2]-low[c])/dv-.5));
    const x1=Math.min(w,Math.ceil((q[i+3]-low[b])/du-.5)),y1=Math.min(h,Math.ceil((q[i+4]-low[c])/dv-.5));
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
      const k=(y*w+x)*4;
      if(values[k+3]>.99999)continue;
      const col=overlapTexel(dense,a,positive,q[i+5],low[b]+(x+.5)*du,low[c]+(y+.5)*dv);
      const wt=(col>>>24)/255*(1-values[k+3]);
      values[k]+=(col&255)*wt;values[k+1]+=((col>>>8)&255)*wt;values[k+2]+=((col>>>16)&255)*wt;values[k+3]+=wt;
    }
  }
  let blend=false;
  for(let i=0;i<values.length;i+=4){
    const alpha=values[i+3];
    if(alpha<.999)blend=true;
    if(!alpha)continue;
    for(let k=0;k<3;k++)rgba[i+k]=values[i+k]/alpha;
    rgba[i+3]=255*alpha;
  }
  return {...f,t:{w,h,rgba,blend},u:f.o[b],v:f.o[c],du:f.a[b],dv:f.a[c],eu:f.b[b],ev:f.b[c]};
}

function paintOverlap(proj,pixels,depth,width,height,rowOffset,light,extra){
  const {scale,tx,ty,view}=proj,{dense,rx,rz,dx,dy,dz,nx,ny,nz}=view;
  const cells=view.overlapIndex||(view.overlapIndex=overlapGrid(view));
  const coeff=new Float32Array(cells.buffer,0,24),q=dense.clips,dim=cells[0],area=dim*dim;
  const n=[nx,ny,nz],ray=[0,0,0],gain=[.77*light,(ny>0?1.02:.54)*light,.875*light];
  const current=new Uint32Array(3),end=new Uint32Array(3),near=new Float64Array(3);
  function stream(a,b,c){
    if(Math.abs(n[a])<1e-8){near[a]=-Infinity;return}
    const k=1+a*6;
    const x=Math.floor(ray[b]*coeff[k]+ray[a]*coeff[k+1]+coeff[k+2]);
    const y=Math.floor(ray[c]*coeff[k+3]+ray[a]*coeff[k+4]+coeff[k+5]);
    if(x<0||x>=dim||y<0||y>=dim){near[a]=-Infinity;return}
    const h=24+area*a+y*dim+x;
    current[a]=cells[h];end[a]=cells[h+1];
    near[a]=current[a]<end[a]?(q[cells[current[a]]]-ray[a])/n[a]:-Infinity;
  }
  for(let y=0,i=0;y<height;y++){
    const vv=(y+rowOffset+.5-ty)/scale;
    ray[1]=dy*vv;
    for(let x=0;x<width;x++,i++){
      const uu=(x+.5-tx)/scale;
      ray[0]=rx*uu+dx*vv;ray[2]=rz*uu+dz*vv;
      let other=extra?extra.heads[i]:0,r=0,g=0,b=0,remain=1;
      const stop=depth[i];
      stream(0,1,2);stream(1,2,0);stream(2,0,1);
      while(remain>=.00001){
        const a=near[0]>=near[1]?(near[0]>=near[2]?0:2):(near[1]>=near[2]?1:2);
        const t=near[a];
        if(t===-Infinity||t<stop)break;
        const j=cells[current[a]++],p=(a+1)%3,h=(a+2)%3;
        near[a]=current[a]<end[a]?(q[cells[current[a]]]-ray[a])/n[a]:-Infinity;
        const u=ray[p]+n[p]*t,v=ray[h]+n[h]*t;
        if(u<q[j+1]||v<q[j+2]||u>=q[j+3]||v>=q[j+4])continue;
        if(depth.front&&t>depth.front[i])depth.front[i]=t;
        while(other&&extra.z[other]>=t){
          const col=extra.rgba[other],wt=remain*(col>>>24)/255;
          r+=(col&255)*wt;g+=((col>>>8)&255)*wt;b+=((col>>>16)&255)*wt;
          remain-=wt;other=extra.next[other];
        }
        const col=overlapTexel(dense,a,n[a]>0,q[j+5],u,v),wt=remain*(col>>>24)/255;
        r+=Math.min(255,(col&255)*gain[a])*wt;g+=Math.min(255,((col>>>8)&255)*gain[a])*wt;
        b+=Math.min(255,((col>>>16)&255)*gain[a])*wt;remain-=wt;
      }
      while(other&&remain>=.00001){
        const col=extra.rgba[other],wt=remain*(col>>>24)/255;
        r+=(col&255)*wt;g+=((col>>>8)&255)*wt;b+=((col>>>16)&255)*wt;
        remain-=wt;other=extra.next[other];
      }
      if(remain<1)densePixel(pixels,i,r,g,b,remain);
    }
  }
}
