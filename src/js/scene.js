// Resource cache and mesh builder. Coordinates are Minecraft world axes, +Y up.
'use strict';
const from64 = str => {
  if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(str);
  const raw=atob(str),out=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
  return out;
};
const shortId = name => name.replace(/^minecraft:/,'');
const clamp = (v,min,max) => Math.max(min,Math.min(max,v));
const vector = (a,b) => [b[0]-a[0], b[1]-a[1], b[2]-a[2]];
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const sides={up:[0,1,0],down:[0,-1,0],west:[-1,0,0],east:[1,0,0],north:[0,0,-1],south:[0,0,1]};
const loc=(x,y,z)=>x+','+y+','+z;
const xyz=b=>loc(b.x,b.y,b.z);
const newCanvas=(w,h)=>{if(typeof document==='undefined')return new OffscreenCanvas(w,h);const c=document.createElement('canvas');c.width=w;c.height=h;return c};
async function openLibrary(encoded) {
  const stream=new Blob([from64(encoded)]).stream().pipeThrough(new DecompressionStream('gzip'));
  const buf=await new Response(stream).arrayBuffer();
  const len=new DataView(buf).getUint32(0,true);
  const {textures,states,models,zh}=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,4,len)));
  const atlas=new Map();
  for (const [key,[i,w,h,blend]] of Object.entries(textures)) {
    atlas.set(key,{w,h,blend,rgba:new Uint8Array(buf,4+len+i,w*h*4)});
  }
  const model=makeModelResolver(states,models), wires=makeWireResolver();
  const labels=id=>Object.hasOwn(zh,shortId(id))?zh[shortId(id)]:shortId(id);
  return {atlas,model,wires,labels};
}
// Half-open world bounds. With no active coordinate all three axes are
// unbounded. Block displays and minecarts use their saved entity origins.
function sectionBox(o){
  const b={x0:-Infinity,y0:-Infinity,z0:-Infinity,x1:Infinity,y1:Infinity,z1:Infinity};
  if(o.cut==null)return b;
  const axis=o.cutAxis||'y',mode=o.cutMode||'below';
  if(mode!=='below')b[axis+'0']=o.cut;
  if(mode!=='above')b[axis+'1']=o.cut+1;
  return b;
}
function sectionIncludes(o,b){
  if(o.cut==null)return true;
  const k=Math.floor(b[o.cutAxis||'y']);
  return o.cutMode==='only'?k===o.cut:o.cutMode==='above'?k>=o.cut:k<=o.cut;
}
function topSection(o){
  return (o.cutAxis||'y')==='y'&&(o.cutMode||'below')==='below';
}
function analyzeFile(data) {
  if(data.stats)return data.stats;
  const materials=new Map(), counts=new Float64Array(data.regions.length);
  let lo=Infinity,hi=-Infinity;
  for (const b of data.blocks) {
    lo=Math.min(lo,b.y);hi=Math.max(hi,b.y);
    counts[b.region]++;
    if(!materials.has(b.name))materials.set(b.name,{b,n:0});
    materials.get(b.name).n++;
  }
  for (const e of data.entities) {
    lo=Math.min(lo,Math.floor(e.y));hi=Math.max(hi,Math.floor(e.y));
    counts[e.region]++;
  }
  if(!Number.isFinite(lo)) throw Error('投影中只有空气，没有可渲染的方块或实体。');
  return {lo,hi,counts,materials:[...materials.values()].sort((a,b)=>b.n-a.n || a.b.name.localeCompare(b.b.name))};
}
// Each mark is oriented in world space, so it follows the component when rotated.
function engineeringTexture(f,owner,t,n,a,b){
  const name=owner.name;
  const observer=name==='minecraft:observer'&&/observer_(side|top)$/.test(f.tex);
  const drop=(name==='minecraft:dropper'||name==='minecraft:dispenser')&&/furnace_(side|top)$/.test(f.tex);
  const sticky=name==='minecraft:sticky_piston'&&/piston_(side|bottom)$/.test(f.tex);
  const border=name==='minecraft:obsidian';
  if(!(observer||drop||sticky||border))return null;
  const dir=sides[owner.props?.facing]||sides.north,tangent=cross(dir,n);
  const rgba=new Uint8ClampedArray(16*16*4);
  const dot=(pt,v)=>pt[0]*v[0]+pt[1]*v[1]+pt[2]*v[2];
  for(let i=0;i<256;i++){
    const s=((i&15)+.5)/16,r=((i>>4)+.5)/16;
    const xyz=f.p[0].map((val,j)=>(val-.5+a[j]*r+b[j]*s)*16);
    const [u,v]=f.uv[0].map((val,j)=>Math.floor((val+(f.uv[1][j]-val)*r+(f.uv[3][j]-val)*s)*16));
    const index=(16*clamp(v,0,15)+clamp(u,0,15))*4;
    let red=t.rgba[index],green=t.rgba[index+1],blue=t.rgba[index+2];
    const step=dot(xyz,dir),side=Math.abs(dot(xyz,tangent)),edge=Math.max(Math.abs(s-.5),Math.abs(r-.5))*16;
    if(observer){
      const top=f.tex.endsWith('_top');
      const along=-step;
      const head=along>=-.5&&along<=(top?5.5:4.5)&&side<=((top?5:3.5)-along*(top?.8:.7));
      const tail=along<=0&&along>=-4.5&&side<=(top?2:1);
      if(head||tail){
        const gray=red*.13+6;
        [red,green,blue]=owner.props.powered==='true'?[253,67,51]:[gray,gray,gray+3];
      }
    }
    if(drop){
      const front=dot(n,dir),base=Math.abs(front)>.5;
      const along=base?Math.abs(r-.5)*16:step,w=base?Math.abs(s-.5)*16:side;
      const line=(Math.max(w,Math.abs(along))<5&&Math.max(w,Math.abs(along))>3.5);
      if((line&&!(along>2&&w<2))||(w<1&&along>=-.5&&along<=4.5)||(w<=1.5&&along>1&&along<2)){
        [red,green,blue]=name==='minecraft:dropper'?[242,151,20]:[250,202,86];
        if(base){red*=.74;green*=.85;blue+=40}
      }
    }
    if(sticky){
      const bottom=f.tex.endsWith('_bottom'),m=(u*17+v*11+u*v*19)%17;
      if((bottom&&m<7)||(!bottom&&step>5.5)||(step<=4&&m<4&&edge<7)){
        red=red*.65;green=green*.87+31;blue=blue*.51;
      }
    }
    if(border&&edge>7)[red,green,blue]=[red*.4+36,green*.4+22,blue*.4+49];
    rgba.set([red,green,blue,t.rgba[index+3]],i*4);
  }
  return {w:16,h:16,rgba,blend:false};
}
// A bit represents a neighbour in the 3x3x3 cube surrounding a placement.
const neighbourBit=(x,y,z)=>1<<(13+x+3*z+9*y);
const axisOffsets=Object.values(sides);
const otherOffsets=[];
for(let j=-1;j<=1;j++)for(let k=-1;k<=1;k++)for(let i=-1;i<=1;i++)
  if(Math.abs(i)+Math.abs(j)+Math.abs(k)>1)otherOffsets.push([i,j,k]);
