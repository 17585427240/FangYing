// Turn the local client's blockstate and model definitions into reusable unit-space quads.
(() => {
  'use strict';
  const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
  const strip = s => String(s || '').replace(/^minecraft:/, '');
  const WHITE = [1, 1, 1];
  const normal = {
    west: [-1,0,0], east: [1,0,0], down: [0,-1,0], up: [0,1,0], north: [0,0,-1], south: [0,0,1]
  };
  // A face is wound TL, BL, BR, TR as seen from outside. The corner indices use
  // X=1, Y=2, Z=4 to select the 'to' coordinate instead of 'from'.
  const corners = {
    west: [2,0,4,6], east: [7,5,1,3], down: [4,0,1,5],
    up: [2,6,7,3], north: [3,1,0,2], south: [6,4,5,7]
  };
  function uvAt(dir, [x,y,z]) {
    switch(dir) {
      case 'up': return [x,z];
      case 'down': return [x,1-z];
      case 'west': return [z,1-y];
      case 'east': return [1-z,1-y];
      case 'north': return [1-x,1-y];
      case 'south': return [x,1-y];
    }
  }
  function facePoint(dir, [u,v]) {
    switch(dir) {
      case 'up': return [u,1,v];
      case 'down': return [u,0,1-v];
      case 'west': return [0,1-v,u];
      case 'east': return [1,1-v,1-u];
      case 'north': return [1-u,1-v,0];
      case 'south': return [u,1-v,1];
    }
  }
  // The blockstate rotations are clockwise quarter turns. Model elements
  // instead use signed, right-handed rotations around their own pivots.
  function stateTransform(variant) {
    const rx = (variant.x || 0)/90 & 3;
    const ry = (variant.y || 0)/90 & 3;
    const rz = (variant.z || 0)/90 & 3;
    const point = ([x,y,z], span = 1) => {
      for (let i=0; i<rx; i++) [y,z] = [z,span-y];
      for (let i=0; i<ry; i++) [x,z] = [span-z,x];
      for (let i=0; i<rz; i++) [x,y] = [y,span-x];
      return [x,y,z];
    };
    const dir = d => {
      if (!own(normal,d)) return '';
      const [x,y,z] = point(normal[d], 0);
      return x ? x>0 ? 'east':'west' : y ? y>0 ? 'up':'down' : z>0 ? 'south':'north';
    };
    return {point, dir};
  }
  function spinElement(rot) {
    if (!rot) return p => p;
    // Newer hanging signs can specify a compound rotation about one origin.
    if (!rot.axis && (rot.x || rot.y || rot.z)) {
      const turns = ['x','y','z'].filter(axis=>rot[axis]).map(axis=>
        spinElement({axis,angle:rot[axis],origin:rot.origin}));
      return p => turns.reduce((point,turn)=>turn(point),p);
    }
    if (!rot.angle) return p => p;
    const pivot = (rot.origin || [8,8,8]).map(n => n/16);
    const axis = 'xyz'.indexOf(rot.axis), a=(axis+1)%3, b=(axis+2)%3;
    const rad = rot.angle * Math.PI/180, c=Math.cos(rad), s=Math.sin(rad);
    const k = rot.rescale && Math.abs(c)>1e-6 ? 1/Math.abs(c) : 1;
    return p => {
      const u=p[a]-pivot[a], v=p[b]-pivot[b];
      p[a] = pivot[a] + (u*c-v*s)*k;
      p[b] = pivot[b] + (u*s+v*c)*k;
      return p;
    };
  }
  function matchesValue(current, expr) {
    expr = String(expr);
    if (expr[0] === '!') return !matchesValue(current, expr.slice(1));
    if(!expr.includes('|'))return expr===String(current);
    return expr.split('|').includes(String(current));
  }
  function matches(when, props) {
    return !when || Object.keys(when).every(k => {
      if (k==='OR') return when[k].some(item => matches(item,props));
      if (k==='AND') return when[k].every(item => matches(item,props));
      return matchesValue(props[k], when[k]);
    });
  }
  // One blockstate table is selected for thousands of palette entries.
  // Decode its property strings once, preserving the original fallback and
  // strict first-match order (including missing properties and wildcards).
  const variantTerms=new WeakMap();
  function selectVariant(variants, props) {
    // If a newer game added a property, prefer a compatible variant that
    // still preserves all supplied facing, power and mode properties.
    let best = -Infinity, choice;
    let terms=variantTerms.get(variants);
    if(!terms){
      terms=Object.entries(variants).map(([key,value])=>({
        value,pairs:key?key.split(',').map(pair=>pair.split('=')):[]
      }));
      variantTerms.set(variants,terms);
    }
    for(let i=0;i<terms.length;i++){
      const {value,pairs}=terms[i];
      let score = 0, exact = true;
      for(let j=0;j<pairs.length;j++){
        const k=pairs[j][0],v=pairs[j][1];
        if (!own(props,k)) {
          exact = false;
          if (v==='false'||v==='north'||v==='none'||v==='0'||v==='bottom') score += 0.01;
        } else if (matchesValue(props[k],v)) score++;
        else { score -= 2; exact = false; }
      }
      if (exact) return value;
      if (score>best) { best=score; choice=value; }
    }
    return choice;
  }
  const rgb = hex => [(hex>>16)/255, (hex>>8 & 255)/255, (hex & 255)/255];
  // Schematics contain no biome colours. Use a consistent temperate palette.
  function blockTint(name, props) {
    if (name==='redstone_wire') {
      const p = Math.min(15,Math.max(0,Number(props.power)||0)) / 15;
      return [p ? p*0.6+0.4 : 0.3, Math.max(0,p*p*0.7-0.5), Math.max(0,p*p*0.6-0.7)];
    }
    if (name==='water_cauldron') return rgb(0x3f76e4);
    if (name==='spruce_leaves') return rgb(0x619961);
    if (name==='birch_leaves') return rgb(0x80a755);
    if (name==='mangrove_leaves') return rgb(0x92c648);
    if (name==='lily_pad') return rgb(0x208030);
    if (name==='leaf_litter') return rgb(0xb1743b);
    if (name==='cherry_leaves'||name==='pale_oak_leaves') return WHITE;
    if (name.endsWith('_leaves') || name==='vine') return rgb(0x77ab2f);
    if (/^(attached_)?(melon|pumpkin)_stem$/.test(name)) {
      const a = Math.max(0, Math.min(7, Number(props.age ?? 7)||0));
      return [32*a/255, (255-8*a)/255, (4*a)/255];
    }
    if (/grass|fern|bush|sugar_cane|pink_petals|wildflowers/.test(name)) return rgb(0x91bd59);
    return WHITE;
  }
  globalThis.makeModelResolver = function(states, models) {
    const parents = new Map(), shapes = new Map(), parts = new Map();
    function inherit(key, depth=0) {
      key = strip(key);
      if (parents.has(key)) return parents.get(key);
      if (depth>32 || !own(models,key)) return {};
      const src = models[key];
      const base = src.parent ? inherit(src.parent,depth+1) : {};
      const result = {
        elements: src.elements || base.elements,
        textures: {...base.textures, ...src.textures},
        ao: src.ambientocclusion ?? base.ao ?? true
      };
      parents.set(key,result);
      return result;
    }
    function resolveTexture(textures, tex) {
      if (typeof tex==='string' && own(textures,tex)) tex=textures[tex];
      for (let n=0; n<32 && tex; n++) {
        if (typeof tex==='object') tex = tex.sprite;
        if (typeof tex!=='string') break;
        if (tex[0]!=='#') return strip(tex);
        tex = textures[tex.slice(1)];
      }
      return '';
    }
    // Different block states often select the very same rotated model. In
    // particular a wall is a combination of only a few reusable arms. Keep
    // those immutable faces shared all the way through baking and projection.
    function bake(out, variant, tint) {
      if (Array.isArray(variant)) variant=variant[0];
      if (!variant) return;
      const key=[variant.model,variant.x||0,variant.y||0,variant.z||0,+!!variant.uvlock,...tint].join('|');
      let faces=parts.get(key);
      if(!faces){
        const model=inherit(variant.model);
        if(!model.elements)return;
        faces=[];
        buildPart(faces,variant,tint,model);
        if(parts.size<16384)parts.set(key,faces);
      }
      for(const f of faces)out.push(f);
    }
    function buildPart(out,variant,tint,model){
      const tr = stateTransform(variant);
      for (const element of model.elements) {
        const spin = spinElement(element.rotation);
        const from = element.from.map(n=>n/16), to = element.to.map(n=>n/16);
        const vertices = Array.from({length:8}, (_,i)=>[
          i&1 ? to[0] : from[0], i&2 ? to[1] : from[1], i&4 ? to[2] : from[2]
        ]);
        const world = vertices.map(v=>tr.point(spin(v.slice())));
        for (const [dir,face] of Object.entries(element.faces || {})) {
          const tex = resolveTexture(model.textures,face.texture);
          if (!tex || !own(corners,dir)) continue;
          const ids = corners[dir];
          const p = ids.map(i=>world[i]);
          let uv;
          if (face.uv) {
            const [u,v,U,V]=face.uv.map(n=>n/16);
            uv=[[u,v],[u,V],[U,V],[U,v]];
          } else uv=ids.map(i=>uvAt(dir,vertices[i]));
          if (face.rotation) {
            const turns = (face.rotation/90)&3;
            uv=uv.map((_,i)=>uv[(i+turns)&3]);
          }
          if (variant.uvlock) {
            const d=tr.dir(dir);
            uv=uv.map(pair=>uvAt(d,tr.point(facePoint(dir,pair))));
          }
          out.push({p,uv,tex,tint:face.tintindex>=0 ? tint : WHITE,
                    cull:tr.dir(face.cullface), shade:element.shade!==false, ao:model.ao});
        }
      }
    }
    return function resolve(name,props) {
      name=strip(name);
      if (name==='grass' && !own(states,name)) name='short_grass';
      if (name==='grass_path' && !own(states,name)) name='dirt_path';
      if (name==='chain' && !own(states,name)) name='iron_chain';
      if (!own(states,name)) return [];
      props=props || {};
      const key=name+'\0'+JSON.stringify(props);
      if (shapes.has(key)) return shapes.get(key);
      const state=states[name], out=[], tint=blockTint(name,props);
      // Older wall states stored booleans for their arms.
      if(name.endsWith('_wall')&&state.multipart){
        props={...props};
        for(const dir of ['north','east','south','west']){
          if(props[dir]==='true')props[dir]='low';
          else if(props[dir]==='false')props[dir]='none';
        }
        if(props.up==null)props.up='true';
      }
      if (state.variants) bake(out,selectVariant(state.variants,props),tint);
      for (const part of state.multipart || []) {
        if (matches(part.when,props)) bake(out,part.apply,tint);
      }
      if (shapes.size>=4096) shapes.clear();
      shapes.set(key,out);
      return out;
    };
  };

  // Optional engineering view: replace the dust sprite with level-labelled
  // traces. Ink samples the white pixel at (1, 0) of the packed snow texture.
  globalThis.makeWireResolver = function() {
    const digits = [
      [7,5,5,5,7], [2,6,2,2,7], [7,1,7,4,7], [7,1,7,1,7], [5,5,7,1,1],
      [7,4,7,1,7], [7,4,7,5,7], [7,1,2,2,2], [7,5,7,5,7], [7,5,7,1,7]
    ];
    const inkUV = [[1.2,0.2],[1.2,0.8],[1.8,0.8],[1.8,0.2]].map(p=>p.map(n=>n/16));
    const cache = new Map(), pieces = new Map(), dirs = ['north','east','south','west'];
    return function wire(props={}) {
      const level = Math.max(0,Math.min(15,Number(props.power)|0));
      const edges = dirs.map(k=>props[k]==='up' ? 2 : (props[k]==='side'||props[k]==='true') ? 1 : 0);
      const key = edges.reduce((n,v)=>3*n+v,level);
      if (cache.has(key)) return cache.get(key);
      const [n,e,s,w]=edges, t=level/15;
      const trace = [level ? 0.36+0.64*t : 0.26, Math.max(0,0.65*t*t-0.49), 0];
      const faces = [];
      function add(p,tint=trace) {
        const key=(tint===WHITE?'digit':level)+'|'+p.join('|');
        let part=pieces.get(key);
        if(!part){
          part={p,uv:inkUV,tex:'block/snow',tint,cull:'',shade:false,ao:false};
          pieces.set(key,part);
        }
        faces.push(part);
      }
      // Keep labels along straight segments. At corners a slightly longer
      // centre pad leaves a red border around both digits.
      const alongZ = Boolean((n&&s&&!(e&&w))||(!(e||w)&&(n||s)));
      const half=2.5, long=level>=10 ? 3.1 : half;
      const a=8-half,b=8+half,h=0.25;
      function flat(x0,z0,x1,z1,height=h,tint=trace,turn=false) {
        const p=[[x0,z0],[x0,z1],[x1,z1],[x1,z0]].map(([x,z])=>
          turn ? [1-z/16,height/16,x/16] : [x/16,height/16,z/16]
        );
        add(p,tint);
      }
      if (alongZ) flat(a, n?0:8-long, b, s?16:8+long);
      else flat(w?0:8-long, a, e?16:8+long, b);
      if (alongZ) {
        if (w) flat(0,a,a,b);
        if (e) flat(b,a,16,b);
      } else {
        if (n) flat(a,0,b,a);
        if (s) flat(a,b,b,16);
      }
      for (let d=0;d<4;d++) if (edges[d]===2) {
        const plane=[[a,16+h],[a,h],[b,h],[b,16+h]].map(([u,y])=>{
          let x=u,z=0.1;
          for (let k=0;k<d;k++) [x,z]=[16-z,x];
          return [x/16,y/16,z/16];
        });
        add(plane);
        add(plane.slice().reverse());
      }
      const label=String(level), unit=0.77, origin=8-(label.length*4-1)*unit/2;
      for (let i=0;i<label.length;i++) {
        const glyph=digits[Number(label[i])];
        for (let row=0;row<5;row++) {
          // Merge adjacent pixels into a single horizontal run.
          let start=-1;
          for (let col=0;col<=3;col++) {
            if (col<3 && (glyph[row] & (4>>col))) {
              if (start<0) start=col;
            } else if (start>=0) {
              flat(origin+(4*i+start)*unit,8+(row-2.5)*unit,
                   origin+(4*i+col)*unit,8+(row-1.5)*unit,h+0.025,WHITE,alongZ);
              start=-1;
            }
          }
        }
      }
      cache.set(key,faces);
      return faces;
    };
  };
})();
