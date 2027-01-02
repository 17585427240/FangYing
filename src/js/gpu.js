// Interactive WebGL2 preview. Full stills and exports are handled by the detail worker.
globalThis.makeGpuPreview=function(){
  'use strict';
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1;
  let gl,program,live=null,dead=false,atlas,geometry,buffer,vao;
  let timer=null,poll=0;
  const measuring=[];
  const stages=[],rowSize=1024;
  let U;
  function dispose(){
    if(dead)return;
    dead=true;live=null;
    clearTimeout(poll);
    for(const entry of measuring)gl.deleteQuery(entry.query);
    measuring.length=0;
    if(!gl)return;
    if(buffer)gl.deleteBuffer(buffer);
    if(geometry)gl.deleteTexture(geometry);
    if(atlas)gl.deleteTexture(atlas);
    if(vao)gl.deleteVertexArray(vao);
    for(const stage of stages)if(stage&&stage.program!==program)gl.deleteProgram(stage.program);
    if(program)gl.deleteProgram(program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  function shader(type,lines){
    const s=gl.createShader(type);
    gl.shaderSource(s,lines.join('\n'));
    gl.compileShader(s);gl.attachShader(program,s);gl.deleteShader(s);
  }
  // Shell faces need one packed coordinate, one colour and depth testing.
  // A separate program avoids UV/AO loads and texture discard, allowing
  // early depth rejection. Compile only the path actually being prepared.
  function bindProgram(shell){
    const key=+shell;
    if(stages[key]){
      ({program,U}=stages[key]);gl.useProgram(program);return;
    }
    program=gl.createProgram();
    if(shell){
      shader(gl.VERTEX_SHADER,[
        '#version 300 es',
        'precision highp float;',
        'precision highp int;',
        shell===2?'layout(location=0) in vec4 bounds;':'layout(location=0) in uint code;',
        shell===2?'uniform vec4 tint; uniform float columnHeight;':'layout(location=1) in vec4 tint;',
        'uniform int voxelSide;',
        shell===2?'':'uniform int fineGrid;',
        'uniform vec4 hor,ver;',
        'uniform vec3 nearAxis;',
        'uniform float exposure;',
        'flat out vec3 color;',
        shell===2?'out vec3 entry;':'',
        'void main(){',
        shell===2?'  vec3 low=vec3(bounds.x,0.,bounds.y),high=vec3(bounds.z,columnHeight,bounds.w);vec3 p=vec3(0.);':'  vec3 p=fineGrid==1?vec3(float(code&2047u),float(code>>22u),float((code>>11u)&2047u)):vec3(float(code&1023u),float(code>>20u),float((code>>10u)&1023u));',
        '  vec2 a=vec2(gl_VertexID&1,gl_VertexID>>1)-.5;',
        '  float v=voxelSide>0?.5:-.5;',
        '  int side=abs(voxelSide);',
        '  p+=side==1?vec3(v,a.x,a.y):side==2?vec3(a.x,v,a.y):vec3(a,v);',
        shell===2?'  p=mix(low,high,p+vec3(.5));entry=p;':'  if(fineGrid==1)p=p*.5-.25;',
        '  gl_Position=vec4(dot(hor.xyz,p)+hor.w,dot(ver.xyz,p)+ver.w,dot(nearAxis,p),1.);',
        '  float light=side==1?.77:side==2?(v>0.?1.02:.54):.875;',
        '  color=min(vec3(1.),tint.rgb*light*exposure);',
        '}'
      ]);
      shader(gl.FRAGMENT_SHADER,shell===2?columnFragment():[
        '#version 300 es',
        'precision highp float;',
        'flat in vec3 color;',
        'out vec4 outColor;',
        'void main(){outColor=vec4(color,1.);}'
      ]);
    }else texturedShader();
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error('WebGL shader');
    gl.useProgram(program);
    U={};
    for(const name of ['hor','ver','nearAxis','exposure',...(shell===2?['voxelSide','tint','columnHeight','planeCount','toward','colors','shapes']:shell?['voxelSide','fineGrid']:['shapes','colors'])])U[name]=gl.getUniformLocation(program,name);
    if(!shell||shell===2){gl.uniform1i(U.colors,0);gl.uniform1i(U.shapes,1)}
    stages[key]={program,U};
  }
  function texturedShader(){
    shader(gl.VERTEX_SHADER,[
      '#version 300 es',
      'precision highp float;',
      'precision highp int;',
      'layout(location=0) in vec4 placement;',
      'layout(location=1) in vec4 corners;',
      'uniform highp sampler2D shapes;',
      'uniform vec4 hor,ver;',
      'uniform vec3 nearAxis;',
      'out vec2 uv,relative;',
      'flat out vec4 color,box,shadow;',
      'vec4 recordAt(int i){return texelFetch(shapes,ivec2(i&1023,i>>10),0);}',
      'void main(){',
      '  int f=6*int(placement.w);',
      '  vec4 o=recordAt(f),a=recordAt(f+1),b=recordAt(f+2),uvAxis=recordAt(f+3);',
      '  vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1);',
      '  vec3 p=placement.xyz+o.xyz+a.xyz*k.x+b.xyz*k.y;',
      '  gl_Position=vec4(dot(hor.xyz,p)+hor.w,dot(ver.xyz,p)+ver.w,dot(nearAxis,p),1.);',
      '  if(uvAxis.w>.5)gl_Position.z=-.999999;',
      '  uv=vec2(o.w,a.w)+vec2(b.w,uvAxis.x)*k.x+uvAxis.yz*k.y;',
      '  box=recordAt(f+4);color=recordAt(f+5);relative=k;shadow=corners;',
      '}'
    ]);
    shader(gl.FRAGMENT_SHADER,[
      '#version 300 es',
      'precision highp float;',
      'precision highp int;',
      'uniform highp sampler2D colors;',
      'uniform float exposure;',
      'in vec2 uv,relative;',
      'flat in vec4 color,box,shadow;',
      'out vec4 outColor;',
      'void main(){',
      '  vec2 v=mix(uv,fract(uv),greaterThan(abs(uv-.5),vec2(.500001)));',
      '  ivec2 p=ivec2(box.xy+clamp(floor(v*box.zw),vec2(0.),box.zw-1.));',
      '  vec4 t=texelFetch(colors,p,0);',
      '  if(t.a<.001||(color.a<.5&&t.a<.313))discard;',
      '  float a=color.a>.5?t.a:1.;',
      '  float ao=mix(mix(shadow.x,shadow.y,relative.x),mix(shadow.w,shadow.z,relative.x),relative.y);',
      '  outColor=vec4(min(vec3(1.),t.rgb*color.rgb*ao*exposure)*a,a);',
      '}'
    ]);
  }
  try{
    gl=canvas.getContext('webgl2',{alpha:true,depth:true,stencil:false,antialias:false,premultipliedAlpha:true,
      failIfMajorPerformanceCaveat:true,preserveDrawingBuffer:false});
    if(!gl)return null;
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    const driver=info&&gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
    if(!driver||/swiftshader|llvmpipe|softpipe|warp|basic render|software|virtualbox|lavapipe/i.test(driver)){
      dispose();return null;
    }
    canvas.addEventListener('webglcontextlost',()=>{dead=true;live=null});
    timer=gl.getExtension('EXT_disjoint_timer_query_webgl2');

    vao=gl.createVertexArray();gl.bindVertexArray(vao);
    buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    for(let i=0;i<2;i++){gl.enableVertexAttribArray(i);gl.vertexAttribDivisor(i,1)}
    atlas=gl.createTexture();geometry=gl.createTexture();
    gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);gl.cullFace(gl.BACK);
    gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0,0,0,0);
    gl.disable(gl.DITHER);
  }catch(e){dispose();return null}
  function upload(unit,obj,w,h,data){
    gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_2D,obj);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,unit?gl.RGBA32F:gl.RGBA8,w,h,0,gl.RGBA,unit?gl.FLOAT:gl.UNSIGNED_BYTE,data);
  }
  // Place axis-aligned surfaces in separate instance ranges. Each view needs
  // at most three of the six axial ranges, plus arbitrarily tilted geometry.
  function group(f){
    if(f.textDisplay||f.billboard)return f.t.blend?13:6;
    const n=f.n;
    let k=6;
    for(let i=0;i<3;i++)if(Math.abs(n[i])>.99999999){k=i*2+(n[i]>0?1:0);break}
    return k+(f.t.blend?7:0);
  }
  // Keep the compiled program for subsequent files, but release allocations
  // from the last scene even if the new scene has to use the software path.
  function releaseSurface(){
    if(!dead&&canvas.width*canvas.height>1)canvas.width=canvas.height=1;
  }
  function clear(){
    live=null;
    if(!dead&&!gl.isContextLost()){
      gl.bufferData(gl.ARRAY_BUFFER,20,gl.STATIC_DRAW);
      upload(0,atlas,1,1,null);upload(1,geometry,1,1,null);
      canvas.width=canvas.height=1;
    }
    return false;
  }
  function prepare(scene){
    if(dead||gl.isContextLost())return false;
    if(live?.scene===scene){
      if(live.level)live.near=scene.overview.near;
      return true;
    }
    live=null;
    if(scene?.column){
      bindProgram(2);clear();
      const {width,height,depth,boxes,walls}=scene.column;
      const vertexCount=boxes.byteLength+walls[0].byteLength+walls[1].byteLength;
      gl.disableVertexAttribArray(1);
      gl.bufferData(gl.ARRAY_BUFFER,vertexCount,gl.STATIC_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER,0,boxes);
      gl.bufferSubData(gl.ARRAY_BUFFER,boxes.byteLength,walls[0]);
      gl.bufferSubData(gl.ARRAY_BUFFER,boxes.byteLength+walls[0].byteLength,walls[1]);
      gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,0);
      if(gl.getError()!==gl.NO_ERROR)return clear();
      live={scene,column:scene.column,span:width+height+depth+3};
      return true;
    }
    gl.enableVertexAttribArray(1);
    if(scene?.overview){
      bindProgram(true);
      const {high:level,near}=scene.overview;
      clear();
      const base=level.shell?.faces||level.points;
      // The two levels never contribute to the same frame. Keep a single
      // vertex stream on the device, switching only at the zoom threshold.
      gl.bufferData(gl.ARRAY_BUFFER,base,gl.STATIC_DRAW);
      if(gl.getError()!==gl.NO_ERROR)return clear();
      live={scene,level,near,base,uploaded:base,span:level.w+level.d+level.h+3};
      return true;
    }
    if(!scene?.faceCount||scene.faceCount>3000000||scene.kinds.length>90000)return clear();
    try{
      bindProgram(false);
      const ids=new Map(),tiles=new Map(),counts=new Uint32Array(14);
      const uses=new Uint32Array(scene.kinds.length);
      for(const b of scene.batches)for(let i=0;i<b.used;i++)uses[b.ids[i]]++;
      const lists=scene.kinds.map((kind,i)=>kind.faces.map(f=>{
        let e=ids.get(f);
        if(!e){
          e={id:ids.size,bin:group(f),f};ids.set(f,e);
          if(!tiles.has(f.t))tiles.set(f.t,null);
        }
        counts[e.bin]+=uses[i];
        return e;
      }));
      const shapeHeight=Math.ceil(ids.size*6/rowSize);
      if(shapeHeight>2048)return clear();
      const side=tiles.size>512?2048:1024;
      let left=0,top=0,tall=0;
      for(const t of [...tiles.keys()].sort((a,b)=>b.h-a.h)){
        if(t.w>side)return clear();
        if(left+t.w>side){top+=tall;left=tall=0}
        tiles.set(t,[left,top,t.w,t.h]);
        left+=t.w;tall=Math.max(tall,t.h);
      }
      const height=top+tall;
      if(height>4096||height*side*4+scene.faceCount*20+shapeHeight*rowSize*16>88*1024*1024)return clear();
      const tex=new Uint8Array(side*height*4),shapes=new Float32Array(rowSize*shapeHeight*4);
      for(const [t,[x,y]] of tiles)for(let i=0;i<t.h;i++){
        tex.set(t.rgba.subarray(i*t.w*4,(i+1)*t.w*4),((y+i)*side+x)*4);
      }
      const labels=[];
      for(const [f,d] of ids){
        const i=d.id*24;
        shapes.set(f.o,i);shapes[i+3]=f.u;
        shapes.set(f.a,i+4);shapes[i+7]=f.v;
        shapes.set(f.b,i+8);shapes[i+11]=f.du;
        shapes[i+12]=f.dv;shapes[i+13]=f.eu;shapes[i+14]=f.ev;
        shapes.set(tiles.get(f.t),i+16);shapes[i+15]=f.seeThrough?1:0;
        if(f.textDisplay||f.billboard)labels.push({f,i,box:tiles.get(f.t)});
        for(let j=0;j<3;j++)shapes[i+20+j]=f.light*f.tint[j];
        shapes[i+23]=f.t.blend?1:0;
      }
      const starts=new Uint32Array(14);
      for(let i=1;i<14;i++)starts[i]=starts[i-1]+counts[i-1];
      const next=starts.slice(),positions=new Float32Array(scene.faceCount*5),bytes=new Uint8Array(positions.buffer);
      const [cx,cy,cz]=scene.mid;
      let span=Math.max(4,scene.displayRadius||0);
      for(const b of scene.batches)for(let i=0,j=0;i<b.used;i++,j+=3){
        const x=b.xyz[j]-cx,y=b.xyz[j+1]-cy,z=b.xyz[j+2]-cz;
        span=Math.max(span,Math.abs(x)+Math.abs(y)+Math.abs(z)+5);
        const list=lists[b.ids[i]],adj=b.bits[i];
        for(let k=0;k<list.length;k++){
          const e=list[k],m=next[e.bin]++*5;
          positions[m]=x;positions[m+1]=y;positions[m+2]=z;positions[m+3]=e.id;
          const ao=adj?faceShading(e.f,adj):null,idx=m*4+16;
          if(ao){
            bytes[idx]=Math.round(255*ao[0]);bytes[idx+1]=Math.round(255*ao[1]);
            bytes[idx+2]=Math.round(255*ao[2]);bytes[idx+3]=Math.round(255*ao[3]);
          }else bytes[idx]=bytes[idx+1]=bytes[idx+2]=bytes[idx+3]=255;
        }
      }
      span+=scene.textRadius||0;
      if(span>45000)return clear();
      gl.bufferData(gl.ARRAY_BUFFER,positions,gl.STATIC_DRAW);
      upload(0,atlas,side,height,tex);
      upload(1,geometry,rowSize,shapeHeight,shapes);
      if(gl.getError()!==gl.NO_ERROR){dispose();return false}
      // Retain only the rows containing labels. Six texels per face means
      // an individual record may straddle the end of a geometry row.
      const lines=[];
      for(const e of labels){
        const row=Math.floor(e.i/(4*rowSize)),end=Math.ceil((e.i+24)/(4*rowSize));
        let range=lines[lines.length-1];
        if(!range||row>range.end)lines.push(range={row,end});
        else range.end=Math.max(range.end,end);
        e.line=range;e.offset=e.i-range.row*4*rowSize;
      }
      for(const r of lines)r.buf=shapes.slice(r.row*4*rowSize,r.end*4*rowSize);
      live={scene,starts,counts,span,labels,lines,cameras:[],bounds:new Float64Array(scene.kinds.length*4),
        groups:boundsGroups(scene),activeKinds:uses};
      return true;
    }catch(e){dispose();return false}
  }
  function updateLabels(angle,pitch){
    if(!live.labels.length||live.yaw===angle&&live.pitch===pitch)return;
    for(const {f,line,offset:i,box} of live.labels){
      const q=orientTextFace(f,angle,pitch,true),s=line.buf;
      s.set(q.o,i);s.set(q.a,i+4);s.set(q.b,i+8);s[i+3]=q.u;s[i+11]=q.du;
      if(f.textRun){
        gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,atlas);
        gl.texSubImage2D(gl.TEXTURE_2D,0,box[0],box[1],box[2],box[3],gl.RGBA,gl.UNSIGNED_BYTE,
          new Uint8Array(q.t.rgba.buffer,q.t.rgba.byteOffset,q.t.rgba.byteLength));
      }
    }
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,geometry);
    for(const r of live.lines)gl.texSubImage2D(gl.TEXTURE_2D,0,0,r.row,rowSize,r.end-r.row,gl.RGBA,gl.FLOAT,r.buf);
    live.yaw=angle;live.pitch=pitch;
  }
  // NBT placements arrive in horizontal runs. Bound short consecutive
  // runs once so interior placements need no per-frame projection.
  function boundsGroups(scene){
    const groups=[],[cx,cy,cz]=scene.mid;
    for(const b of scene.batches){
      const a=b.xyz;
      for(let start=0;start<b.used;start+=48){
        const end=Math.min(b.used,start+48);
        let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
        for(let i=start*3;i<end*3;i+=3){
          x0=Math.min(x0,a[i]);x1=Math.max(x1,a[i]);
          y0=Math.min(y0,a[i+1]);y1=Math.max(y1,a[i+1]);
          z0=Math.min(z0,a[i+2]);z1=Math.max(z1,a[i+2]);
        }
        groups.push({b,start,end,x0:x0-cx,x1:x1-cx,y0:y0-cy,y1:y1-cy,z0:z0-cz,z1:z1-cz,l:0,r:0,t:0,d:0});
      }
    }
    return groups;
  }
  // Exact silhouette bounds, matching the still renderer without allocating any
  // per-face screen records or projecting interior pixels on the CPU.
  function camera(scene,id,angle,pitch){
    const last=live.cameras[id];
    if(last&&last.angle===angle&&last.pitch===pitch)return last;
    const a=angle*Math.PI/180,v=pitch*Math.PI/180;
    const s=Math.sin(a),c=Math.cos(a),h=Math.sin(v),k=Math.cos(v);
    const rx=-c,rz=s,dx=-s*h,dy=-k,dz=-c*h,nx=-s*k,ny=h,nz=-c*k;
    const ext=live.bounds;
    let el=Infinity,er=-Infinity,et=Infinity,eb=-Infinity;
    for(let i=0,j=0;i<scene.kinds.length;i++,j+=4){
      if(!live.activeKinds[i])continue;
      const faces=scene.kinds[i].faces;
      let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
      for(let z=0;z<faces.length;z++){
        const raw=faces[z],f=raw.textDisplay||raw.billboard?orientTextFace(raw,angle,pitch,true):raw,n=f.n;
        if(n[0]*nx+n[1]*ny+n[2]*nz<1e-8)continue;
        const o=f.o,A=f.a,B=f.b;
        const x=o[0]*rx+o[2]*rz,y=o[0]*dx+o[1]*dy+o[2]*dz;
        const ax=A[0]*rx+A[2]*rz,ay=A[0]*dx+A[1]*dy+A[2]*dz;
        const bx=B[0]*rx+B[2]*rz,by=B[0]*dx+B[1]*dy+B[2]*dz;
        if(Math.abs(ax*by-ay*bx)<1e-10)continue;
        l=Math.min(l,x+Math.min(0,ax)+Math.min(0,bx));
        r=Math.max(r,x+Math.max(0,ax)+Math.max(0,bx));
        t=Math.min(t,y+Math.min(0,ay)+Math.min(0,by));
        b=Math.max(b,y+Math.max(0,ay)+Math.max(0,by));
      }
      ext[j]=l;ext[j+1]=r;ext[j+2]=t;ext[j+3]=b;
      el=Math.min(el,l);er=Math.max(er,r);et=Math.min(et,t);eb=Math.max(eb,b);
    }
    let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
    const [cx,cy,cz]=scene.mid,groups=live.groups;
    // Establish a tight lower bound from four support groups first.
    let L=Infinity,R=-Infinity,T=Infinity,B=-Infinity;
    const seeds=[];
    for(let i=0;i<groups.length;i++){
      const v=groups[i];
      const a=v.x0*rx,b=v.x1*rx,c=v.z0*rz,d=v.z1*rz;
      const p=v.x0*dx,q=v.x1*dx,u=v.z0*dz,r=v.z1*dz;
      v.l=Math.min(a,b)+Math.min(c,d)+el;v.r=Math.max(a,b)+Math.max(c,d)+er;
      v.t=Math.min(p,q)+Math.min(u,r)+v.y1*dy+et;v.d=Math.max(p,q)+Math.max(u,r)+v.y0*dy+eb;
      if(v.l<L){L=v.l;seeds[0]=v}if(v.r>R){R=v.r;seeds[1]=v}
      if(v.t<T){T=v.t;seeds[2]=v}if(v.d>B){B=v.d;seeds[3]=v}
    }
    for(let k=-seeds.length;k<groups.length;k++){
      const v=k<0?seeds[k+seeds.length]:groups[k];
      if(!v||(v.l>=left&&v.r<=right&&v.t>=top&&v.d<=bottom))continue;
      const b=v.b;
      for(let i=v.start,j=3*i;i<v.end;i++,j+=3){
        const n=b.ids[i]*4,x=b.xyz[j]-cx,y=b.xyz[j+1]-cy,z=b.xyz[j+2]-cz;
        const X=x*rx+z*rz,Y=x*dx+y*dy+z*dz;
        left=Math.min(left,X+ext[n]);right=Math.max(right,X+ext[n+1]);
        top=Math.min(top,Y+ext[n+2]);bottom=Math.max(bottom,Y+ext[n+3]);
      }
    }
    return live.cameras[id]={angle,pitch,left,right,top,bottom,rx,rz,dx,dy,dz,n:[nx,ny,nz]};
  }
  // Read elapsed GPU time asynchronously. Never wait for the GPU on the
  // interaction path or display a disjoint/invalid measurement as zero.
  function collect(){
    poll=0;
    if(dead||!timer||gl.isContextLost()){measuring.length=0;return}
    try{
      const reset=gl.getParameter(timer.GPU_DISJOINT_EXT),now=performance.now();
      while(measuring.length){
        const {query,notify,start}=measuring[0];
        const available=!reset&&gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE);
        if(!reset&&!available&&now-start<1500)break;
        measuring.shift();
        const ns=available?gl.getQueryParameter(query,gl.QUERY_RESULT):0;
        gl.deleteQuery(query);
        if(Number.isFinite(ns)&&ns>0&&ns<=1.5e9)notify(ns/1e6);
      }
      if(measuring.length)poll=setTimeout(collect,16);
    }catch{timer=null;measuring.length=0}
  }
  function draw(ctx,scene,opts,width,top,notify){
    let query;
    if(timer&&notify&&!dead&&measuring.length<8)try{
      query=gl.createQuery();
      if(query)gl.beginQuery(timer.TIME_ELAPSED_EXT,query);
    }catch{timer=null;query=null}
    const ok=paint(scene,opts,width,top);
    // End the query before the 2D canvas imports the GL surface. Otherwise
    // flushing the surface can leave the query running until the next RAF.
    if(query&&!dead){
      try{
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        if(ok){
          measuring.push({query,notify,start:performance.now()});
          if(!poll)poll=setTimeout(collect,16);
        }else gl.deleteQuery(query);
      }catch{timer=null}
    }
    if(!ok)return false;
    try{
      if(opts.present)opts.present(ctx,canvas);else ctx.drawImage(canvas,0,0);
      return true;
    }catch(e){dispose();return false}
  }
  function paint(scene,opts,width,top){
    if(dead||!live||live.scene!==scene||gl.isContextLost()||width>(opts.boost?6144:4096)||top>(opts.boost?6144:4096)||!width||!top)return false;
    try{
      // Draw into the top-left rectangle of the existing surface. Small
      // changes of zoom and aspect must not reallocate the depth buffer.
      if(canvas.width<width||canvas.height<top||canvas.width*canvas.height>width*top*5){
        // Shrink a dimension first to avoid allocating the cross-product
        // of the old height and new width on a change of orientation.
        if(canvas.height>top)canvas.height=top;
        if(canvas.width!==width)canvas.width=width;
        if(canvas.height!==top)canvas.height=top;
      }
      if(gl.drawingBufferWidth!==canvas.width||gl.drawingBufferHeight!==canvas.height)return false;
      const originY=canvas.height-top;
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(U.exposure,opts.light);
      const total=opts.dual?2:1,w=width/total,{span,starts,counts}=live;
      if(live.column){
        const c=live.column;
        gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
        for(let v=0;v<total;v++){
          const m=columnCamera(c,opts,v,w,top);
          const sx=2*m.scale/w,sy=-2*m.scale/top;
          gl.viewport(w*v,originY,w,top);
          gl.uniform4f(U.hor,m.rx*sx,0,m.rz*sx,2*m.tx/w-1);
          gl.uniform4f(U.ver,m.dx*sy,m.dy*sy,m.dz*sy,1-2*m.ty/top);
          gl.uniform3f(U.nearAxis,-m.nx/span,-m.ny/span,-m.nz/span);
          gl.uniform1f(U.columnHeight,m.height);
          let detail=m.scale>=1.35&&m.faces.length>0&&m.faces.length<=64;
          if(detail){
            prepareColumnRays(m);
            const rows=Math.ceil(m.atlas.length/256);
            if(rows<=4096){
              const pixels=new Uint32Array(rows*256);pixels.set(m.atlas);
              upload(0,atlas,256,rows,new Uint8Array(pixels.buffer));
              upload(1,geometry,6,m.faces.length,m.planes);
              gl.uniform3f(U.toward,m.nx,m.ny,m.nz);
            }else detail=false;
          }
          gl.uniform1i(U.planeCount,detail?m.faces.length:0);
          const n=[m.nx,m.ny,m.nz];
          for(let j=0;j<3;j++)if(Math.abs(n[j])>1e-8){
            const color=c.tones[j*2+(n[j]>0?1:0)];
            gl.uniform4f(U.tint,(color&255)/255,(color>>8&255)/255,(color>>16&255)/255,1);
            gl.uniform1i(U.voxelSide,n[j]>0?j+1:-j-1);
            const side=n[j]>0?1:0,spanData=j===2?c.walls[side]:c.boxes;
            const offset=j===2?c.boxes.byteLength+(side?c.walls[0].byteLength:0):0;
            gl.vertexAttribPointer(0,4,gl.FLOAT,false,16,offset);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,spanData.length/4);
          }
        }
        gl.enable(gl.CULL_FACE);
        return true;
      }
      if(live.level){
        const level=live.level;
        let near=opts.boost&&opts.zoom>=2&&live.near;
        const stream=near?near.faces:live.base;
        if(live.uploaded!==stream){
          gl.bufferData(gl.ARRAY_BUFFER,stream,gl.STATIC_DRAW);
          if(gl.getError()!==gl.NO_ERROR){
            if(!near)return clear();
            delete scene.overview.near;near=live.near=null;
            gl.bufferData(gl.ARRAY_BUFFER,live.base,gl.STATIC_DRAW);
            if(gl.getError()!==gl.NO_ERROR)return clear();
          }
          live.uploaded=near?near.faces:live.base;
        }
        gl.uniform1i(U.fineGrid,near?1:0);
        gl.disable(gl.CULL_FACE);gl.disable(gl.BLEND);
        gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,8,0);
        gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,8,4);
        for(let v=0;v<total;v++){
          const m=overviewCamera(level,opts,v,w,top);
          if(!m)continue;
          const sx=2*m.scale/w,sy=-2*m.scale/top;
          gl.viewport(w*v,originY,w,top);
          gl.uniform4f(U.hor,m.rx*sx,0,m.rz*sx,2*m.tx/w-1);
          gl.uniform4f(U.ver,m.dx*sy,m.dy*sy,m.dz*sy,1-2*m.ty/top);
          gl.uniform3f(U.nearAxis,-m.nx/span,-m.ny/span,-m.nz/span);
          const n=[m.nx,m.ny,m.nz];
          for(let j=0;j<3;j++)if(Math.abs(n[j])>1e-8){
            const side=j*2+(n[j]>0?1:0);
            if(near){
              gl.uniform1i(U.voxelSide,n[j]>0?j+1:-j-1);
              const cx=(w*.5-m.tx)/m.scale,cy=(top*.5-m.ty)/m.scale;
              for(const box of near.sets[side]){
                const px=box.x*m.rx+box.z*m.rz,py=box.x*m.dx+box.y*m.dy+box.z*m.dz;
                if(Math.abs(px-cx)>w*.5/m.scale+Math.abs(m.rx)*box.sx+Math.abs(m.rz)*box.sz+.01||
                  Math.abs(py-cy)>top*.5/m.scale+Math.abs(m.dx)*box.sx+Math.abs(m.dy)*box.sy+Math.abs(m.dz)*box.sz+.01)continue;
                const offset=box.at*8;
                gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,8,offset);
                gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,8,offset+4);
                gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,box.count);
              }
              continue;
            }
            const count=level.shell?level.shell.counts[side]:level.points.length/2;
            if(!count)continue;
            if(level.shell){
              const offset=level.shell.starts[side]*8;
              gl.vertexAttribIPointer(0,1,gl.UNSIGNED_INT,8,offset);
              gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,8,offset+4);
            }
            gl.uniform1i(U.voxelSide,n[j]>0?j+1:-j-1);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,count);
          }
        }
        gl.enable(gl.CULL_FACE);
        return true;
      }
      for(let v=0;v<total;v++){
        const m=camera(scene,v,opts.yaw+180*v,opts.pitch);
        updateLabels(opts.yaw+180*v,opts.pitch);
        if(!Number.isFinite(m.left))continue;
        const vw=Math.round(w*(opts.visibleArea?.[0]||1)),vh=Math.round(top*(opts.visibleArea?.[1]||1));
        const orbit=orbitPlacement(opts,v,m,scene.mid,vw,vh);
        const scale=orbit?.scale??Math.min(vw/Math.max(.01,m.right-m.left),vh/Math.max(.01,m.bottom-m.top))*(usesStage(opts) ? .965 : .9)*opts.zoom;
        const shift=opts.pan[v],sx=scale/w,sy=scale/top;
        gl.viewport(w*v,originY,w,top);
        gl.uniform4f(U.hor,2*sx*m.rx,0,2*sx*m.rz,2*shift[0]*vw/w-(orbit?2*orbit.u:m.left+m.right)*sx);
        gl.uniform4f(U.ver,-2*sy*m.dx,-2*sy*m.dy,-2*sy*m.dz,-2*shift[1]*vh/top+(orbit?2*orbit.v:m.top+m.bottom)*sy);
        gl.uniform3f(U.nearAxis,-m.n[0]/span,-m.n[1]/span,-m.n[2]/span);
        gl.disable(gl.BLEND);
        for(let i=0;i<14;i++){
          if(i===7)gl.enable(gl.BLEND);
          const g=i%7;
          if(!counts[i]||(g<6&&m.n[g>>1]*(g&1?1:-1)<1e-8))continue;
          gl.vertexAttribPointer(0,4,gl.FLOAT,false,20,starts[i]*20);
          gl.vertexAttribPointer(1,4,gl.UNSIGNED_BYTE,true,20,starts[i]*20+16);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,counts[i]);
        }
      }
      return true;
    }catch(e){dispose();return false}
  }
  return {prepare,draw,clear,dispose,releaseSurface};
};
// Interactive close-ups use the same illuminated unit planes as the
// stationary compute pass. Follow only the first few cells during rotation.
function columnFragment(){
  return [
    '#version 300 es',
    'precision highp float;',
    'precision highp int;',
    'in vec3 entry;',
    'flat in vec3 color;',
    'uniform highp sampler2D shapes,colors;',
    'uniform int planeCount;',
    'uniform vec3 toward;',
    'out vec4 outColor;',
    'void main(){',
    '  outColor=vec4(color,1.);',
    '  if(planeCount==0)return;',
    '  vec3 cell=floor(entry-toward*.0008);',
    '  vec3 delta=sign(toward);',
    '  vec3 inv=delta/max(abs(toward),vec3(1e-10));',
    '  vec3 offset=vec3(lessThan(toward,vec3(0.)));',
    '  float front=0.;',
    '  for(int stepID=0;stepID<5;stepID++){',
    '    float best=-1.e10;',
    '    vec3 rel=entry-cell;',
    '    for(int i=0;i<planeCount;i++){',
    '      vec4 o=texelFetch(shapes,ivec2(0,i),0),normal=texelFetch(shapes,ivec2(1,i),0);',
    '      vec3 a=rel-o.xyz;',
    '      float t=-dot(normal.xyz,a);',
    '      if(t<best||t>front+.002)continue;',
    '      vec3 q=a+toward*t;',
    '      vec4 A=texelFetch(shapes,ivec2(2,i),0),B=texelFetch(shapes,ivec2(3,i),0);',
    '      vec2 uv=vec2(dot(q,A.xyz),dot(q,B.xyz));',
    '      if(any(greaterThan(abs(uv-.5),vec2(.5008))))continue;',
    '      vec4 U=texelFetch(shapes,ivec2(4,i),0);',
    '      vec2 xy=U.xy+uv.x*U.zw+uv.y*texelFetch(shapes,ivec2(5,i),0).xy;',
    '      vec2 coords=mix(xy,fract(xy),greaterThan(abs(xy-.5),vec2(.500001)));',
    '      vec2 size=vec2(normal.w,A.w);',
    '      ivec2 p=ivec2(clamp(floor(coords*size),vec2(0.),size-1.));',
    '      int index=int(o.w)+p.x+p.y*int(size.x);',
    '      vec4 texel=texelFetch(colors,ivec2(index&255,index>>8),0);',
    '      if(texel.a>.5){best=t;outColor=texel;}',
    '    }',
    '    if(best> -1.e9)return;',
    '    vec3 d=mix((offset-rel)*inv,vec3(-1.e12),equal(delta,vec3(0.)));',
    '    front=max(d.x,max(d.y,d.z));',
    '    cell-=delta*vec3(greaterThanEqual(d,vec3(front-.0001)));',
    '  }',
    '  if(toward.y==0.)discard;',
    '}'
  ];
}
