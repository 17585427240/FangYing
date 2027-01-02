'use strict';
// Minecraft block displays are independent, anchored block models. The local
// origin is a corner, not the centre of a block or a minecart. Keep positions
// in doubles until a camera origin is chosen, especially for thin glass.
function displayTransform(e){
  const t=e.nbt.transformation,r=e.nbt.Rotation;
  const vec=(a,n)=>Array.isArray(a)&&a.length===n&&a.every(Number.isFinite);
  const mul=(a,b)=>{
    const c=[];
    for(let j=0;j<9;j+=3)for(let k=0;k<3;k++)c.push(a[j]*b[k]+a[j+1]*b[k+3]+a[j+2]*b[k+6]);
    return c;
  };
  function quat(q){
    let x,y,z,w;
    if(vec(q,4))[x,y,z,w]=q;
    else if(vec(q?.axis,3)&&Number.isFinite(q.angle)){
      const l=Math.hypot(...q.axis);
      if(!l)return null;
      [x,y,z]=q.axis.map(v=>v*Math.sin(q.angle*.5)/l);
      w=Math.cos(q.angle*.5);
    }else return null;
    const norm=x*x+y*y+z*z+w*w;
    if(!(norm>0&&Number.isFinite(norm)))return null;
    const k=2/norm;
    return [1-k*(y*y+z*z),k*(x*y-z*w),k*(x*z+y*w),
      k*(x*y+z*w),1-k*(x*x+z*z),k*(y*z-x*w),
      k*(x*z-y*w),k*(y*z+x*w),1-k*(x*x+y*y)];
  }
  let shift=[0,0,0],m;
  if(Array.isArray(t)){
    // Serialized 4 by 4 affine matrix in row-major order.
    if(!vec(t,16)||!t[15]||t[12]||t[13]||t[14])return null;
    m=[0,1,2,4,5,6,8,9,10].map(k=>t[k]/t[15]);
    shift=[t[3]/t[15],t[7]/t[15],t[11]/t[15]];
  }else{
    if(t!=null&&typeof t!=='object')return null;
    const s=t?.scale??[1,1,1];
    shift=t?.translation??shift;
    if(!vec(s,3)||!vec(shift,3))return null;
    m=[s[0],0,0,0,s[1],0,0,0,s[2]];
    if(t?.left_rotation!=null){
      const q=quat(t.left_rotation);
      if(!q)return null;
      m=mul(q,m);
    }
    if(t?.right_rotation!=null){
      const q=quat(t.right_rotation);
      if(!q)return null;
      m=mul(m,q);
    }
  }
  if(r!=null){
    if(!vec(r,2))return null;
    if(r[0]||r[1]){
      const y=-r[0]*Math.PI/180,x=r[1]*Math.PI/180;
      const cy=Math.cos(y),sy=Math.sin(y),cx=Math.cos(x),sx=Math.sin(x);
      const rot=[cy,sy*sx,sy*cx,0,cx,-sx,-sy,cy*sx,cy*cx];
      shift=displayVector(rot,shift);
      m=mul(rot,m);
    }
  }
  const x=e.x+shift[0],y=e.y+shift[1],z=e.z+shift[2];
  if(![x,y,z,...m].every(v=>Number.isFinite(v)&&Math.abs(v)<=1e9))return null;
  return {x,y,z,m};
}
function displayVector(m,p){
  const [x,y,z]=p;
  return [m[0]*x+m[1]*y+m[2]*z,m[3]*x+m[4]*y+m[5]*z,m[6]*x+m[7]*y+m[8]*z];
}
function displayFaces(faces,m,texture){
  const out=[];
  const det=m[0]*(m[4]*m[8]-m[5]*m[7])-m[1]*(m[3]*m[8]-m[5]*m[6])+m[2]*(m[3]*m[7]-m[4]*m[6]);
  for(const f of faces){
    const a=displayVector(m,f.a),b=displayVector(m,f.b),o=displayVector(m,f.o);
    const n=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    const divisor=Math.hypot(...n)*(det<0?-1:1);
    if(!divisor)continue;
    for(let k=0;k<3;k++)n[k]/=divisor;
    const light=f.light===1.04||f.light===1?f.light:
      .77*n[0]*n[0]+(n[1]>0?1.02:.54)*n[1]*n[1]+.875*n[2]*n[2];
    out.push({...f,faceID:undefined,n,a,b,o,p:f.p.map(p=>displayVector(m,p)),t:texture||f.t,light,
      mask:0,c:null,ao:false,shading:null});
  }
  return out;
}