function prepareCorners(f,cache){
  if(!f.ao)return null;
  const axis=f.n.findIndex(x=>Math.abs(x)>.9999);
  if(axis===-1)return null;
  const s=f.n[axis]>0?1:-1;
  if(Math.abs(f.o[axis]-(s>0?1:0))>.02)return null;
  const a=(axis+1)%3,c=(axis+2)%3;
  // Only the two coordinates in the plane of this face affect corner AO.
  // Reuse the same lookup across materials, e.g. every full top face.
  let key=axis+'|'+s;
  if(cache){
    for(const p of f.p)key+='|'+p[a]+','+p[c];
    if(cache.has(key))return cache.get(key);
  }
  let mask=0;
  const corners=f.p.map(pt=>{
    const v=[0,0,0];v[axis]=s;
    v[a]=pt[a]>.5?1:-1;
    const left=neighbourBit(...v);
    v[c]=pt[c]>.5?1:-1;
    const diag=neighbourBit(...v);
    v[a]=0;
    const right=neighbourBit(...v);
    mask|=left|diag|right;
    return {left,diag,right,kx:Math.abs(pt[a]-.5)*2,ky:Math.abs(pt[c]-.5)*2};
  });
  const info={mask,corners,table:null};
  if(cache&&cache.size<4096)cache.set(key,info);
  return info;
}
function faceShading(f,adj){
  const info=f.shading;
  if(!info||!(adj&info.mask))return null;
  const key=adj&info.mask;
  const table=info.table||(info.table=new Map());
  let out=table.get(key);
  if(!out){
    out=info.corners.map(({left,diag,right,kx,ky})=>{
      const l=key&left,r=key&right;
      return 1-Math.min(.37,.115*((l?kx:0)+(r?ky:0)+(((key&diag)||(l&&r))?kx*ky:0)));
    });
    table.set(key,out);
  }
  return out;
}
// Only the unique geometry and per-block instance data live beyond mesh construction.
function makeScene(lib,data,options){
  const {atlas,model,wires}=lib;
  const dynamic=new Map(),missing=new Set(),skipped=new Set();
  const simplified=new Set();
  const specials=makeSpecials((key,texture)=>dynamic.set(key,texture),lib,simplified);
  const baked=new WeakMap(),shapeCache=new WeakMap(),signCache=new Map(),byName=new Map();
  const marks=new Map(),aoCache=new Map(),sameModel=new Map();
  let faceID=0;
  const annotated=/^minecraft:(observer|dropper|dispenser|sticky_piston|obsidian)$/;
  const selected=b=>(options.region<0||options.region===b.region) && sectionIncludes(options,b);
  let count=0,entities=0,nonGeometry=0;
  const skip=/^minecraft:(barrier|light|structure_void|moving_piston)$/;
  const cutout=/(?:glass|_leaves$|ice$|_portal$|slime_block|honey_block|scaffolding|spawner|_grate|mangrove_roots|cobweb|_coral_fan|beacon|cactus|_bars$|powder_snow)/;
  function bake(f,owner,cache=baked){
    if(cache.has(f)) return cache.get(f);
    const [u,v]=f.uv[0],a=vector(f.p[0],f.p[1]),b=vector(f.p[0],f.p[3]),n=cross(a,b);
    const norm=Math.hypot(...n)||1;
    for (let j=0;j<3;j++)n[j]/=norm;
    let t=dynamic.get(f.tex)||atlas.get(f.tex);
    if(!t){missing.add(f.tex);t=atlas.get('block/magenta_concrete')}
    let light=f.shade===false?1:(0.77*n[0]*n[0]+(n[1]>0?1.02:0.54)*n[1]*n[1]+0.875*n[2]*n[2]);
    if(/lava|_portal|glowstone|redstone_torch$|_lamp_on/.test(f.tex))light=1.04;
    const obj={n,p:f.p,o:f.p[0],a,b,u,v,du:f.uv[1][0]-u,dv:f.uv[1][1]-v,eu:f.uv[3][0]-u,ev:f.uv[3][1]-v,
      light,t,tint:f.tint||[1,1,1],c:sides[f.cull],ao:f.ao!==false&&f.shade!==false};
    if(options.signal&&owner&&cache!==baked&&t.w===16&&t.h===16){
      const annotated=engineeringTexture(f,owner,t,n,a,b);
      if(annotated)Object.assign(obj,{t:annotated,u:0,v:0,du:0,dv:1,eu:1,ev:0});
    }
    obj.mask=obj.c?neighbourBit(...obj.c):0;
    obj.shading=options.ao?prepareCorners(obj,aoCache):null;
    obj.faceID=faceID++;
    cache.set(f,obj);
    return obj;
  }
  function base(b){
    let r=shapeCache.get(b.props);
    if(r&&r.name===b.name)return r;
    const signKey=b.name.endsWith('_sign')?JSON.stringify([b.name,b.props,b.nbt?.front_text,b.nbt?.back_text,b.nbt?.Text1,b.nbt?.Text2,b.nbt?.Text3,b.nbt?.Text4,b.nbt?.Color,b.nbt?.GlowingText]):'';
    if(signKey&&signCache.has(signKey))return signCache.get(signKey);
    // NBT compounds have no property order. A city split into many regions
    // otherwise compiles the same wall or stair hundreds of times.
    const state=signKey?null:b.name+'|'+JSON.stringify(b.props,Object.keys(b.props||{}).sort());
    if(state&&byName.has(state)){
      const shared=byName.get(state);
      if(b.props)shapeCache.set(b.props,shared);
      return shared;
    }
    let fs=b.name==='minecraft:redstone_wire'&&options.signal?wires(b.props):model(b.name,b.props);
    // Some exported palettes use copper_slab without the cut_ prefix.
    // Keep the original material ID and slab half in the source/statistics.
    if(!fs.length&&b.name==='minecraft:copper_slab'&&atlas.has('block/copper_block')){
      fs=model('minecraft:cut_copper_slab',b.props).map(f=>({...f,tex:'block/copper_block'}));
      if(fs.length)simplified.add('非标准 copper_slab 使用铜材质台阶模型');
    }
    if(!fs.length || b.name==='minecraft:bell' || /(?:_sign|_banner|_head|_skull|_bed|_shulker_box|:shulker_box|:water|:lava)$/.test(b.name)){
      let sp=specials.block(b,fs);
      if(sp?.length){
        const result={name:b.name,faces:sp.map(f=>bake(f)),solid:false};
        if(signKey)signCache.set(signKey,result);
        else {byName.set(state,result);if(b.props)shapeCache.set(b.props,result)}
        return result;
      }
      if(b.name==='minecraft:bell'&&specials.extra)fs=fs.concat(specials.extra(b)||[]);
    }
    // A wall can explicitly have neither a post nor connecting arms. This
    // is an empty multipart mesh, not an unknown block.
    const emptyWall=b.name.startsWith('minecraft:')&&b.name.endsWith('_wall')&&b.props?.up==='false'&&
      ['west','north','east','south'].every(d=>b.props[d]==='none'||b.props[d]==='false');
    // The upper halves for pitcher crop stages 0–2 have a particle
    // texture but intentionally no elements in the Java resource library.
    const emptyCrop=b.name==='minecraft:pitcher_crop'&&b.props?.half==='upper'&&/^[012]$/.test(b.props.age);
    if(!fs.length&&!emptyWall&&!emptyCrop){
      missing.add(b.name);
      fs=model('minecraft:magenta_concrete',{});
    }
    // Direction and power can change painted arrows even for identical
    // model parts. Keep the marked versions separate from regular textures.
    let cache=baked;
    if(options.signal&&annotated.test(b.name)){
      const key=JSON.stringify([b.name,b.props?.facing,b.props?.powered]);
      if(!marks.has(key))marks.set(key,new WeakMap());
      cache=marks.get(key);
    }
    const faces=fs.map(f=>bake(f,b,cache));
    // Properties like note/instrument and waterlogged may be different
    // while every face is identical. Only the mesh is merged; source
    // palette entries and all material statistics stay intact.
    const identity=b.name+'|'+faces.map(f=>f.faceID).join(',');
    if(sameModel.has(identity)){
      r=sameModel.get(identity);
      if(state)byName.set(state,r);
      if(b.props)shapeCache.set(b.props,r);
      return r;
    }
    const full=!cutout.test(b.name)&&faces.length>=6&&
      new Set(faces.filter(f=>f.c&&f.p.every(pt=>pt.every(a=>a===1||a===0))).map(f=>f.c)).size===6;
    r={name:b.name,faces,solid:full};
    sameModel.set(identity,r);
    if(state)byName.set(state,r);
    if(b.props)shapeCache.set(b.props,r);
    return r;
  }
  // Both the regular and tiled builders share the same model, entity and
  // occlusion caches. The latter supplies one padded volume at a time.
  const kinds=[],batches=[],tables=new WeakMap(),entityModels=new Map();
  let entityFaces=0,textCompiler;
  function entityVariant(e,lookup){
    if(e.name==='minecraft:text_display'){
      textCompiler??=makeTextCompiler(variantFor,simplified,data,options.textBackground!==false);
      return textCompiler(e);
    }
    // Only minecarts use the block below their origin. In an entity hall
    // thousands of unrelated lookups used to decompress neighbourhoods.
    let rail;
    if(e.name.endsWith('minecart')){
      const x=Math.floor(e.x),y=Math.floor(e.y),z=Math.floor(e.z);
      rail=lookup(x,y,z);
      if(!rail?.name.endsWith('rail'))rail=lookup(x,y-1,z);
    }
    let key=specials.entityKey(e,rail);
    if(entityModels.has(key))return entityModels.get(key);
    // Random floating-point poses can otherwise turn every placement
    // into a full mesh. Preserve all placements and reuse a bounded set
    // of poses only after the distinct-geometry budget is reached.
    if(entityFaces>=96000&&e.name==='minecraft:armor_stand'){
      const n=e.nbt||{},angle=Number(n.Rotation?.[0])||0;
      const yaw=((Math.round(angle/5)*5)%360+360)%360;
      e={...e,nbt:{Rotation:[yaw,0],ShowArms:!!(n.ShowArms??n.show_arms),Small:!!(n.Small??n.small),
        Invisible:!!(n.Invisible??n.invisible),NoBasePlate:!!(n.NoBasePlate??n.no_base_plate)}};
      key=specials.entityKey(e);
      simplified.add('大量不同姿态的盔甲架已合并为相近朝向');
      if(entityModels.has(key))return entityModels.get(key);
    }
    const fs=specials.entity(e,rail);
    if(!fs){skipped.add(e.name);return null}
    if(!fs.length)return null;
    const variant=variantFor({faces:fs.map(f=>bake(f))},0);
    entityFaces+=fs.length;
    entityModels.set(key,variant);
    return variant;
  }
  if(data.compilerOnly)return {base,variantFor,entityVariant,bake,specials,kinds,skip,missing,skipped,simplified};
  const blocks=data.blocks;
  let lx=Infinity,ly=Infinity,lz=Infinity,hx=-Infinity,hy=-Infinity,hz=-Infinity;
  for(const b of blocks){
    if(!selected(b))continue;
    lx=Math.min(lx,b.x);ly=Math.min(ly,b.y);lz=Math.min(lz,b.z);
    hx=Math.max(hx,b.x);hy=Math.max(hy,b.y);hz=Math.max(hz,b.z);
  }
  const sx=hx-lx+3,sz=hz-lz+3,sy=hy-ly+3,volume=sx*sy*sz;
  const dense=volume>0&&volume<=Math.min(16e6,Math.max(2097152,blocks.length*32));
  const numeric=Number.isSafeInteger(volume)&&volume>0;
  const grid=dense?new Int32Array(volume):new Map();
  const index=numeric?(x,y,z)=>((y-ly+1)*sz+(z-lz+1))*sx+(x-lx+1):loc;
  const at=dense?k=>grid[k]:k=>grid.get(k)||0;
  // The sign encodes opacity. Zero denotes air, including the one-cell border.
  for(let i=0;i<blocks.length;i++){
    const b=blocks[i];
    if(!selected(b))continue;
    if(skip.test(b.name)){nonGeometry++;continue}
    const key=index(b.x,b.y,b.z),id=base(b).solid?i+1:-1-i;
    if(dense)grid[key]=id;else grid.set(key,id);
  }
  const offsets=dirs=>dirs.map(([x,y,z])=>({x,y,z,d:(y*sz+z)*sx+x,flag:neighbourBit(x,y,z)}));
  const near=offsets(axisOffsets),far=offsets(otherOffsets);
  // Preserve uncropped geometry once, so a moving Y cutoff can expose even
  // fully enclosed blocks without rebuilding the neighbour map on every input.
  const motion=options.cut==null&&data.regions?{kinds:[],batches:[],count:0}:null;
  let mb=null;
  function remember(b,shape,entity,variant,topVariant,adj){
    if(!motion)return;
    if(!mb||mb.used===mb.limit||mb.entity!==entity){
      const limit=Math.min(16384,entity?data.entities.length:blocks.length);
      mb={used:0,limit,entity,xyz:entity?new Float64Array(3*limit):new Int32Array(3*limit),ids:new Uint32Array(limit),
        whole:new Int32Array(limit),top:new Int32Array(limit),adj:new Uint32Array(limit),lo:Infinity,hi:-Infinity};
      motion.batches.push(mb);
    }
    if(shape.motionId==null){
      shape.motionId=motion.kinds.length;
      motion.kinds.push({faces:shape.faces});
    }
    const i=mb.used++,j=i*3;
    mb.xyz[j]=b.x;mb.xyz[j+1]=b.y;mb.xyz[j+2]=b.z;mb.ids[i]=shape.motionId;
    if(variant.textDisplay){
      const n=variant.faces[0].textRun?.count||1;
      (mb.texts??=new Uint16Array(mb.limit))[i]=n;
      mb.extra=(mb.extra||0)+n-1;mb.textCount=(mb.textCount||0)+n;
    }
    mb.whole[i]=variant.id;mb.top[i]=topVariant.id;mb.adj[i]=adj;
    mb.lo=Math.min(mb.lo,b.y);mb.hi=Math.max(mb.hi,b.y);motion.count++;
  }
  let faceCount=0,instances=0,batch=null;
  // An instance costs 20 bytes for blocks and 32 bytes for non-integral entities.
  // Culling changes only the shared variant index, never duplicates vertex buffers.
  function append(b,variant,adj,isEntity){
    if(variant.id<0)return;
    if(!batch||batch.used===batch.limit||batch.entity!==isEntity){
      const limit=Math.min(16384,isEntity?data.entities.length:blocks.length);
      batch={used:0,limit,entity:isEntity,xyz:isEntity?new Float64Array(limit*3):new Int32Array(limit*3),
        ids:new Uint32Array(limit),bits:new Uint32Array(limit)};
      batches.push(batch);
    }
    const i=batch.used++,k=i*3;
    batch.xyz[k]=b.x;batch.xyz[k+1]=b.y;batch.xyz[k+2]=b.z;
    batch.ids[i]=variant.id;batch.bits[i]=adj;
    faceCount+=variant.faces.length;instances++;
  }
  function variantFor(r,mask){
    let variants=tables.get(r);
    if(!variants){variants=new Map();tables.set(r,variants)}
    let variant=variants.get(mask);
    if(variant)return variant;
    const faces=mask?r.faces.filter(f=>!(f.mask&mask)):r.faces;
    let ao=0;
    for(const f of faces)if(f.shading)ao|=f.shading.mask;
    variant={id:faces.length?kinds.length:-1,faces,ao};
    if(faces.length)kinds.push(variant);
    variants.set(mask,variant);
    return variant;
  }
  for(let i=0;i<blocks.length;i++){
    const b=blocks[i];if(!selected(b))continue;
    const key=index(b.x,b.y,b.z);
    if(Math.abs(at(key))!==i+1)continue;
    count++;
    const r=base(b);
    if(r.cull===undefined){
      r.cull=r.faces.reduce((a,f)=>a|f.mask,0);
      r.self=/glass|ice|slime_block|honey_block|nether_portal/.test(b.name);
    }
    let mask=0;
    if(r.cull)for(const o of near){
      if(!(o.flag&r.cull))continue;
      const id=at(numeric?key+o.d:index(b.x+o.x,b.y+o.y,b.z+o.z));
      if(id>0||(id<0&&r.self&&blocks[-id-1].name===b.name))mask|=o.flag;
    }
    const variant=variantFor(r,mask);
    const surface=motion&&(mask&(1<<22))?variantFor(r,mask&~(1<<22)):variant;
    if(variant.id<0&&surface.id<0){remember(b,r,false,variant,surface,0);continue}
    let adj=0;
    const needed=variant.ao|(surface.ao&0x3ffff);
    if(needed)for(const o of far){
      if((o.flag&needed)&&at(numeric?key+o.d:index(b.x+o.x,b.y+o.y,b.z+o.z))>0)adj|=o.flag;
    }
    remember(b,r,false,variant,surface,adj);
    append(b,variant,adj,false);
  }
  function blockAt(x,y,z){
    if(x<lx||x>hx||y<ly||y>hy||z<lz||z>hz)return null;
    return blocks[Math.abs(at(index(x,y,z)))-1];
  }
  let textCount=0,textRadius=0;
  if(options.entities||options.textDisplays)for(const e of data.entities){
    if(e.name==='minecraft:text_display'?options.textDisplays===false:!options.entities)continue;
    if(!selected(e)||!Number.isFinite(e.x+e.y+e.z)||Math.max(Math.abs(e.x),Math.abs(e.y),Math.abs(e.z))>1e9)continue;
    const variant=entityVariant(e,blockAt);
    if(!variant)continue;
    // Keep distant entity-only selections close to the GPU's local origin.
    if(!count){
      lx=Math.min(lx,e.x);ly=Math.min(ly,e.y);lz=Math.min(lz,e.z);
      hx=Math.max(hx,e.x);hy=Math.max(hy,e.y);hz=Math.max(hz,e.z);
    }
    append(e,variant,0,true);entities++;
    if(variant.textDisplay)textCount++;
  }
  for(const batch of batches)if(batch.entity){
    if(textCount){
      const {removed,radius}=compactTextBatch(batch,kinds);
      textRadius=Math.max(textRadius,radius);instances-=removed;faceCount-=removed;
    }
    if(motion)for(let i=0,j=0;i<batch.used;i++,j+=3){
      const v=kinds[batch.ids[i]];
      remember({x:batch.xyz[j],y:batch.xyz[j+1],z:batch.xyz[j+2]},v,true,v,v,0);
    }
  }
  const mid=Number.isFinite(lx)?[(lx+hx)/2,(ly+hy)/2,(lz+hz)/2]:[0,0,0];
  if(motion){motion.mid=mid;motion.textRadius=textRadius;motion.textCount=textCount}
  return {batches,kinds,mid,instances,faceCount,count,entities,textCount,textRadius,missing:[...missing],skipped:[...skipped],simplified:[...simplified],nonGeometry,motion};
}

