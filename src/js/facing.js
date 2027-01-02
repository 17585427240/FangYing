'use strict';
// An orthographic camera sees exactly one face of a cube whose local Z
// axis is locked to the camera. Its depth is constant across that face.
// Retain the spin about Z: it rotates the geometry as well as its UV axes.
function compileFacing(selected,base,regular){
  const states=selected.states,slots=states.map(state=>{
    const fs=base(state).faces;
    const f=fs.find(f=>f.n[2]>.999999&&f.o[2]===1);
    if(!f||fs.length!==6||f.light!==.875||f.tint.some(v=>v!==1)||f.t.blend||f.t.w!==16||f.t.h!==16||
       f.o[0]!==0||f.o[1]!==1||f.a[1]!==-1||f.b[0]!==1||
       f.u||f.v||f.du||f.dv!==1||f.eu!==1||f.ev)return null;
    return f;
  });
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  let count=0;
  selected.visit((x,y,z,w,h,d,k,c,s,tx,ty,tz)=>{
    const f=slots[k];
    if(!f){regular(states[k],x,y,z,[w*c,-h*s,0,w*s,h*c,0,0,0,d],[tx,ty,tz]);return}
    // Full world-space bounds for camera depth. Tight XY bounds are computed
    // at projection time, because the corners move with the camera.
    const r=Math.sqrt((Math.abs(tx+.5*(w*c-h*s))+.5*(Math.abs(w*c)+Math.abs(h*s)))**2+
      (Math.abs(ty+.5*(w*s+h*c))+.5*(Math.abs(w*s)+Math.abs(h*c)))**2+(Math.abs(tz)+d)**2);
    lo[0]=Math.min(lo[0],x-r);lo[1]=Math.min(lo[1],y-r);lo[2]=Math.min(lo[2],z-r);
    hi[0]=Math.max(hi[0],x+r);hi[1]=Math.max(hi[1],y+r);hi[2]=Math.max(hi[2],z+r);
    count++;
  });
  if(!count)return null;
  // Each entry is a local origin plus two screen vectors. Process in pages
  // to avoid allocating millions of JS shapes or expanded vertex arrays.
  const tex=new Map(),textures=[];
  const map=slots.map(f=>{
    if(!f)return -1;
    if(!tex.has(f.t)){tex.set(f.t,textures.length);textures.push(f.t)}
    return tex.get(f.t);
  });
  const atlas=new Uint32Array(256*textures.length);
  const mask=new Uint32Array(16);
  textures.forEach((t,i)=>{
    for(let j=0;j<256;j++){
      const k=4*j,p=t.rgba;
      if(p[k+3]<80)continue;
      mask[j>>4]|=1<<(j&15);
      atlas[256*i+j]=(p[k]|p[k+1]<<8|p[k+2]<<16|0xff000000)>>>0;
    }
  });
  const maskRows=new Uint32Array(256);
  for(let y=0;y<16;y++){
    let bits=0;
    for(let j=y;j<16;j++)maskRows[16*y+j]=bits|=mask[j];
  }
  const dense={
    build(mid){
      // The parser retains the compact placements for rebuilds and section
      // changes. Project them directly rather than keeping a second set of
      // world-space boxes per active scene.
      const origin=lo.map((v,k)=>(v+hi[k])*.5-mid[k]);
      return {kind:'facing',count,mid,origin,visit:selected.visit,map,atlas,maskRows,buffers:[maskRows,null,null,atlas]};
    },
    preview(draft){
      const limit=96,n=Math.min(count,limit),xyz=new Float64Array(n*3),ids=new Uint32Array(n);
      let i=0,j=0;
      selected.visit((x,y,z,w,h,d,k,c,s,tx,ty,tz)=>{
        const f=slots[k];
        if(!f||i++!==Math.round(j*(count-1)/Math.max(1,n-1)))return;
        const face={...f,n:[0,0,1],o:[tx,ty,tz+d],a:[w*c,w*s,0],b:[-h*s,h*c,0],
          u:0,v:1,du:1,dv:0,eu:0,ev:-1,billboard:true,shading:null,mask:0};
        ids[j]=draft.kinds.length;draft.kinds.push({faces:[face]});
        xyz[j*3]=x;xyz[j*3+1]=y;xyz[j*3+2]=z;j++;
        if(j>=n)return false;
      });
      draft.batches.push({xyz,ids,bits:new Uint32Array(n),used:n,entity:true,lo:lo[1],hi:hi[1]});
      draft.instances+=n;draft.faceCount+=n;
    }
  };
  return {count,lo,hi,dense};
}

