// High quality orthographic rendering. A run stores a local cell, repetition
// count, shape, and the occupancy of the block's ambient-occlusion neighbours.
struct View {
  right: vec4f, vertical: vec4f, toward: vec4f,
  image: vec4f, // raster width, height, pixels/block, exposure
  settings: vec4u, // transparent pass, supersampling, node capacity, output width
}
struct Shape {
  rect: vec4f, // x0,y0,x1,y1
  ranges: vec4u, // opaque begin/count, translucent begin/count
}
struct Piece { key: u32, model: u32, ao: u32 }
struct Face {
  o: vec4f, a: vec4f, b: vec4f,
  uv: vec4f, rgb: vec4f, sprite: vec4u,
  left: vec4u, right: vec4u, diagonal: vec4u, weightX: vec4f, weightY: vec4f
}
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage,read> kinds: array<Shape>;
@group(0) @binding(2) var<storage,read> lookup: array<u32>;
@group(0) @binding(3) var<storage,read> faces: array<Face>;
@group(0) @binding(4) var<storage,read> texels: array<u32>;
@group(0) @binding(5) var<storage,read> pieces: array<u32>;
@group(0) @binding(6) var<storage,read> anchors: array<vec4f>;
@group(0) @binding(7) var<storage,read> visible: array<vec2u>;
@group(0) @binding(8) var<storage,read_write> compact: array<vec2u>;
@group(0) @binding(9) var<storage,read_write> indirect: array<atomic<u32>>;
// See makePieceEncoder in gpuPages.js. The cull and vertex stages
// decode the same immutable page. The vertex path can access any run.
fn readPiece(id:u32) -> Piece {
  let dict=pieces[1];
  if(dict==0u){
    let p=2u+id*3u;
    return Piece(pieces[p],pieces[p+1u],pieces[p+2u]);
  }
  if(dict==0xffffffffu){
    let p=2u+id*2u;
    return Piece(pieces[p],pieces[p+1u],0u);
  }
  let descriptor=2u+(id>>7u)*2u;
  let header=pieces[descriptor];
  let aux=pieces[descriptor+1u];
  let lane=id&127u;
  let entry=pieces[(header&0xffffffu)+lane];
  let bits=header>>24u;
  var key=entry;
  var code=0u;
  if(bits==32u){
    let pair=pieces[aux+(lane>>1u)];
    code=(pair>>((lane&1u)*16u))&65535u;
  }else{
    key=aux+(entry&((1u<<bits)-1u));
    code=entry>>bits;
  }
  let p=dict+2u*code;
  return Piece(key,pieces[p],pieces[p+1u]);
}
fn origin(r: Piece) -> vec3f {
  if((r.model & 0x80000000u)!=0u){return anchors[r.key].xyz;}
  let c=vec3u(r.key&31u,(r.key>>10u)&31u,(r.key>>5u)&31u);
  return anchors[r.key>>20u].xyz+vec3f(c);
}
fn screen(p: vec3f) -> vec3f {
  return vec3f(dot(view.right.xyz,p)+view.right.w,
               dot(view.vertical.xyz,p)+view.vertical.w,
               dot(view.toward.xyz,p)+0.5);
}
// The dispatch writes a dense, indirect instance stream. Fully clipped runs
// and projected boxes between output sample centres produce no primitives.
@compute @workgroup_size(128)
fn compactRuns(@builtin(global_invocation_id) index: vec3u) {
  let id=index.x;
  if(id>=pieces[0]){return;}
  let piece=readPiece(id);
  let shape=kinds[piece.model&0x7fffffffu];
  let range=select(shape.ranges.xy,shape.ranges.zw,view.settings.x==1u);
  if(range.y==0u){return;}
  let start=screen(origin(piece)).xy;
  let step=vec2f(view.right.x,view.vertical.x);
  let extent=shape.rect*view.image.z;
  let count=select(((piece.key>>15u)&31u)+1u,1u,(piece.model&0x80000000u)!=0u);
  let end=start+step*f32(count-1u);
  if(any(max(start,end)+extent.zw<vec2f(0.499))||
     any(min(start,end)+extent.xy>view.image.xy-0.499)){return;}
  for(var i=0u;i<count;i++){
    let center=start+step*f32(i);
    let lo=center+extent.xy;
    let hi=center+extent.zw;
    if(any(hi<vec2f(0.499))||any(lo>view.image.xy-0.499)){continue;}
    if(any(ceil(lo-0.501)>hi-0.499)){continue;}
    let base=atomicAdd(&indirect[1],range.y);
    for(var f=0u;f<range.y;f++){
      compact[base+f]=vec2u((id<<5u)|i,lookup[range.x+f]);
    }
  }
}
struct Varying {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) faceID: u32,
  @location(2) @interpolate(flat) adj: u32,
  @location(3) @interpolate(flat) distance: f32,
}
@vertex
fn quad(@builtin(vertex_index) vi:u32,@builtin(instance_index) ii:u32) -> Varying {
  let item=visible[ii];
  let block=readPiece(item.x>>5u);
  let pos=origin(block)+vec3f(f32(item.x&31u),0.0,0.0);
  let f=faces[item.y];
  let corner=vec2f(f32(vi&1u),f32(vi>>1u));
  let loc=f.o.xyz+f.a.xyz*corner.x+f.b.xyz*corner.y;
  let anchor=screen(pos);
  let pt=anchor.xy+loc.xy*view.image.z;
  let ndc=pt*vec2f(2.0,-2.0)/view.image.xy+vec2f(-1.0,1.0);
  var out:Varying;
  out.position=vec4f(ndc,anchor.z+loc.z*view.toward.w,1.0);
  out.uv=corner;out.faceID=item.y;out.adj=block.ao;
  out.distance=anchor.z+f.b.w*view.toward.w;
  return out;
}
fn shade(k:Varying) -> vec4f {
  let f=faces[k.faceID];
  let uv=k.uv;
  let xy=vec2f(f.o.w,f.a.w)+uv.x*f.uv.xy+uv.y*f.uv.zw;
  let repeatUV=select(xy,fract(xy),abs(xy-0.5)>vec2f(0.500001));
  let wh=f.sprite.yz;
  let cell=min(wh-1u,vec2u(floor(max(repeatUV,vec2f(0.0))*vec2f(wh))));
  let t=unpack4x8unorm(texels[f.sprite.x+cell.y*wh.x+cell.x]);
  var ao=1.0;
  if((k.adj&f.sprite.w)!=0u){
    let mask=vec4u(k.adj);
    let l=(mask&f.left)!=vec4u(0u);
    let r=(mask&f.right)!=vec4u(0u);
    let d=((mask&f.diagonal)!=vec4u(0u))|(l&r);
    let weights=select(vec4f(0.0),f.weightX,l)+select(vec4f(0.0),f.weightY,r)+select(vec4f(0.0),f.weightX*f.weightY,d);
    let c=vec4f(1.0)-min(vec4f(0.37),weights*0.115);
    ao=mix(mix(c.x,c.y,uv.x),mix(c.w,c.z,uv.x),uv.y);
  }
  return vec4f(t.rgb*f.rgb.xyz*(view.image.w*ao),t.a);
}
@fragment
fn solid(k:Varying) -> @location(0) vec4f {
  let color=shade(k);
  if(color.a<0.3137){discard;}
  return vec4f(color.rgb,1.0);
}