// Compile ordinary models once per state and linear transform. A stack of
// disjoint axis-aligned glass panes has a much cheaper exact representation:
// the separating axis determines the depth order for every orthographic ray.
function compileDisplays(data,options,base,variantFor,skip,skipped,place){
  const packed=data.displaySets?.length?displaySelection(data,options):null;
  const facing=data.displaySets?.some(set=>set.facing)?displaySelection(data,options,true):null;
  if(packed&&!facing&&!data.entities.some(e=>e.name==='minecraft:block_display')){
    const dense=denseDisplay(packed,base);
    if(dense)return dense;
  }
  const panes=[],materials=[],states=new Map(),sprites=new Map();
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  let count=0,invalid=0,hidden=0,ordinaryFaces=0;
  function bounds(x,y,z){
    lo[0]=Math.min(lo[0],x);lo[1]=Math.min(lo[1],y);lo[2]=Math.min(lo[2],z);
    hi[0]=Math.max(hi[0],x);hi[1]=Math.max(hi[1],y);hi[2]=Math.max(hi[2],z);
  }
  function model(state,x,y,z,m,shift=null){
    const key=shift?'center:'+shift.join(',')+','+m.join(','):m.join(',');
    let entry=state.shapes.get(key);
    if(!entry){
      const faces=displayFaces(state.faces,m);
      if(!faces.length){hidden++;return}
      if(shift)for(const f of faces){
        f.billboard=true;
        f.p=f.p.map(v=>v.map((a,j)=>a+shift[j]));
        f.o=f.p[0];
      }
      ordinaryFaces+=faces.length;
      if(ordinaryFaces>600000)throw Error('展示实体的独立变换模型过多，请选择单个子区域。');
      const a=[Infinity,Infinity,Infinity],b=[-Infinity,-Infinity,-Infinity];
      for(const f of faces)for(const p of f.p)for(let i=0;i<3;i++){
        a[i]=Math.min(a[i],p[i]);b[i]=Math.max(b[i],p[i]);
      }
      if(shift){
        const r=Math.hypot(...b.map((v,k)=>Math.max(Math.abs(a[k]),Math.abs(v))));
        a.fill(-r);b.fill(r);
      }
      entry={variant:variantFor({faces},0),a,b};
      state.shapes.set(key,entry);
    }
    const {a,b,variant}=entry;
    bounds(x+a[0],y+a[1],z+a[2]);bounds(x+b[0],y+b[1],z+b[2]);
    place(x,y,z,variant);count++;
  }
  function material(name,props,region){
    if(skip.test(name)||/^minecraft:(air|cave_air|void_air)$/.test(name))return null;
    const key=props?JSON.stringify([name,props]):name;
    let state=states.get(key);
    if(!state){
      const r=base({name,props:props||{},x:0,y:0,z:0,region});
      const t=r.faces[0]?.t;
      const pane=/^minecraft:[a-z_]+_stained_glass$/.test(name)&&r.faces.length===6&&t?.blend&&
        t.w===16&&t.h===16&&r.faces.every(f=>f.t===t);
      state={faces:r.faces,shapes:new Map(),slot:-1};
      if(pane){
        if(!sprites.has(t)){sprites.set(t,materials.length);materials.push(state)}
        state.slot=sprites.get(t);
      }
      states.set(key,state);
    }
    return state;
  }
  function instance(state,x,y,z,m){
    if(!state?.faces.length){hidden++;return}
    if(state.slot>=0&&m[0]>0&&m[4]>0&&m[8]>0&&!(m[1]||m[2]||m[3]||m[5]||m[6]||m[7])){
      panes.push([x,y,z,x+m[0],y+m[4],z+m[8],state.slot]);
      bounds(x,y,z);bounds(x+m[0],y+m[4],z+m[8]);
    }else model(state,x,y,z,m);
  }
  if(packed){
    const map=packed.states.map(s=>material(s.name,s.props,s.region));
    packed.visit((x,y,z,w,h,d,k)=>instance(map[k],x,y,z,[w,0,0,0,h,0,0,0,d]));
  }
  for(const e of data.entities){
    if(e.name!=='minecraft:block_display'||(options.region>=0&&e.region!==options.region)||
      !sectionIncludes(options,e))continue;
    const block=e.nbt.block_state;
    if(!block||typeof block.Name!=='string'||!block.Name){invalid++;continue}
    const name=block.Name.includes(':')?block.Name:'minecraft:'+block.Name;
    if(options.displayType&&name!==options.displayType)continue;
    const transform=displayTransform(e);
    if(!transform){invalid++;continue}
    const {x,y,z,m}=transform;
    instance(material(name,block.Properties,e.region),x,y,z,m);
  }
  const billboard=facing&&compileFacing(facing,base,(s,x,y,z,m,shift)=>{
    const state=material(s.name,s.props,s.region);
    if(state?.faces.length)model(state,x,y,z,m,shift);
  });
  if(billboard){
    bounds(...billboard.lo);bounds(...billboard.hi);
    count+=billboard.count;
  }
  const exceptions=[];
  const axis=!billboard&&panes.length>=64?displayStackAxis(panes,exceptions):-1;
  for(const p of exceptions)model(materials[p[6]],p[0],p[1],p[2],[p[3]-p[0],0,0,0,p[4]-p[1],0,0,0,p[5]-p[2]]);
  if(axis<0)for(const p of panes)model(materials[p[6]],p[0],p[1],p[2],[p[3]-p[0],0,0,0,p[4]-p[1],0,0,0,p[5]-p[2]]);
  else count+=panes.length;
  if(invalid)skipped.add('minecraft:block_display（数据无效 '+invalid+'）');
  return {count,invalid,hidden,lo,hi,dense:billboard?.dense,hasFacing:!!facing,stack:axis<0?null:{axis,panes,materials}};
}
function displayStackAxis(panes,exceptions){
  const p=panes[0],axes=[0,1,2].sort((i,j)=>(p[i+3]-p[i])-(p[j+3]-p[j]));
  for(const axis of axes){
    panes.sort((a,b)=>a[axis]-b[axis]);
    let ok=true;
    for(let i=1;i<panes.length;i++){
      const before=panes[i-1],after=panes[i];
      if(before[axis+3]>after[axis]&&!before.every((v,k)=>k===6||v===after[k])){ok=false;break}
    }
    if(ok)return axis;
    // A few independent glass blocks can intersect an otherwise separable
    // stack. Greedy interval scheduling keeps a maximal ordered subset.
    // Ordinary transparent faces interleave those exceptions by true depth.
    const regular=[],other=[];
    panes.sort((a,b)=>a[axis+3]-b[axis+3]);
    let end=-Infinity;
    for(const box of panes){
      if(box[axis]>=end){regular.push(box);end=box[axis+3]}
      else other.push(box);
      if(other.length>Math.min(2048,panes.length/8))break;
    }
    if(regular.length>=64&&regular.length+other.length===panes.length&&other.length<=Math.min(2048,panes.length/8)){
      panes.length=0;for(const box of regular)panes.push(box);
      for(const box of other)exceptions.push(box);
      return axis;
    }
  }
  return -1;
}

