'use strict';
// GPU views only need four bounds and two ranges per variant. Avoid two
// object arrays and a JS object per variant, per camera angle. Build the
// topology once; a change of angle only reprojects the distinct quads.
function indexGpuModels(kinds){
  const offsets=new Uint32Array(kinds.length+1),faces=[],ids=[],other=new Map();
  let count=0;
  for(const k of kinds)count+=k.faces.length;
  if(kinds.length>4194304||count>67108864)throw Error('模型超出显卡索引缓冲区限制');
  const indices=new Uint32Array(count);
  for(let i=0,j=0;i<kinds.length;i++){
    for(const f of kinds[i].faces){
      // The mesh compiler numbers each distinct quad once. Reuse that
      // compact key for all occurrences, retaining identity for imports.
      const key=f.faceID;
      let n=ids[key];
      if(n===undefined&&Number.isInteger(key)&&key>=0&&key<4194304){
        n=faces.length;ids[key]=n;faces.push(f);
      }else if(n===undefined||faces[n]!==f){
        n=other.get(f);
        if(n===undefined){n=faces.length;other.set(f,n);faces.push(f)}
      }
      indices[j++]=n;
    }
    offsets[i+1]=j;
  }
  return {offsets,indices,faces};
}
function projectGpuModels(scene,projectFace,axes){
  const index=scene.indexed||(scene.indexed=indexGpuModels(scene.kinds));
  if(index.indices.length>65536&&typeof voxelProjection==='function'){
    const packed=voxelProjection(index,projectFace,axes);
    if(packed)return packed;
  }
  const {offsets,indices,faces}=index,quads=[];
  // One face can appear in many culled variants. Use flat numeric tables
  // during the large inner loop: zero is hidden, negatives are translucent.
  // Scratch tables can be reused as soon as the view has been assembled.
  const refs=index.refs||(index.refs=new Int32Array(faces.length));
  const xy=index.xy||(index.xy=new Float64Array(faces.length*4));
  for(let i=0;i<faces.length;i++){
    const q=projectFace(faces[i]);
    if(!q){refs[i]=0;continue}
    const p=quads.length*4;
    xy[p]=q.x0;xy[p+1]=q.y0;xy[p+2]=q.x1;xy[p+3]=q.y1;
    refs[i]=q.t.blend?-quads.length-1:quads.length+1;
    quads.push(q);
  }
  const length=scene.kinds.length,rect=new Float64Array(length*4);
  const kinds=new Uint32Array(Math.max(1,length)*8),bounds=new Float32Array(kinds.buffer);
  const order=new Uint32Array(Math.min(indices.length,33554432)),trans=[];
  let used=0,blend=false,minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  const sort=(a,b)=>quads[a].sort-quads[b].sort;
  for(let i=0;i<length;i++){
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    const k=i*8,r=i*4,end=offsets[i+1];
    kinds[k+4]=used;
    for(let j=offsets[i];j<end;j++){
      const q=refs[indices[j]];
      if(!q)continue;
      const p=(Math.abs(q)-1)*4;
      x0=Math.min(x0,xy[p]);y0=Math.min(y0,xy[p+1]);x1=Math.max(x1,xy[p+2]);y1=Math.max(y1,xy[p+3]);
      if(q<0)trans.push(-q-1);
      else order[used++]=q-1;
    }
    rect[r]=x0;rect[r+1]=y0;rect[r+2]=x1;rect[r+3]=y1;
    if(x0===Infinity)continue;
    bounds[k]=x0;bounds[k+1]=y0;bounds[k+2]=x1;bounds[k+3]=y1;
    kinds[k+5]=used-kinds[k+4];kinds[k+6]=used;kinds[k+7]=trans.length;
    if(trans.length){
      blend=true;
      if(trans.length>1)trans.sort(sort);
      for(let j=0;j<trans.length;j++)order[used++]=trans[j];
      trans.length=0;
    }
    minX=Math.min(minX,x0);minY=Math.min(minY,y0);
    maxX=Math.max(maxX,x1);maxY=Math.max(maxY,y1);
  }
  if(used>order.length)throw Error('模型超出显卡索引缓冲区限制');
  return {packed:true,length,rect,kinds,lookup:order.subarray(0,used),quads,blend,minX,minY,maxX,maxY};
}
// A local footprint is shared by every 32³ tile in this view. Only tile
// bounds persist across frames, so dual views do not duplicate the volume.
function projectTiles(scene,templates,axes){
  const {rx,rz,dx,dy,dz,nx,ny,nz}=axes,[cx,cy,cz]=scene.mid;
  const coords=new Float64Array(scene.tiles.length?32768*3:0),tiles=[],runScratch={skipAO:true};
  for(let i=0;i<coords.length/3;i++){
    const x=i&31,y=i>>>10,z=(i>>>5)&31;
    coords[3*i]=x*rx+z*rz;coords[3*i+1]=x*dx+y*dy+z*dz;coords[3*i+2]=x*nx+y*ny+z*nz;
  }
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,near=-Infinity,far=Infinity;
  const rect=templates.rect;
  if(rect)({minX,minY,maxX,maxY}=templates);
  else for(const s of templates){
    if(s.trans.length){
      s.order=(s.trans[0].sort+s.trans[s.trans.length-1].sort)*.5;
      far=Math.min(far,s.order);
    }
    s.front=-Infinity;
    for(const f of s.opaque)s.front=Math.max(s.front,f.od+Math.max(0,f.ad)+Math.max(0,f.bd));
    minX=Math.min(minX,s.minX);maxX=Math.max(maxX,s.maxX);
    minY=Math.min(minY,s.minY);maxY=Math.max(maxY,s.maxY);
    near=Math.max(near,s.front);
  }
  // For grid-aligned views a row of pixel centres can fall exactly on
  // coplanar block edges. Keep the original tie order there and for exports.
  const aligned=Math.abs(rx*rz*(rx*rx-rz*rz))<1e-9||Math.abs(ny*dy)<1e-9;
  const quickBounds=(scene.boundsOnly?scene.instances>50000:!scene.preciseOrder&&!aligned&&scene.instances>3e6)&&Number.isFinite(minX);
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  // Start a GPU view at the four most extreme tile boxes. The rough boxes
  // only determine traversal order. The actual fit always comes from faces.
  // Most interior tiles then need no projected placement data at all.
  const seeds=[];
  if(scene.boundsOnly&&quickBounds){
    let a=Infinity,b=-Infinity,c=Infinity,d=-Infinity;
    for(const tile of scene.tiles){
      if(!tile.layers)continue;
      const x=tile.x-cx,y=tile.y-cy,z=tile.z-cz;
      const w=tile.w-1,h=tile.h-1,l=tile.d-1;
      const x0=x*rx+z*rz,y0=x*dx+y*dy+z*dz;
      const left=x0+Math.min(0,w*rx)+Math.min(0,l*rz);
      const right=x0+Math.max(0,w*rx)+Math.max(0,l*rz);
      const top=y0+Math.min(0,w*dx)+Math.min(0,h*dy)+Math.min(0,l*dz);
      const bottom=y0+Math.max(0,w*dx)+Math.max(0,h*dy)+Math.max(0,l*dz);
      if(left<a){seeds[0]=tile;a=left}
      if(right>b){seeds[1]=tile;b=right}
      if(top<c){seeds[2]=tile;c=top}
      if(bottom>d){seeds[3]=tile;d=bottom}
    }
  }
  for(let index=-seeds.length;index<scene.tiles.length;index++){
    const tile=index<0?seeds[index+seeds.length]:scene.tiles[index];
    const x=(tile.x??cx)-cx,y=(tile.y??cy)-cy,z=(tile.z??cz)-cz;
    const u=x*rx+z*rz,v=x*dx+y*dy+z*dz,d=x*nx+y*ny+z*nz;
    // Only silhouette tiles need exact per-placement bounds. Axes of a
    // linear orthographic projection attain their extrema at box corners.
    // Include protruding geometry, e.g. signs, and conservative depth bounds.
    if(tile.layers&&quickBounds){
      const a=tile.w-1,b=tile.h-1,c=tile.d-1;
      const x0=u+minX+Math.min(0,a*rx)+Math.min(0,c*rz);
      const x1=u+maxX+Math.max(0,a*rx)+Math.max(0,c*rz);
      const y0=v+minY+Math.min(0,a*dx)+Math.min(0,b*dy)+Math.min(0,c*dz);
      const y1=v+maxY+Math.max(0,a*dx)+Math.max(0,b*dy)+Math.max(0,c*dz);
      if(x0>=left&&x1<=right&&y0>=top&&y1<=bottom){
        if(scene.boundsOnly)continue;
        const minDepth=(tile.layers&2)?d+far+Math.min(0,a*nx)+Math.min(0,b*ny)+Math.min(0,c*nz)-1e-6:Infinity;
        const front=(tile.layers&1)?d+near+Math.max(0,a*nx)+Math.max(0,b*ny)+Math.max(0,c*nz)+1e-6:-Infinity;
        tiles.push({tile,x0,x1,y0,y1,u,v,d,p:coords,minDepth,front});
        continue;
      }
    }
    const b=tileRuns(tile,runScratch)||scene.getTile(tile);
    const p=b.xyz?new Float64Array(b.used*3):coords;
    if(b.xyz)for(let j=0;j<p.length;j+=3){
      const a=b.xyz[j]-cx,h=b.xyz[j+1]-cy,c=b.xyz[j+2]-cz;
      p[j]=a*rx+c*rz;p[j+1]=a*dx+h*dy+c*dz;p[j+2]=a*nx+h*ny+c*nz;
    }
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity,minDepth=Infinity,front=-Infinity;
    const n=b.lengths?b.lengths.length:b.used;
    for(let i=0;i<n;i++){
      const j=3*(b.pos?b.pos[i]:i),k=b.lengths?j+3*(b.lengths[i]-1):j;
      if(rect){
        const r=4*b.ids[i];
        if(rect[r]===Infinity)continue;
        x0=Math.min(x0,Math.min(p[j],p[k])+rect[r]);x1=Math.max(x1,Math.max(p[j],p[k])+rect[r+2]);
        y0=Math.min(y0,Math.min(p[j+1],p[k+1])+rect[r+1]);y1=Math.max(y1,Math.max(p[j+1],p[k+1])+rect[r+3]);
        continue;
      }
      const s=templates[b.ids[i]];
      if(s.minX===Infinity)continue;
      x0=Math.min(x0,Math.min(p[j],p[k])+s.minX);x1=Math.max(x1,Math.max(p[j],p[k])+s.maxX);
      y0=Math.min(y0,Math.min(p[j+1],p[k+1])+s.minY);y1=Math.max(y1,Math.max(p[j+1],p[k+1])+s.maxY);
      if(s.trans.length)minDepth=Math.min(minDepth,Math.min(p[j+2],p[k+2])+s.order);
      front=Math.max(front,Math.max(p[j+2],p[k+2])+s.front);
    }
    if(!Number.isFinite(x0))continue;
    left=Math.min(left,x0+=u);right=Math.max(right,x1+=u);
    top=Math.min(top,y0+=v);bottom=Math.max(bottom,y1+=v);
    if(!scene.boundsOnly)tiles.push({tile,x0,x1,y0,y1,u,v,d,p,minDepth:minDepth+d,front:front+d});
  }
  let facing;
  if(scene.dense?.kind==='facing'){
    facing=projectFacing(scene.dense,axes);
    left=Math.min(left,facing.left);right=Math.max(right,facing.right);
    top=Math.min(top,facing.top);bottom=Math.max(bottom,facing.bottom);
  }else if(scene.dense){
    const {low,high}=scene.dense;
    for(let i=0;i<8;i++){
      const x=i&1?high[0]:low[0],y=i&2?high[1]:low[1],z=i&4?high[2]:low[2];
      const u=x*rx+z*rz,v=x*dx+y*dy+z*dz;
      left=Math.min(left,u);right=Math.max(right,u);top=Math.min(top,v);bottom=Math.max(bottom,v);
    }
  }
  if(scene.stack){
    // Prune internal boxes completely inside the fit. Only leaf boxes can
    // extend it, so the exact zoom does not depend on the preview sample.
    const {nodes,words,shift,mask}=scene.stack;
    for(let index=1;index;){
      const j=index*8,x=nodes[j],y=nodes[j+1],z=nodes[j+2];
      const a=nodes[j+4]-x,b=nodes[j+5]-y,c=nodes[j+6]-z;
      const u=x*rx+z*rz,v=x*dx+y*dy+z*dz;
      const x0=u+Math.min(0,a*rx)+Math.min(0,c*rz),x1=u+Math.max(0,a*rx)+Math.max(0,c*rz);
      const y0=v+Math.min(0,a*dx)+Math.min(0,b*dy)+Math.min(0,c*dz);
      const y1=v+Math.max(0,a*dx)+Math.max(0,b*dy)+Math.max(0,c*dz);
      const link=words[j+3];
      if(x0<left||x1>right||y0<top||y1>bottom){
        if(!(link>>>shift)){index*=2;continue}
        left=Math.min(left,x0);right=Math.max(right,x1);top=Math.min(top,y0);bottom=Math.max(bottom,y1);
      }
      index=link&mask;
    }
  }
  if(!Number.isFinite(left)){left=top=0;right=bottom=1}
  tiles.sort((a,b)=>b.front-a.front);
  return {...axes,templates,tiles,left,right,top,bottom,facing,getTile:scene.getTile,stack:scene.stack,dense:scene.dense};
}