// Transparent fragments are not sorted on the CPU. Build per-pixel lists
// after the opaque depth pass and resolve in order at full sample density.
struct Layer { prev:u32, rgba:u32, order:f32, z:f32 }
@group(0) @binding(10) var<storage,read_write> heads:array<atomic<u32>>;
@group(0) @binding(11) var<storage,read_write> layers:array<Layer>;
@group(0) @binding(12) var<storage,read_write> counters:array<atomic<u32>>;
@group(0) @binding(13) var opaqueDepth:texture_depth_2d;
@fragment
fn translucent(k:Varying) -> @location(0) vec4f {
  let xy=vec2u(k.position.xy);
  let overlay=faces[k.faceID].rgb.w>0.5;
  if(!overlay&&k.position.z+0.00000006<textureLoad(opaqueDepth,xy,0)){discard;}
  let color=shade(k);
  if(color.a<=0.0){discard;}
  let n=atomicAdd(&counters[0],1u)+1u;
  if(n>=view.settings.z){atomicStore(&counters[1],1u);discard;}
  let pixel=xy.y*u32(view.image.x)+xy.x;
  let prev=atomicExchange(&heads[pixel],n);
  layers[n]=Layer(prev,pack4x8unorm(color),k.distance,select(k.position.z,1.0,overlay));
  return vec4f(0.0);
}
@group(0) @binding(14) var solidColor:texture_2d<f32>;
@group(0) @binding(15) var<storage,read_write> result:array<u32>;
// Retain one depth per 4x4 preview pixels for local orbits. Export
// jobs bind only the two existing counters, so never store a depth map.
fn saveFocus(xy:vec2u,z:f32){
  let s=view.settings.y;
  let id=xy/s;
  if(arrayLength(&counters)>2u&&all((id&vec2u(3u))==vec2u(0u))&&all(xy%s==vec2u(s/2u))){
    let slot=2u+(id.y>>2u)*((view.settings.w+3u)>>2u)+(id.x>>2u);
    atomicStore(&counters[slot],bitcast<u32>(z));
  }
}
// In the usual case there are 0..3 translucent faces at a sample. A view
// parallel to a river or glass facade may hit thousands. Use insertion for
// short lists, then in-place, bottom-up merge sort with constant local space.
// A compute invocation owns its pixel list exclusively after the draw pass.
fn comesBefore(a:Layer,b:Layer,byDepth:bool)->bool{
  if(byDepth){return a.z>b.z;}
  return a.order<b.order||(a.order==b.order&&a.z<=b.z);
}
fn mergeLayers(first:u32,byDepth:bool)->u32{
  var head=first;
  for(var width=1u;width<=8192u;width*=2u){
    var p=head;
    var last=0u;
    var joins=0u;
    loop{
      if(p==0u){break;}
      joins++;
      var q=p;
      var left=0u;
      while(left<width&&q!=0u){q=layers[q].prev;left++;}
      var right=width;
      loop{
        if(left==0u&&(right==0u||q==0u)){break;}
        var a=0u;
        if(left!=0u&&(right==0u||q==0u||comesBefore(layers[p],layers[q],byDepth))){
          a=p;p=layers[p].prev;left--;
        }else{
          a=q;q=layers[q].prev;right--;
        }
        if(last==0u){head=a;}else{layers[last].prev=a;}
        last=a;
      }
      p=q;
      if(width==1u&&joins>=8192u&&p!=0u){
        atomicStore(&counters[1],2u);return 0u;
      }
    }
    if(last!=0u){layers[last].prev=0u;}
    if(joins<2u){return head;}
  }
  return head;
}
fn sortedLayers(first:u32,byDepth:bool)->u32{
  var p=first;
  var head=0u;
  var tail=0u;
  for(var count=0u;p!=0u;count++){
    if(count==24u){
      layers[tail].prev=p;
      return mergeLayers(head,byDepth);
    }
    let item=layers[p];
    var prev=0u;
    var i=head;
    while(i!=0u&&comesBefore(layers[i],item,byDepth)){prev=i;i=layers[i].prev;}
    layers[p].prev=i;
    if(i==0u){tail=p;}
    if(prev==0u){head=p;}else{layers[prev].prev=p;}
    p=item.prev;
  }
  return head;
}
// Opaque/cutout models need only the resolved colour and the same pick
// sample. No per-sample list, atomics or sorting for these images.
@compute @workgroup_size(8,8)
fn resolveOpaque(@builtin(global_invocation_id) id:vec3u){
  let samples=view.settings.y;
  let start=id.xy*samples;
  if(any(start>=vec2u(view.image.xy))){return;}
  if(arrayLength(&counters)>2u&&all((id.xy&vec2u(3u))==vec2u(0u))){
    let focus=start+vec2u(samples/2u);
    saveFocus(focus,textureLoad(opaqueDepth,focus,0));
  }
  var sum=vec4f(0.0);
  for(var i=0u;i<samples;i++){
    for(var j=0u;j<samples;j++){
      sum+=textureLoad(solidColor,start+vec2u(i,j),0);
    }
  }
  let finalColor=vec4f(sum.rgb/max(0.000001,sum.a),sum.a/f32(samples*samples));
  result[id.y*view.settings.w+id.x]=pack4x8unorm(finalColor);
}
fn composited(xy:vec2u) -> vec4f {
  var color=textureLoad(solidColor,xy,0);
  let p=atomicLoad(&heads[xy.y*u32(view.image.x)+xy.x]);
  var front=0.0;
  if(arrayLength(&counters)>2u){front=textureLoad(opaqueDepth,xy,0);}
  if(p==0u){saveFocus(xy,front);return color;}
  var sorted=sortedLayers(p,false);
  var solidZ=0.0;
  while(sorted!=0u){
    let item=layers[sorted];front=max(front,item.z);
    if(item.z+0.00000006>=solidZ){
      let src=unpack4x8unorm(item.rgba);
      if(src.a>=0.988){color=vec4f(src.rgb,1.0);solidZ=item.z;}
      else{
        let a=src.a+color.a*(1.0-src.a);
        color=vec4f((src.rgb*src.a+color.rgb*color.a*(1.0-src.a))/max(0.000001,a),a);
      }
    }
    sorted=item.prev;
  }
  saveFocus(xy,front);
  return color;
}
@compute @workgroup_size(8,8)
fn resolveImage(@builtin(global_invocation_id) id:vec3u){
  // The render pass has finished. A failed stripe is retried and its partial
  // output is never displayed, so skip sorting millions of discarded nodes.
  if(atomicLoad(&counters[1])!=0u){return;}
  let samples=view.settings.y;
  let start=id.xy*samples;
  if(any(start>=vec2u(view.image.xy))){return;}
  var sum=vec4f(0.0);
  for(var i=0u;i<samples;i++){
    for(var j=0u;j<samples;j++){
      let col=composited(start+vec2u(i,j));
      sum+=vec4f(col.rgb*col.a,col.a);
    }
  }
  let finalColor=vec4f(sum.rgb/max(0.000001,sum.a),sum.a/f32(samples*samples));
  result[id.y*view.settings.w+id.x]=pack4x8unorm(finalColor);
}