// Complete binary tree with two escape links per node. Traversal needs no
// per-pixel stack or fragment allocation. Slots are [min.xyz, next|material,
// max.xyz, reverseNext]. The zeroth slot is reserved for the axis.
function buildDisplayStack({panes,axis,materials},mid){
  const count=panes.length,base=2**Math.ceil(Math.log2(count));
  // A million links cover only 524,288 leaves. Reserve enough address bits
  // for the largest accepted entity list, keeping legacy small stacks compact.
  const shift=base<=524288?20:26,mask=(1<<shift)-1;
  if(2*base-1>mask||materials.length>=2**(32-shift))throw Error('玻璃层索引超出可用范围。');
  const nodes=new Float32Array(16*base),words=new Uint32Array(nodes.buffer);
  const stride=288,texels=new Uint32Array(materials.length*stride),bytes=new Uint8Array(texels.buffer);
  words[3]=axis;words[7]=shift;
  // A perpendicular side view can have thousands of pane/gap pairs per
  // sample. Recognize uniform spacing conservatively. Filter only that
  // unresolved axis, keeping the measured fill fraction and texture alpha.
  const start=panes[0][axis],step=(panes[count-1][axis]-start)/(count-1);
  const depth=panes[0][axis+3]-start,tol=step*1e-4;
  const uniform=step>0&&depth>0&&depth<=step&&panes.every((p,i)=>
    Math.abs(p[axis]-(start+i*step))<=tol&&Math.abs(p[axis+3]-p[axis]-depth)<=tol);
  if(uniform){
    nodes[0]=start-mid[axis];nodes[1]=step;nodes[2]=depth;
    nodes[4]=nodes[0]+step*count;
  }
  materials.forEach((s,i)=>{
    const src=s.faces[0].t.rgba,offset=i*stride*4;
    bytes.set(src,offset);
    if(!uniform)return;
    // First 16 entries average along u, second 16 along v.
    for(let j=0;j<32;j++){
      let a=0,r=0,g=0,b=0;
      for(let k=0;k<16;k++){
        const p=4*(j<16?j*16+k:k*16+j-16),w=src[p+3];
        r+=src[p]*w;g+=src[p+1]*w;b+=src[p+2]*w;a+=w;
      }
      if(!a)continue;
      const p=offset+(256+j)*4;
      bytes[p]=Math.round(r/a);bytes[p+1]=Math.round(g/a);bytes[p+2]=Math.round(b/a);
      bytes[p+3]=Math.round(a*depth/(16*step));
    }
  });
  function build(index,first,end,next,reverse){
    const j=index*8;
    words[j+3]=next;words[j+7]=reverse;
    if(end-first===1){
      const p=panes[first];
      for(let k=0;k<3;k++){
        nodes[j+k]=p[k]-mid[k];nodes[j+k+4]=p[k+3]-mid[k];
      }
      words[j+3]|=(p[6]+1)<<shift;
      return;
    }
    const split=(first+end)>>1,a=2*index,b=a+1;
    build(a,first,split,b,reverse);
    build(b,split,end,next,a);
    for(let k=0;k<3;k++){
      nodes[j+k]=Math.min(nodes[8*a+k],nodes[8*b+k]);
      nodes[j+k+4]=Math.max(nodes[8*a+k+4],nodes[8*b+k+4]);
    }
  }
  build(1,0,count,0,0);
  return {nodes,words,texels,axis,count,shift,mask};
}