function paintTiles(proj,pixels,depth,width,height,rowOffset,light,extra){
  const {scale,tx,ty,view:{templates,tiles,getTile}}=proj,base=ty-rowOffset;
  const fromY=-base/scale,toY=(height-base)/scale,fromX=-tx/scale,toX=(width-tx)/scale;
  const alpha=[];
  // In a city-scale view many whole blocks lie between pixel centres.
  // Reject them before texture lookup or sorting, keeping a numerical margin.
  function hitsPixel(s,x,y){
    const a=x*scale+tx-.5,b=y*scale+base-.5;
    return Math.ceil(a+s.minX*scale-1e-5)<=a+s.maxX*scale+1e-5 &&
           Math.ceil(b+s.minY*scale-1e-5)<=b+s.maxY*scale+1e-5;
  }
  // A conservative depth test for overdraw. An 8x8 cell can only reject
  // geometry if every pixel in it already has an opaque surface in front.
  const stride=Math.ceil(width/8),cells=stride*Math.ceil(height/8);
  const minimum=new Float32Array(cells).fill(-Infinity),updated=new Uint32Array(cells);
  let pass=0;
  function covered(x0,x1,y0,y1,z){
    const firstX=Math.max(0,Math.floor((x0*scale+tx-.001)/8)),lastX=Math.min(stride-1,Math.floor((x1*scale+tx+.001)/8));
    const firstY=Math.max(0,Math.floor((y0*scale+base-.001)/8)),lastY=Math.min(Math.ceil(height/8)-1,Math.floor((y1*scale+base+.001)/8));
    const far=z+.001;
    for(let y=firstY;y<=lastY;y++)for(let x=firstX;x<=lastX;x++){
      const cell=y*stride+x;
      if(minimum[cell]>far)continue;
      if(updated[cell]===pass)return false;
      updated[cell]=pass;
      const xe=Math.min((x+1)*8,width),ye=Math.min((y+1)*8,height);
      let min=Infinity;
      for(let v=y*8;v<ye;v++){
        let k=v*width+x*8;
        for(let u=x*8;u<xe;u++){
          const val=depth[k++];
          if(val<=far)return false;
          min=Math.min(min,val);
        }
      }
      minimum[cell]=min;
    }
    return true;
  }
  const reverse=proj.view.ny>0,runScratch={};
  for(const t of tiles){
    if(t.y0>toY||t.y1<fromY||t.x0>toX||t.x1<fromX)continue;
    if(t.minDepth<Infinity)alpha.push(t);
    if(t.front===-Infinity)continue;
    pass++;
    if(covered(t.x0,t.x1,t.y0,t.y1,t.front))continue;
    // Walk the compressed X runs directly. Transparent runs that have no
    // opaque geometry can be skipped without expanding the whole tile.
    const {pos,ids,ao,used,lengths}=tileRuns(t.tile,runScratch)||getTile(t.tile),{p,u,v,d}=t;
    const runs=lengths?lengths.length:used;
    for(let n=0;n<runs;n++){
      const i=reverse?runs-1-n:n;
      if(!(n&2047))pass++;
      const s=templates[ids[i]];
      if(!s.opaque.length)continue;
      const count=lengths?lengths[i]:1,start=3*(pos?pos[i]:i),end=start+3*(count-1);
      for(let j=reverse?end:start;j>=start&&j<=end;j+=reverse?-3:3){
        const x=p[j]+u,y=p[j+1]+v;
        if(scale<1){
          const a=x*scale+tx-.5,b=y*scale+base-.5;
          const col=Math.ceil(a+s.minX*scale-1e-5),xMax=a+s.maxX*scale+1e-5;
          if(col>xMax||col>=width||xMax<0)continue;
          const row=Math.ceil(b+s.minY*scale-1e-5),yMax=b+s.maxY*scale+1e-5;
          if(row>yMax||row>=height||yMax<0)continue;
          if(col+1>xMax&&row+1>yMax&&depth[row*width+col]>d+p[j+2]+s.front+.0001)continue;
        }else{
          if(y+s.minY>toY||y+s.maxY<fromY||x+s.minX>toX||x+s.maxX<fromX)continue;
          if(scale>3&&covered(x+s.minX,x+s.maxX,y+s.minY,y+s.maxY,d+p[j+2]+s.front))continue;
        }
        rasterize(s.opaque,scale,tx+x*scale,base+y*scale,d+p[j+2],ao?ao[i]:0,pixels,depth,width,height,light,false);
      }
    }
  }
  if(!alpha.length)return;
  // Merge depth-ordered transparent runs. Activate a tile only when its
  // nearest pending depth can precede the next item in the heap.
  alpha.sort((a,b)=>a.minDepth-b.minDepth);
  const heap=[],sortDepth=new Float64Array(32768);
  function insert(t){
    const b=getTile(t.tile,true),{ids,pos,used}=b,{p,u,v,d}=t;
    const seq=new Uint16Array(used);
    let n=0;
    for(let i=0;i<used;i++){
      const s=templates[ids[i]];
      if(!s.trans.length)continue;
      const j=3*(pos?pos[i]:i),x=u+p[j],y=v+p[j+1];
      if(y+s.minY>toY||y+s.maxY<fromY||x+s.minX>toX||x+s.maxX<fromX)continue;
      if(scale<1&&!hitsPixel(s,x,y))continue;
      sortDepth[i]=d+(p[j+2]+s.order);
      seq[n++]=i;
    }
    if(!n)return;
    seq.subarray(0,n).sort((a,b)=>sortDepth[a]-sortDepth[b]);
    const run={b,t,seq,n,ptr:0,key:sortDepth[seq[0]]};
    let k=heap.length;
    while(k>0&&heap[(k-1)>>1].key>run.key){heap[k]=heap[(k-1)>>1];k=(k-1)>>1}
    heap[k]=run;
  }
  let next=0;
  while(next<alpha.length||heap.length){
    while(next<alpha.length&&(!heap.length||alpha[next].minDepth<=heap[0].key))insert(alpha[next++]);
    if(!heap.length)break;
    const run=heap[0],{b,t:{p,u,v,d}}=run,i=run.seq[run.ptr++],j=3*(b.pos?b.pos[i]:i);
    rasterize(templates[b.ids[i]].trans,scale,tx+(p[j]+u)*scale,base+(p[j+1]+v)*scale,d+p[j+2],b.ao?b.ao[i]:0,pixels,depth,width,height,light,true,extra);
    let top=run;
    if(run.ptr<run.n){
      const k=run.seq[run.ptr];
      run.key=d+(p[3*(b.pos?b.pos[k]:k)+2]+templates[b.ids[k]].order);
    }else{
      top=heap.pop();
      if(!heap.length)continue;
    }
    let k=0;
    while(2*k+1<heap.length){
      let c=2*k+1;
      if(c+1<heap.length&&heap[c+1].key<heap[c].key)c++;
      if(top.key<=heap[c].key)break;
      heap[k]=heap[c];k=c;
    }
    heap[k]=top;
  }
}
