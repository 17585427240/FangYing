// Parallel rays through subregions with verified identical layers.
// A leaf is a rectangular extrusion of a contiguous span. The escape field
// skips a whole missed subtree. There is no per-block instance allocation.
struct Camera {
  horizontal:vec4f, down:vec4f, toward:vec4f, inv:vec4f,
  frame:vec4u, // width, row start, rows, samples per axis
  scene:vec4u, // node count, plane count, period, reserved
  average:vec4u,
}
struct Branch { rect:vec4f, link:vec4f }
struct Plane {
  origin:vec4f, normal:vec4f, right:vec4f, down:vec4f, uv:vec4f, delta:vec4f
}
@group(0) @binding(0) var<uniform> camera:Camera;
@group(0) @binding(1) var<storage,read> nodes:array<Branch>;
@group(0) @binding(2) var<storage,read> faces:array<Plane>;
@group(0) @binding(3) var<storage,read> texels:array<u32>;
@group(0) @binding(4) var<storage,read_write> result:array<u32>;
fn unit(origin:vec3f,n:vec3f,front:f32,back:f32) -> u32 {
  var best=-1e20;
  var color=0u;
  for(var i=0u;i<camera.scene.y;i++){
    let f=faces[i];
    let axis=origin-f.origin.xyz;
    let t=-dot(axis,f.normal.xyz);
    if(t<best||t>front+0.001||t<back-0.001){continue;}
    let q=axis+n*t;
    let u=dot(q,f.right.xyz);
    let v=dot(q,f.down.xyz);
    if(min(u,v)< -0.00015||max(u,v)>1.00015){continue;}
    let xy=f.uv.xy+u*f.uv.zw+v*f.delta.xy;
    let uv=select(xy,fract(xy),abs(xy-.5)>vec2f(.500001));
    let size=vec2u(u32(f.normal.w),u32(f.right.w));
    let pt=min(size-1u,vec2u(floor(max(uv,vec2f(0.))*vec2f(size))));
    let col=texels[u32(f.origin.w)+pt.x+pt.y*size.x];
    if(col!=0u){best=t;color=col;}
  }
  return color;
}
fn detail(p:vec3f,lo:vec3f,hi:vec3f,front:f32,back:f32) -> u32 {
  let n=camera.toward.xyz;
  let signDir=sign(n);
  let shift=select(vec3f(1.),vec3f(0.),n>vec3f(0.));
  let startPoint=p+n*front;
  var cell=clamp(floor(startPoint),lo,hi-1.);
  let span=hi-lo;
  let stop=select(u32(span.x+span.y+span.z)+1u,camera.scene.z,camera.scene.z!=0u);
  var t=0.;
  for(var i=0u;i<stop;i++){
    let hit=unit(startPoint-cell,n,t,back-front);
    if(hit!=0u){return hit;}
    let stepT=select(vec3f(-1e20),(cell+shift-startPoint)*camera.inv.xyz,n!=vec3f(0.));
    t=max(max(stepT.x,stepT.y),stepT.z);
    if(t<=back-front+.00001){break;}
    cell-=select(vec3f(0.),signDir,stepT>=vec3f(t-.00001));
    if(any(cell<lo)||any(cell>=hi)){break;}
  }
  return 0u;
}
fn sampleAt(s:vec2f) -> vec4f {
  let n=camera.toward.xyz;
  let uv=s-vec2f(camera.horizontal.w,camera.down.w);
  let p=camera.horizontal.xyz*uv.x+camera.down.xyz*uv.y+n*camera.toward.w;
  let height=camera.inv.w;
  if(n.y==0.&&(p.y<0.||p.y>=height)){return vec4f(0.);}
  let inv=camera.inv.xyz;
  var at=0u;
  while(at<camera.scene.x){
    let node=nodes[at];
    let lo=vec3f(node.rect.x,0.,node.rect.y);
    let hi=vec3f(node.rect.z,height,node.rect.w);
    let a=(lo-p)*inv;
    let b=(hi-p)*inv;
    let L=min(a,b);
    let H=max(a,b);
    let back=max(L.x,max(L.y,L.z));
    let front=min(H.x,min(H.y,H.z));
    let skip=u32(node.link.x);
    if(front<=back){at=skip;continue;}
    at++;
    if(at!=skip){continue;}
    let axis=select(select(2u,0u,front==H.x),1u,front==H.y);
    let avg=unpack4x8unorm(camera.average[axis]);
    let blend=bitcast<f32>(camera.average.w);
    if(blend==0.&&avg.a>0.){return avg;}
    let color=detail(p,lo,hi,front,back);
    if(color==0u){continue;}
    let full=unpack4x8unorm(color);
    if(avg.a==0.){return full;}
    return vec4f(mix(avg.rgb,full.rgb,blend),1.);
  }
  return vec4f(0.);
}
@compute @workgroup_size(8,8)
fn drawColumn(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=camera.frame.x||id.y>=camera.frame.z){return;}
  let ss=camera.frame.w;
  let start=vec2u(id.x,id.y+camera.frame.y)*ss;
  var sum=vec4f(0.);
  for(var y=0u;y<ss;y++){
    for(var x=0u;x<ss;x++){
      let col=sampleAt(vec2f(start+vec2u(x,y))+.5);
      sum+=vec4f(col.rgb*col.a,col.a);
    }
  }
  result[id.y*camera.frame.x+id.x]=pack4x8unorm(vec4f(sum.rgb/max(sum.a,.000001),sum.a/f32(ss*ss)));
}