// The moving preview uses short, opaque colour bands when the high-density
// panes are almost touching. Only the exact tree is used for stills and PNGs.
function addDisplayPreview(draft,{panes,axis,materials}){
  if(draft.overview)return;
  const size=Math.min(256,panes.length),xyz=new Float64Array(size*3);
  const ids=new Uint32Array(size),bits=new Uint32Array(size),colors=new Map();
  let lo=Infinity,hi=-Infinity;
  for(let k=0;k<size;k++){
    const l=Math.floor(k*panes.length/size),r=Math.floor((k+1)*panes.length/size)-1;
    const p=panes[k===0?0:k===size-1?r:(l+r)>>1],s=materials[p[6]];
    const origin=p.slice(0,3),d=[p[3]-p[0],p[4]-p[1],p[5]-p[2]];
    let t=s.faces[0].t;
    if(r-l>=8&&(panes[r][axis+3]-panes[l][axis])<d[axis]*(r-l+1)*3){
      origin[axis]=panes[l][axis];d[axis]=panes[r][axis+3]-origin[axis];
      if(!colors.has(t)){
        const rgba=t.rgba.slice();
        for(let n=3;n<rgba.length;n+=4)rgba[n]=255;
        colors.set(t,{...t,rgba,blend:false});
      }
      t=colors.get(t);
    }
    const faces=displayFaces(s.faces,[d[0],0,0,0,d[1],0,0,0,d[2]],t);
    ids[k]=draft.kinds.length;draft.kinds.push({faces});xyz.set(origin,3*k);
    lo=Math.min(lo,origin[1]);hi=Math.max(hi,origin[1]);
    draft.faceCount+=faces.length;
  }
  draft.batches.push({xyz,ids,bits,used:size,lo,hi,entity:true});
  draft.instances+=size;
}