// Cache one spatial index per angle, independent of zoom, strip size and
// output dimensions. Every record maps (screen x,y) to 16x16 texture cells.
// Each node bounds the two affine functions and its nearest possible depth.
// The union masks let an entire subtree miss through a hole in the texture.
function projectFacing(dense,axes){
  const {rx,rz,dx,dy,dz,nx,ny,nz}=axes,{count,mid,map}=dense;
  const [ox,oy,oz]=dense.origin;
  const cx=Math.fround(ox*rx+oz*rz),cy=Math.fround(ox*dx+oy*dy+oz*dz);
  const raw=new Float32Array(8*count),bits=new Uint32Array(raw.buffer);
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity,j=0;
  dense.visit((px,py,pz,w,h,d,k,c,s,tx,ty,tz)=>{
    if(map[k]<0)return;
    const x=px-mid[0],y=py-mid[1],z=pz-mid[2];
    const u=x*rx+z*rz+tx+.5*(w*c-h*s)-cx,v=x*dx+y*dy+z*dz-ty-.5*(w*s+h*c)-cy;
    const a=.5*(w*Math.abs(c)+h*Math.abs(s)),b=.5*(w*Math.abs(s)+h*Math.abs(c));
    left=Math.min(left,u-a);right=Math.max(right,u+a);
    top=Math.min(top,v-b);bottom=Math.max(bottom,v+b);
    raw[j]=16*c/w;raw[j+1]=-16*s/w;raw[j+2]=8-(u*raw[j]+v*raw[j+1]);
    raw[j+3]=x*nx+y*ny+z*nz+tz+d;
    raw[j+4]=16*s/h;raw[j+5]=16*c/h;raw[j+6]=8-(u*raw[j+4]+v*raw[j+5]);
    bits[j+7]=map[k]*256;j+=8;
  });
  if(j!==raw.length)throw Error('展示实体索引与当前选择不一致');
  // Radix scratch is dead once ids is sorted. Reuse the output storage.
  const stream=new Float32Array(count*8),words=new Uint32Array(stream.buffer);
  const ids=new Uint32Array(count),tmp=words.subarray(0,count),keys=words.subarray(count,2*count);
  // Order by the largest spatial and depth variations. Morton codes keep
  // nearby holes in the same subtrees instead of mixing distant layers.
  const lows=[Infinity,Infinity,Infinity,Infinity,Infinity,Infinity],highs=lows.map(()=>-Infinity);
  const fields=[3,2,6,0,1,5];
  for(let i=0;i<raw.length;i+=8){
    for(let k=0;k<6;k++){
      const v=raw[i+fields[k]];
      lows[k]=Math.min(lows[k],v);highs[k]=Math.max(highs[k],v);
    }
  }
  const ranges=lows.map((a,k)=>highs[k]-a);
  const ext=Math.max(right-left,bottom-top,0.0001);
  const score=ranges.map((s,k)=>s*(k===0?48/ext:k>2?ext*.5:1));
  const masks=new Uint32Array(6),sizes=new Uint32Array(6);
  for(let i=29;i>=0;i--){
    let k=0;
    for(let j=1;j<6;j++)if(score[j]>score[k])k=j;
    if(!score[k]||sizes[k]>=14)break;
    masks[k]|=1<<i;score[k]*=.5;sizes[k]++;
  }
  const maps=[];
  for(let k=0;k<6;k++){
    const m=maps[k]=new Uint32Array(1<<sizes[k]);
    for(let i=1;i<m.length;i++)m[i]=((m[i-1]|~masks[k])+1)&masks[k];
    ranges[k]=ranges[k]>0?(m.length-1)/ranges[k]:0;
  }
  const bins=new Uint32Array(131072);
  for(let i=0,j=0;i<count;i++,j+=8){
    let key=0;
    for(let k=0;k<6;k++)key|=maps[k][Math.round((raw[j+fields[k]]-lows[k])*ranges[k])];
    keys[i]=key^masks[0];
    bins[keys[i]&65535]++;bins[65536+(keys[i]>>>16)]++;
  }
  let x=0,y=0;
  for(let i=0;i<65536;i++){
    const a=bins[i],b=bins[65536+i];bins[i]=x;bins[i+65536]=y;x+=a;y+=b;
  }
  for(let i=0;i<count;i++)tmp[bins[keys[i]&65535]++]=i;
  for(let i=0;i<count;i++){const k=tmp[i];ids[bins[65536+(keys[k]>>>16)]++]=k}

  const leaf=8,nleaf=Math.ceil(count/leaf);
  const tree=new Float32Array((2*nleaf-1)*16+2),links=new Uint32Array(tree.buffer);
  let at=0;
  function group(lo,hi){
    const p=at;at+=16;
    if(hi-lo>1){
      const half=(lo+hi)>>>1,a=group(lo,half),b=group(half,hi);
      for(let k=0;k<3;k++){
        tree[p+k]=Math.min(tree[a+k],tree[b+k]);
        tree[p+k+4]=Math.max(tree[a+k+4],tree[b+k+4]);
        tree[p+k+8]=Math.min(tree[a+k+8],tree[b+k+8]);
        tree[p+k+12]=Math.max(tree[a+k+12],tree[b+k+12]);
      }
      tree[p+3]=Math.max(tree[a+3],tree[b+3]);
    }else{
      const first=lo*leaf,last=Math.min(count,first+leaf);
      let u0=Infinity,u1=Infinity,u2=Infinity,v0=Infinity,v1=Infinity,v2=Infinity;
      let U0=-Infinity,U1=-Infinity,U2=-Infinity,V0=-Infinity,V1=-Infinity,V2=-Infinity,z=-Infinity;
      for(let n=first;n<last;n++){
        const src=ids[n]*8,dst=n*8;
        for(let k=0;k<8;k++)words[dst+k]=bits[src+k];
        const a=raw[src],b=raw[src+1],c=raw[src+2],d=raw[src+4],e=raw[src+5],f=raw[src+6];
        u0=Math.min(u0,a);u1=Math.min(u1,b);u2=Math.min(u2,c);
        v0=Math.min(v0,d);v1=Math.min(v1,e);v2=Math.min(v2,f);
        U0=Math.max(U0,a);U1=Math.max(U1,b);U2=Math.max(U2,c);
        V0=Math.max(V0,d);V1=Math.max(V1,e);V2=Math.max(V2,f);z=Math.max(z,raw[src+3]);
      }
      tree[p]=u0;tree[p+1]=u1;tree[p+2]=u2;tree[p+3]=z;
      tree[p+4]=U0;tree[p+5]=U1;tree[p+6]=U2;
      tree[p+8]=v0;tree[p+9]=v1;tree[p+10]=v2;
      tree[p+12]=V0;tree[p+13]=V1;tree[p+14]=V2;
      links[p+11]=first*8;links[p+15]=last*8;
    }
    links[p+7]=at;
    return p;
  }
  group(0,nleaf);
  tree[at]=cx;tree[at+1]=cy;
  return {left:left+cx,right:right+cx,top:top+cy,bottom:bottom+cy,cx,cy,
    tree,links,stream,words,maskRows:dense.maskRows,atlas:dense.atlas};
}
function facingHit(view,x,y,stop){
  const {tree,links,stream,words,maskRows,atlas}=view;
  x-=view.cx;y-=view.cy;
  const a=x<0?4:0,b=y<0?5:1;
  let id=-1;
  for(let p=0;p<tree.length-2;){
    if(tree[p+3]<stop){p=links[p+7];continue}
    const u=x*tree[p+a]+y*tree[p+b]+tree[p+2]-.00002;
    const U=x*tree[p+4-a]+y*tree[p+6-b]+tree[p+6]+.00002;
    if(u>=16||U<0){p=links[p+7];continue}
    const v=x*tree[p+8+a]+y*tree[p+8+b]+tree[p+10]-.00002;
    const V=x*tree[p+12-a]+y*tree[p+14-b]+tree[p+14]+.00002;
    if(v>=16||V<0){p=links[p+7];continue}
    const mask=maskRows[(Math.max(0,v|0)<<4)+Math.min(15,Math.floor(V))];
    if(!(mask&(65535<<Math.max(0,u|0))&((2<<Math.min(15,Math.floor(U)))-1))){p=links[p+7];continue}
    const end=links[p+15];
    if(!end){p+=16;continue}
    for(let j=links[p+11];j<end;j+=8){
      const z=stream[j+3];if(z<stop)continue;
      const i=x*stream[j]+y*stream[j+1]+stream[j+2];
      const k=x*stream[j+4]+y*stream[j+5]+stream[j+6];
      if(i<0||i>=16||k<0||k>=16)continue;
      if(atlas[words[j+7]+(i|0)+16*(k|0)]){id=j;stop=z}
    }
    p+=16;
  }
  return id;
}
function paintFacing(proj,pixels,depth,width,height,rowOffset,light,extra){
  const {tx,ty,scale,view:{facing:f}}=proj,{stream:q,words,atlas}=f;
  const gain=.875*light;
  for(let y=0,i=0;y<height;y++){
    const v=(y+rowOffset+.5-ty)/scale;
    for(let x=0;x<width;x++,i++){
      const u=(x+.5-tx)/scale;
      const j=facingHit(f,u,v,depth[i]);
      let other=extra?extra.heads[i]:0;
      if(j<0&&!other)continue;
      const z=j<0?depth[i]:q[j+3];
      let r=0,g=0,b=0,remain=1;
      while(other&&extra.z[other]>=z&&remain>=.00001){
        const col=extra.rgba[other],wt=remain*(col>>>24)/255;
        r+=(col&255)*wt;g+=((col>>>8)&255)*wt;b+=((col>>>16)&255)*wt;
        remain-=wt;other=extra.next[other];
      }
      if(j>=0){
        const a=u-f.cx,h=v-f.cy;
        const s=a*q[j]+h*q[j+1]+q[j+2],t=a*q[j+4]+h*q[j+5]+q[j+6];
        const col=atlas[words[j+7]+(s|0)+16*(t|0)];
        if(depth.front&&z>depth.front[i])depth.front[i]=z;
        r+=Math.min(255,(col&255)*gain)*remain;g+=Math.min(255,((col>>>8)&255)*gain)*remain;
        b+=Math.min(255,((col>>>16)&255)*gain)*remain;remain=0;
      }
      densePixel(pixels,i,r,g,b,remain);
    }
  }
}
