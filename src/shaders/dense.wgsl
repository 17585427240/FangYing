
// Geometry-specific indices, read-only and reused by every camera and strip.
// The ordinary block pass supplies the opaque stop and other translucent faces.
@group(0) @binding(16) var<storage,read> info:array<u32>;
@group(0) @binding(17) var<storage,read> cells:array<u32>;
@group(0) @binding(18) var<storage,read> records:array<u32>;
@group(0) @binding(19) var<storage,read> colors:array<u32>;
struct Composite {
  acc:vec4f,
  stop:f32,
  front:f32,
  other:u32,
}
fn initDense(xy:vec2u)->Composite {
  let z=textureLoad(opaqueDepth,xy,0);
  let first=sortedLayers(atomicLoad(&heads[xy.y*u32(view.image.x)+xy.x]),true);
  var front=z;
  if(first!=0u){front=max(front,layers[first].z);}
  return Composite(vec4f(0.0),(z-0.5)/view.toward.w,front,first);
}
fn addOther(s:ptr<function,Composite>){
  let other=layers[(*s).other];
  let src=unpack4x8unorm(other.rgba);
  (*s).acc+=vec4f(src.rgb,1.0)*(src.a*(1.0-(*s).acc.a));
  (*s).other=other.prev;
}
fn denseLayer(s:ptr<function,Composite>,depth:f32,color:vec4f,limit:f32){
  let z=depth*view.toward.w+0.5;
  if(color.a>0.0){(*s).front=max((*s).front,z);}
  while((*s).other!=0u&&layers[(*s).other].z>=z){addOther(s);}
  (*s).acc+=vec4f(min(vec3f(1.0),color.rgb*view.image.w),1.0)*(color.a*max(0.0,limit-(*s).acc.a));
}
fn denseSample(xy:vec2u)->vec4f{
  var s=initDense(xy);
  let uv=(vec2f(xy)+0.5-vec2f(view.right.w,view.vertical.w))/view.image.z;
  let ray=(view.right.xyz*uv.x+view.vertical.xyz*uv.y)/view.image.z;
  let n=view.toward.xyz/view.toward.w;
  traceDense(ray,n,uv,&s);
  while(s.other!=0u&&s.acc.a<=0.99999){addOther(&s);}
  saveFocus(xy,s.front);
  let bg=textureLoad(solidColor,xy,0);
  return s.acc+vec4f(bg.rgb,1.0)*(bg.a*(1.0-s.acc.a));
}
@compute @workgroup_size(8,8)
fn resolveDense(@builtin(global_invocation_id) id:vec3u){
  let samples=view.settings.y;
  let start=id.xy*samples;
  if(any(start>=vec2u(view.image.xy))){return;}
  var sum=vec4f(0.0);
  for(var i=0u;i<samples;i++){
    for(var j=0u;j<samples;j++){sum+=denseSample(start+vec2u(i,j));}
  }
  result[id.y*view.settings.w+id.x]=pack4x8unorm(vec4f(sum.rgb/max(0.000001,sum.a),sum.a/f32(samples*samples)));
}
