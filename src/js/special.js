// Block entities and fluid surfaces that have no complete JSON block model.
globalThis.makeSpecials = function makeSpecials(registerTexture,lib,simplified) {
  'use strict';
  const dye = {
    white:0xf9fffe,orange:0xf9801d,magenta:0xc74ebd,light_blue:0x3ab3da,
    yellow:0xfed83d,lime:0x80c71f,pink:0xf38baa,gray:0x474f52,
    light_gray:0x9d9d97,cyan:0x169c9c,purple:0x8932b8,blue:0x3c44aa,
    brown:0x835432,green:0x5e7c16,red:0xb02e26,black:0x1d1d21
  };
  const components = n => [n >> 16, (n >> 8) & 255, n & 255];
  const ns = a => a.name.replace(/^minecraft:/, '');
  const textCache = new Map(), textCanvases = new Map(), plainLines=new Map();
  // Keep the old upper bound on pixel storage, but charge by visible ink.
  let textPixels=0;
  const pixelLimit=1024*208*104;
  const tau = Math.PI * 2;
  const angle = face => ({south:0,west:1,north:2,east:3}[face] || 0) * tau / 4;
  const finite = n => Number.isFinite(+n) ? +n : 0;
  const fullUV = [0,0,1,1];

  // Input geometry is in sixteenths of a block. All UV rectangles are in
  // texture pixels before normalization, including non-square entity textures.
  function box(out, tex, bounds, mapping, width=1, height=width, tint) {
    const [x,y,z,X,Y,Z] = bounds.map(v => v/16);
    const corners = {
      south:[[x,Y,Z],[x,y,Z],[X,y,Z],[X,Y,Z]],
      north:[[X,Y,z],[X,y,z],[x,y,z],[x,Y,z]],
      east:[[X,Y,Z],[X,y,Z],[X,y,z],[X,Y,z]],
      west:[[x,Y,z],[x,y,z],[x,y,Z],[x,Y,Z]],
      up:[[x,Y,z],[x,Y,Z],[X,Y,Z],[X,Y,z]],
      down:[[x,y,Z],[x,y,z],[X,y,z],[X,y,Z]]
    };
    for (const side of Object.keys(corners)) {
      const rect = mapping ? (side in mapping ? mapping[side] : mapping.all) : fullUV;
      if (!rect) continue;
      const [a,b,c,d,turn=0] = rect;
      const uv = [[a/width,b/height],[a/width,d/height],[c/width,d/height],[c/width,b/height]];
      if (turn) uv.push(...uv.splice(0,turn));
      out.push({p:corners[side],uv,tex,tint:tint || [1,1,1]});
    }
    return out;
  }
  function rotate(out, yaw, center=.5, tilt=0, pivotY=.5) {
    if (!yaw && !tilt) return out;
    const c=Math.cos(yaw),s=Math.sin(yaw),a=Math.cos(tilt),b=Math.sin(tilt);
    for (const f of out) for (const v of f.p) {
      const x=v[0]-center, y=v[1]-pivotY, z=v[2]-center;
      const u=x*a-y*b;
      v[0]=center+u*c-z*s;
      v[1]=pivotY+x*b+y*a;
      v[2]=center+u*s+z*c;
    }
    return out;
  }

  function componentText(item, depth=0) {
    if (item == null || depth>12) return '';
    if (Array.isArray(item)) return item.map(el => componentText(el,depth+1)).join('');
    if (typeof item === 'object') return componentText(item.text ?? item.translate,depth+1) + componentText(item.extra,depth+1);
    if (typeof item === 'string' && /^\s*[\[{"]/.test(item)) {
      try { return componentText(JSON.parse(item), depth+1); } catch {}
    }
    return String(item).replace(/§[a-fk-or0-9]/ig,'');
  }
  // One reusable scratch canvas for each board width. Identical lines can
  // share a texture even when the other three lines or the facing differ.
  function ink(line,color,glow,width) {
    const key=JSON.stringify([line,color,glow,width]);
    if(textCache.has(key))return textCache.get(key);
    if(textCache.size>=65536||textPixels>=pixelLimit){simplified?.add('部分告示牌文字超出贴图预算');return}
    const height=44, center=height/2;
    let ctx=textCanvases.get(width);
    if(!ctx){
      const canvas=typeof document==='undefined' ? new OffscreenCanvas(width,height)
        : Object.assign(document.createElement('canvas'),{width,height});
      ctx=canvas.getContext('2d',{willReadFrequently:true});
      ctx.font = 'bold 19px "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
      ctx.textAlign='center';
      ctx.textBaseline='middle';
      ctx.lineWidth = 2.2;
      textCanvases.set(width,ctx);
    }else ctx.clearRect(0,0,width,height);
    ctx.fillStyle='rgb('+components(color).map(c=>Math.round(c*(glow?1:.44))).join(',')+')';
    ctx.strokeStyle=color===dye.black?'#ececec':'rgba(12,12,12,.74)';
    if(glow)ctx.strokeText(line,width/2,center,width-12);
    ctx.fillText(line,width/2,center,width-12);
    const pixels=ctx.getImageData(0,0,width,height).data;
    let x0=width,y0=height,x1=0,y1=0;
    for(let y=0,p=3;y<height;y++)for(let x=0;x<width;x++,p+=4){
      if(!pixels[p])continue;
      if(x<x0)x0=x;if(x>=x1)x1=x+1;
      if(y<y0)y0=y;if(y>=y1)y1=y+1;
    }
    if(x1<=x0||y1<=y0){textCache.set(key,null);return}
    const w=x1-x0,h=y1-y0;
    if(textPixels+w*h>pixelLimit){textPixels=pixelLimit;simplified?.add('部分告示牌文字超出贴图预算');return}
    const rgba=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++){
      const p=((y+y0)*width+x0)*4;
      rgba.set(pixels.subarray(p,p+w*4),y*w*4);
    }
    const texture='custom/sign_'+textCache.size;
    const rect={texture,x0,x1,y0:y0-center,y1:y1-center,planes:new Map()};
    registerTexture(texture,{w,h,blend:false,rgba});
    textPixels+=w*h;
    textCache.set(key,rect);
    return rect;
  }
  function textPlane(out, data, face, bounds, hanging, yaw) {
    if (!Array.isArray(data?.messages) || !registerTexture) return;
    if (typeof document==='undefined' && typeof OffscreenCanvas==='undefined') return;
    const glow=!!data.has_glowing_text,color=dye[data.color]??dye.black;
    const width=hanging?148:208, back=face==='north';
    const [x,,z,X,Y,Z]=bounds,dx=(X-x)/width,dy=(Y-bounds[1])/104;
    for(let i=0;i<Math.min(4,data.messages.length);i++){
      const message=data.messages[i];
      let line=plainLines.get(message);
      if(line===undefined){
        line=componentText(message).slice(0,96);
        if(typeof message==='string'&&message.length<256&&plainLines.size<8192)plainLines.set(message,line);
      }
      if(!line.trim())continue;
      const t=ink(line,color,glow,width);
      if(!t)continue;
      const slot=[i,face,yaw,Y,z].join('|'),hit=t.planes.get(slot);
      if(hit){out.push(hit);continue}
      const base=19+i*22,top=base+t.y0,bottom=base+t.y1;
      const left=back?X-t.x1*dx:x+t.x0*dx,right=back?X-t.x0*dx:x+t.x1*dx;
      const ext=[left,Y-Math.min(bottom,104)*dy,z-.018,right,Y-Math.max(top,0)*dy,Z+.018];
      const uv=[0,Math.max(0,-top)/(bottom-top),1,1-Math.max(0,bottom-104)/(bottom-top)];
      const plane=box([],t.texture,ext,{[face]:uv});
      if(glow)plane[0].shade=false;
      rotate(plane,yaw);
      t.planes.set(slot,plane[0]);out.push(plane[0]);
    }
  }
  function sign(name,props,nbt,model) {
    const wall=name.includes('_wall_'), hanging=name.includes('_hanging_');
    const wood=name.replace(/(?:_wall)?(?:_hanging)?_sign$/,'');
    const tex='entity/signs/'+(hanging?'hanging/':'')+wood;
    const out=[];
    let bounds;
    // Modern clients use block models for the board, post, and chains.
    // Text is per-NBT and must never mutate those shared model faces.
    if (model?.length) {
      const y=wall?13/3:28/3, z=wall?1:8;
      bounds=hanging?[1,0,7,15,10,9]:[0,y,z-2/3,16,y+8,z+2/3];
    } else if (hanging) {
      bounds=[1,0,7,15,10,9];
      box(out,tex,bounds,{
        south:[2,14,16,24],north:[18,14,32,24],east:[16,14,18,24],west:[0,14,2,24],
        up:[2,12,16,14],down:[16,12,30,14]
      },64,32);
      if (wall) box(out,tex,[0,14,6,16,16,10],{up:[4,0,20,4],down:[20,0,36,4],all:[4,4,20,6]},64,32);
      if (!wall && props.attached==='true') {
        box(out,tex,[2,10,8,14,16,8],{north:[26,6,14,12],south:[14,6,26,12]},64,32);
      } else {
        for (const x of [3,13]) {
          box(out,tex,[x-1.5,10,8,x+1.5,16,8],{south:[0,6,3,12],north:[0,6,3,12]},64,32);
          box(out,tex,[x,10,6.5,x,16,9.5],{east:[6,6,9,12],west:[6,6,9,12]},64,32);
        }
      }
    } else {
      const y=wall?10/3:28/3, z=wall?1:8;
      bounds=[0,y,z-2/3,16,y+8,z+2/3];
      box(out,tex,bounds,{
        south:[2,2,26,14],north:[28,2,52,14],west:[0,2,2,14],
        east:[26,2,28,14],up:[2,0,26,2],down:[26,0,50,2]
      },64,32);
      if (!wall) box(out,tex,[8-2/3,0,8-2/3,8+2/3,y,8+2/3],{
        all:[2,16,4,30],up:[2,14,4,16],down:[4,14,6,16]
      },64,32);
    }
    const yaw=wall?angle(props.facing):finite(props.rotation)*tau/16;
    rotate(out,yaw);
    textPlane(out,nbt?.front_text || {messages:[1,2,3,4].map(i=>nbt?.['Text'+i]),color:nbt?.Color,has_glowing_text:nbt?.GlowingText},'south',bounds,hanging,yaw);
    textPlane(out,nbt?.back_text,'north',bounds,hanging,yaw);
    return model?.length ? model.concat(out) : out;
  }

  function chest(name,props) {
    let kind=name==='ender_chest'?'ender':name==='trapped_chest'?'trapped':'normal';
    if (name.includes('copper')) {
      const stage=name.match(/(exposed|weathered|oxidized)_copper_chest$/);
      kind='copper'+(stage?'_'+stage[1]:'');
    }
    const left=props.type==='right',right=props.type==='left';
    const out=[],tex='entity/chest/'+kind+(left?'_left':right?'_right':'');
    const x=right?0:1,X=left?16:15,w=X-x;
    // The state uses the chest's own left/right. Texture layout follows the viewer.
    const sideMap=(a,b) => ({
      south:[14+w,a,14,b],north:[28+w,a,28+2*w,b],
      east:left?null:[0,a,14,b],west:right?null:[14+w,a,28+w,b]
    });
    box(out,tex,[x,0,1,X,10,15],{
      ...sideMap(33,43),up:[14+w,19,14+2*w,33],down:[14,19,14+w,33]
    },64);
    box(out,tex,[x,10,1,X,14,15],{
      ...sideMap(18,14),up:[14+2*w,0,14+w,14],down:[14,0,14+w,14]
    },64);
    const u=left?15:right?0:7;
    box(out,tex,[u,8,15,u+(left||right?1:2),12,16],{
      all:[1,1,left||right?2:3,5],up:[1,0,2,1],down:[1,0,2,1],
      west:left?[3,1,4,5]:[0,1,1,5],east:right?[2,1,3,5]:[3,1,4,5]
    },64);
    return rotate(out,angle(props.facing));
  }

  function shulker(name,props) {
    const color=name.replace(/_?shulker_box$/,'');
    const tex='entity/shulker/shulker'+(color?'_'+color:'');
    const out=[];
    box(out,tex,[0,4,0,16,16,16],{up:[16,0,32,16],all:[0,16,16,28],down:null},64);
    box(out,tex,[.015,0,.015,15.985,8,15.985],{down:[32,28,48,44],up:null,all:[0,44,16,52]},64);
    const face=props.facing || 'up';
    if (face==='up') return out;
    if (face==='down') return rotate(out,0,.5,Math.PI);
    return rotate(out,angle(face)-angle('west'),.5,Math.PI/2);
  }

  function bed(name,props) {
    const tex='entity/bed/'+name.slice(0,-4),head=props.part==='head',out=[];
    const v=head?6:28;
    box(out,tex,[0,3,0,16,9,16],{
      up:[6,v,22,v+16],down:[28,v,44,v+16],
      north:head?[6,0,22,6]:null,south:head?null:[22,28,38,22],
      west:[0,v,6,v+16,1],east:[22,v,28,v+16,3]
    },64);
    const z=head?0:13;
    for(const x of [0,13]) box(out,tex,[x,0,z,x+3,3,z+3],{all:[50,3,53,6],down:[53,0,56,3]},64);
    return rotate(out,angle(props.facing)+Math.PI);
  }

  function banner(name,props) {
    const wall=name.includes('_wall_');
    const col=components(dye[name.replace(/(?:_wall)?_banner$/,'')]??dye.white).map(v=>v/255);
    const out=[],z=wall?1:8,y=wall?15:28;
    if (!wall) box(out,'block/oak_planks',[7.3,0,7.3,8.7,y,8.7]);
    box(out,'block/oak_planks',[1.3,y-.67,z-.67,14.7,y+.67,z+.67]);
    box(out,'entity/banner/base',[1.33,y-26.67,z+.4,14.67,y,z+1.07],{
      all:[1,1,21,41],north:[22,1,42,41]
    },64,64,col);
    return rotate(out,wall ? angle(props.facing) : finite(props.rotation)*tau/16);
  }

  function fluid(name,props) {
    const water=name!=='lava',out=[];
    const level=finite(props.level);
    const h=level>0 && level<8 ? (8-level)/9 : 8/9;
    box(out,water?'block/water_still':'block/lava_still',[0,0,0,16,h*16,16],
      {all:[0,1-h,1,1],up:fullUV,down:fullUV},1,1,water?[.247,.463,.894]:[1,1,1]);
    if (!water) out.forEach(face=>face.shade=false);
    return out;
  }

  // Heads use the 8 x 8 skin regions from entity textures, not block sprites.
  // Player heads use the built-in skin so no profile or network lookup is needed.
  const heads={
    skeleton_skull:['entity/skeleton/skeleton',32],
    wither_skeleton_skull:['entity/skeleton/wither_skeleton',32],
    creeper_head:['entity/creeper/creeper',32],
    zombie_head:['entity/zombie/zombie',64],
    player_head:['entity/player/wide/steve',64]
  };
  // Static block-entity meshes. The six rectangles follow the entity atlas's
  // standard unfolded cuboid layout, measured in texture pixels.
  function skinBox(out,tex,rect,u,v,w,h,d,size) {
    box(out,tex,rect,{
      up:[u+d,v,u+d+w,v+d],down:[u+d+w,v+d,u+d+2*w,v],
      west:[u,v+d,u+d,v+d+h],south:[u+d,v+d,u+d+w,v+d+h],
      east:[u+d+w,v+d,u+2*d+w,v+d+h],north:[u+2*d+w,v+d,u+2*d+2*w,v+d+h]
    },size);
  }
  function snoutedHead(id,wall,props) {
    const out=[],y=wall?4:0,z=wall?0:4;
    if(id==='piglin_head'){
      const t='entity/piglin/piglin';
      skinBox(out,t,[3,y,z,13,y+8,z+8],0,0,10,8,8,64);
      skinBox(out,t,[6,y,z+8,10,y+4,z+9],31,1,4,4,1,64);
      for(const x of [5,10])skinBox(out,t,[x,y,z+8,x+1,y+2,z+10],1,0,1,2,2,64);
      for(const x of [0,13]){
        const ear=[];
        skinBox(ear,t,[x,y+3,z+3,x+3,y+8,z+4],x?51:39,9,3,5,1,64);
        out.push(...rotate(ear,0,x?13/16:3/16,x?-.4:.4,(y+8)/16));
      }
    }else{
      const t='entity/enderdragon/dragon',a=wall?3:0,b=wall?0:3;
      skinBox(out,t,[3,a,b,13,a+10,b+10],112,30,16,16,16,256);
      skinBox(out,t,[4.25,a+2.5,b+10,11.75,a+5.625,b+20],176,44,12,5,16,256);
      skinBox(out,t,[4.25,a,b+10,11.75,a+2.5,b+20],176,65,12,4,16,256);
      for(const x of [4,10.75]){
        skinBox(out,t,[x,a+10,b+1,x+1.25,a+12.5,b+4.75],0,0,2,4,6,256);
        skinBox(out,t,[x,a+5.625,b+17,x+1.25,a+6.875,b+19.5],112,0,2,2,4,256);
      }
    }
    return rotate(out,wall?angle(props.facing):finite(props.rotation)*tau/16);
  }
  function pot(){
    const out=[],base='entity/decorated_pot/decorated_pot_base';
    box(out,'entity/decorated_pot/decorated_pot_side',[1,0,1,15,16,15],
      {all:[1,0,15,16],up:null,down:null},16);
    box(out,base,[1,0,1,15,16,15],{up:[0,13,14,27],down:[14,13,28,27]},32);
    box(out,base,[5,16,5,11,17,11],{all:[0,11,6,12],up:null,down:null},32);
    box(out,base,[4,17,4,12,20,12],{up:[8,0,16,8],all:[0,8,8,11],down:[16,0,24,8]},32);
    return out;
  }
  function conduit(){
    return box([],'entity/conduit/base',[5,5,5,11,11,11],{
      up:[6,0,12,6],down:[12,0,18,6],west:[0,6,6,12],south:[6,6,12,12],
      east:[12,6,18,12],north:[18,6,24,12]
    },32,16);
  }
  function head(name,props) {
    const id=name.replace('_wall_','_');
    if (id==='piglin_head'||id==='dragon_head')return snoutedHead(id,id!==name,props);
    if (!Object.hasOwn(heads,id)) return null;
    const [tex,h]=heads[id],wall=id!==name,out=[];
    const y=wall?4:0,z=wall?0:4;
    box(out,tex,[4,y,z,12,y+8,z+8],{
      south:[8,8,16,16],north:[24,8,32,16],
      west:[0,8,8,16],east:[16,8,24,16],
      up:[8,0,16,8],down:[16,8,24,0]
    },64,h);
    return rotate(out,wall?angle(props.facing):finite(props.rotation)*tau/16);
  }

  function resolveBlock(b,model) {
    if (!b.name.startsWith('minecraft:')) return null;
    const name=ns(b),props=b.props || {};
    if (name.endsWith('_sign')) return sign(name,props,b.nbt,model);
    if (name.endsWith('_skull') || name.endsWith('_head')) return head(name,props);
    if (name==='decorated_pot') return pot();
    if (name==='conduit') return conduit();
    if (name==='end_portal'||name==='end_gateway'){
      // Static star field. A portal only has two horizontal surfaces.
      const portal=name==='end_portal';
      const out=box([],'entity/end_portal/end_portal',[0,0,0,16,portal?12:16,16],
        portal?{up:fullUV,down:fullUV}:null);
      for(const f of out){f.ao=false;f.shade=false}
      return out;
    }
    if (name==='chest'||name.endsWith('_chest')) return chest(name,props);
    if (name.endsWith('shulker_box')) return shulker(name,props);
    if (name.endsWith('_bed')) return model?.length ? model : bed(name,props);
    if (name.endsWith('_banner')) return banner(name,props);
    if (name==='water' || name==='lava' || name==='bubble_column') return fluid(name,props);
    return null;
  }

  // Two block states share geometry when they refer to the same palette entry.
  // Text is stored on the block entity, so sign caches are per block instead.
  const meshes=new WeakMap();
  function block(b,model) {
    const key=b.name.endsWith('_sign') || !b.props || typeof b.props!=='object' ? b : b.props;
    const item=meshes.get(key);
    if (item?.name===b.name) return item.faces;
    const faces=resolveBlock(b,model);
    meshes.set(key,{name:b.name,faces});
    return faces;
  }

  function extra(b) {
    const out=[];
    if (b.name==='minecraft:bell') {
      const tex='entity/bell/bell_body';
      box(out,tex,[5,6,5,11,13,11],{all:[0,6,6,13],up:[6,0,12,6],down:[12,0,18,6]},32);
      box(out,tex,[4,4,4,12,6,12],{all:[0,21,8,23],up:[8,13,16,21],down:[16,13,24,21]},32);
    }
    return out;
  }

  const frameNames=['down','up','north','south','west','east'];
  function frameState(n){
    const face=n.Facing??n.facing,item=n.Item??n.item;
    const dir=frameNames.includes(face)?face:(Number.isInteger(face)&&frameNames[face]||'north');
    const held=typeof item?.id==='string'&&(item.count??item.Count??1)>0?item.id:'';
    return [dir,held,finite(n.ItemRotation??n.item_rotation)&7,!!(n.Invisible??n.invisible)];
  }
  function entityKey(e,rail){
    const n=e.nbt||{};
    if(e.name==='minecraft:armor_stand')return JSON.stringify([e.name,n.Rotation?.[0],n.ShowArms??n.show_arms,
      n.Small??n.small,n.NoBasePlate??n.no_base_plate,n.Invisible??n.invisible,n.Pose??n.pose]);
    if(e.name==='minecraft:item_frame'||e.name==='minecraft:glow_item_frame'){
      const [dir,item,turn,hidden]=frameState(n),icon=frameIcon(item);
      if(item&&!icon)simplified?.add('部分展示框内物品无可用图标');
      return JSON.stringify([e.name,dir,icon,icon?turn:0,hidden,item==='minecraft:filled_map']);
    }
    return JSON.stringify([e.name,n.Rotation,rail?.props?.shape]);
  }
  function armorStand(n){
    if(n.Invisible??n.invisible)return [];
    simplified?.add('盔甲架使用静态模型，未含穿戴装备');
    const out=[],wood='block/stripped_oak_log',pose=n.Pose||n.pose||{};
    function part(name,alias,pivot,boxes){
      const start=out.length;
      for(const b of boxes)box(out,wood,b);
      const p=pose[name]||pose[alias];
      if(!Array.isArray(p))return;
      const [a,b,c]=[0,1,2].map(i=>finite(p[i])*tau/360);
      const ca=Math.cos(a),sa=Math.sin(a),cb=Math.cos(b),sb=Math.sin(b),cc=Math.cos(c),sc=Math.sin(c);
      const [X,Y,Z]=pivot.map(v=>v/16);
      for(let i=start;i<out.length;i++)for(const v of out[i].p){
        const x=v[0]-X,y=v[1]-Y,z=v[2]-Z;
        const h=y*ca+z*sa,t=z*ca-y*sa,u=x*cb-t*sb;
        v[0]=X+u*cc-h*sc;v[1]=Y+h*cc+u*sc;v[2]=Z+x*sb+t*cb;
      }
    }
    if(!(n.NoBasePlate??n.no_base_plate))box(out,'block/smooth_stone',[-6,0,-6,6,1,6]);
    part('LeftLeg','left_leg',[2,12,0],[[1,1,-1,3,12,1]]);
    part('RightLeg','right_leg',[-2,12,0],[[-3,1,-1,-1,12,1]]);
    part('Body','body',[0,23,0],[[-4,11,-1,4,13,1],[-3,13,-1,-1,22,1],[1,13,-1,3,22,1],[-6,22,-1.5,6,25,1.5]]);
    if(n.ShowArms??n.show_arms){
      part('LeftArm','left_arm',[5,23,0],[[4,11,-1,6,22,1]]);
      part('RightArm','right_arm',[-5,23,0],[[-6,11,-1,-4,22,1]]);
    }
    part('Head','head',[0,25,0],[[-1,25,-1,1,31,1]]);
    if(n.Small??n.small)for(const f of out)for(const v of f.p)for(let k=0;k<3;k++)v[k]*=.5;
    return rotate(out,finite(n.Rotation?.[0])*tau/360,0);
  }
  // The local block atlas has frame models but no item sprites. Use an
  // original faceted gem for diamonds and flat atlas icons for block items.
  let gem;
  function frameIcon(id){
    if(!id||id.includes(':')&&!id.startsWith('minecraft:'))return;
    const name=id.replace(/^minecraft:/,'');
    for(const k of ['item/'+name,'block/'+name,'block/'+name+'_side'])if(lib?.atlas.has(k))return k;
    if(name!=='diamond'||!registerTexture)return;
    if(gem)return gem;
    const rgba=new Uint8ClampedArray(16*16*4);
    for(let y=1;y<15;y++)for(let x=1;x<15;x++){
      const d=Math.abs(x-7.5),half=y<6?2+y:7-(y-6)*.79;
      if(d>half)continue;
      const color=d>half-1||y===1?0x124c61:y<6?(x<7?0xdaffff:0x75ede4):
        y===6?0x91fff4:d<half*.46?0x41d9d4:x<8?0x21adbb:0x137f9d;
      rgba.set([...components(color),255],(y*16+x)*4);
    }
    gem='custom/frame_gem';registerTexture(gem,{w:16,h:16,blend:false,rgba});return gem;
  }
  function itemFrame(e){
    const [dir,item,turn,hidden]=frameState(e.nbt||{}),out=[];
    if(!hidden){
      // The cached block model is north-facing and centred at z=15.5/16.
      // Clone vertices before applying entity transforms.
      for(const f of lib.model(e.name,{map:String(item==='minecraft:filled_map')})){
        out.push({...f,p:f.p.map(([x,y,z])=>[x-.5,y-.5,z-15.5/16])});
      }
    }
    const icon=frameIcon(item);
    if(icon){
      const fs=[];
      box(fs,icon,[-4,-4,-.6,4,4,-.6],{north:fullUV});
      out.push(...rotate(fs,0,0,turn*tau/8,0));
      simplified?.add('展示框内物品使用简化图标');
    }else if(item)simplified?.add('部分展示框内物品无可用图标');
    if(e.name==='minecraft:glow_item_frame')for(const f of out)f.shade=false;
    if(dir==='up'||dir==='down'){
      const s=dir==='up'?1:-1;
      for(const f of out)for(const v of f.p)[v[1],v[2]]=[-s*v[2],s*v[1]];
      return out;
    }
    return rotate(out,angle(dir)-Math.PI,0);
  }
  function entity(e,rail) {
    if(e.name==='minecraft:armor_stand')return armorStand(e.nbt||{});
    if(e.name==='minecraft:item_frame'||e.name==='minecraft:glow_item_frame')return itemFrame(e);
    const name=ns(e);
    if (!e.name.startsWith('minecraft:') || !/(?:^|_)minecart$/.test(name)) return null;
    const out=[],tex='entity/minecart/minecart';
    const rim=[2,0,18,2],inner=[2,2,18,10],outer=[20,2,36,10],edge=[0,2,2,10];
    // The body is open and has a separate recessed interior.
    box(out,tex,[-10,0,-8,10,2,8],{up:[24,12,44,28],down:[2,12,22,28],all:[2,10,22,12]},64,32);
    box(out,tex,[-8,2,-8,8,10,-6],{up:rim,north:outer,south:inner,all:edge},64,32);
    box(out,tex,[-8,2,6,8,10,8],{up:rim,north:inner,south:outer,all:edge},64,32);
    box(out,tex,[-10,2,-8,-8,10,8],{up:[2,0,18,2,1],east:inner,west:outer,all:edge},64,32);
    box(out,tex,[8,2,-8,10,10,8],{up:[2,0,18,2,1],east:outer,west:inner,all:edge},64,32);
    if (name==='chest_minecart') {
      const payload=chest('chest',{facing:'east'});
      for (const f of payload) for (const v of f.p) {
        v[0]=(v[0]-.5)*.75; v[1]=v[1]*.75+.25; v[2]=(v[2]-.5)*.75;
      }
      out.push(...payload);
    } else if (name==='tnt_minecart') {
      box(out,'block/tnt_side',[-6,4,-6,6,16,6]);
      out[out.length-2].tex='block/tnt_top';
      out[out.length-1].tex='block/tnt_bottom';
    } else if (name==='hopper_minecart') {
      box(out,'block/hopper_outside',[-6,6,-6,6,13,6]);
      out[out.length-2].tex='block/hopper_top';
    } else if (name==='furnace_minecart') {
      box(out,'block/furnace_side',[-6,4,-6,6,16,6]);
      out[out.length-2].tex='block/furnace_top';
      out[out.length-4].tex='block/furnace_front';
    }
    const rot=e.nbt?.Rotation || [0,0];
    let yaw=finite(rot[0])*tau/360, tilt=finite(rot[1])*tau/360;
    const shape=rail?.props?.shape || '';
    if (shape==='east_west') yaw=0;
    else if (shape==='north_south') yaw=tau/4;
    else if (shape.startsWith('ascending_')) {
      yaw=angle(shape.slice(10))-angle('east');
      tilt=Math.atan(.5);
    }
    return rotate(out,yaw,0,tilt,.31);
  }
  return {block,entity,entityKey,extra};
};