// When slicing at an integer Y, only neighbours directly above the new
// surface disappear. Each placement carries that second face mask in advance.
function sliceScene(full,cut){
  if(cut==null||!full.motion)return full;
  const batches=[],kinds=full.kinds;
  let count=0,entities=0,textCount=0,instances=0,faceCount=0;
  let lx=Infinity,ly=Infinity,lz=Infinity,hx=-Infinity,hy=-Infinity,hz=-Infinity;
  for(const b of full.motion.batches){
    if(b.lo>=cut+1)continue;
    const xyz=new b.xyz.constructor(3*b.used),ids=new Uint32Array(b.used),bits=new Uint32Array(b.used);
    let used=0;
    for(let i=0,j=0;i<b.used;i++,j+=3){
      const y=b.xyz[j+1];
      if(y>=cut+1)continue;
      if(b.entity){
        const kind=kinds[b.whole[i]],n=kind?.faces[0]?.textRun?.count||1;
        entities+=n;if(kind?.textDisplay)textCount+=n;
      }else count++;
      if(!b.entity||!count){
        lx=Math.min(lx,b.xyz[j]);ly=Math.min(ly,y);lz=Math.min(lz,b.xyz[j+2]);
        hx=Math.max(hx,b.xyz[j]);hy=Math.max(hy,y);hz=Math.max(hz,b.xyz[j+2]);
      }
      const exposed=y===cut,id=exposed?b.top[i]:b.whole[i];
      if(id<0)continue;
      const p=used*3;
      xyz[p]=b.xyz[j];xyz[p+1]=y;xyz[p+2]=b.xyz[j+2];
      ids[used]=id;bits[used]=exposed?b.adj[i]&0x3ffff:b.adj[i];used++;
      faceCount+=kinds[id].faces.length;
    }
    if(used)batches.push({xyz,ids,bits,used,entity:b.entity});
    instances+=used;
  }
  const mid=count||entities?[(lx+hx)/2,(ly+hy)/2,(lz+hz)/2]:[0,0,0];
  return {batches,kinds,mid,instances,faceCount,count,entities,textCount,textRadius:full.textRadius,motion:full.motion,
    missing:full.missing,skipped:full.skipped,simplified:full.simplified,nonGeometry:full.nonGeometry};
}
