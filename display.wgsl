
// Optional high-depth stained-glass resolver. Each 32-byte node is shared
// with the CPU. The separating axis is encoded in the sentinel at index 0.
// No fragment is written for any pane, even when the whole screen is glass.
struct PaneNode {
  low: vec3f, link: u32,
  high: vec3f, reverse: u32,
}
@group(0) @binding(16) var<storage,read> panes:array<PaneNode>;
@group(0) @binding(17) var<storage,read> glassAtlas:array<u32>;

fn otherGlass(xy:vec2u) -> u32 {
  return sortedLayers(atomicLoad(&heads[xy.y*u32(view.image.x)+xy.x]),true);
}
fn addGlass(acc:vec4f,col:vec4f)->vec4f{
  return acc+vec4f(col.rgb,1.0)*(col.a*(1.0-acc.a));
}
fn traceGlass(xy:vec2u) -> vec4f {
  let solidZ=textureLoad(opaqueDepth,xy,0);
  let background=textureLoad(solidColor,xy,0);
  var other=otherGlass(xy);
  var front=solidZ;
  if(other!=0u){front=max(front,layers[other].z);}
  let uv=(vec2f(xy)+0.5-vec2f(view.right.w,view.vertical.w))/view.image.z;
  var ray=(view.right.xyz*uv.x+view.vertical.xyz*uv.y)/view.image.z;
  let n=view.toward.xyz/view.toward.w;
  let inv=1.0/select(n,vec3f(1e-25),abs(n)<vec3f(1e-8));
  let axis=panes[0].link;
  let shift=panes[0].reverse;
  let mask=(1u<<shift)-1u;
  let backwards=n[axis]>0.0;
  let params=panes[0].low;
  let averaged=params.y>0.0&&params.y*view.image.z<0.125&&abs(n[axis])<1e-8;
  if(averaged&&ray[axis]>=params.x&&ray[axis]<panes[0].high.x){
    ray[axis]=params.x+floor((ray[axis]-params.x)/params.y)*params.y+params.z*0.5;
  }
  let stop=(solidZ-0.5)/view.toward.w;
  var acc=vec4f(0.0);
  var index=1u;
  while(index!=0u){
    let box=panes[index];
    let a=(box.low-ray)*inv;
    let b=(box.high-ray)*inv;
    let hi=max(a,b);
    let lo=min(a,b);
    let near=min(hi.x,min(hi.y,hi.z));
    let next=select(box.link&mask,box.reverse,backwards);
    if(near<stop||near<max(lo.x,max(lo.y,lo.z))){index=next;continue;}
    let slot=box.link>>shift;
    if(slot==0u){
      index=index*2u+select(0u,1u,backwards);
      continue;
    }
    let z=near*view.toward.w+0.5;front=max(front,z);
    while(other!=0u&&layers[other].z>=z){
      acc=addGlass(acc,unpack4x8unorm(layers[other].rgba));
      other=layers[other].prev;
    }
    let p=(ray+n*near-box.low)/max(vec3f(1e-12),box.high-box.low);
    var st:vec2f;
    var brightness:f32;
    if(near==hi.x){
      st=vec2f(select(p.z,1.0-p.z,n.x>0.0),1.0-p.y);
      brightness=0.77;
    }else if(near==hi.y){
      st=vec2f(p.x,select(1.0-p.z,p.z,n.y>0.0));
      brightness=select(0.54,1.02,n.y>0.0);
    }else{
      st=vec2f(select(1.0-p.x,p.x,n.z>0.0),1.0-p.y);
      brightness=0.875;
    }
    let cell=vec2u(clamp(st*16.0,vec2f(0.0),vec2f(15.0)));
    let strip=select(272u+cell.x,256u+cell.y,axis==0u||(axis==2u&&near==hi.x));
    let texel=select(cell.x+16u*cell.y,strip,averaged);
    let src=unpack4x8unorm(glassAtlas[(slot-1u)*288u+texel]);
    acc=addGlass(acc,vec4f(min(vec3f(1.0),src.rgb*(brightness*view.image.w)),src.a));
    if(acc.a>0.99999){break;}
    index=next;
  }
  while(other!=0u&&acc.a<=0.99999){
    acc=addGlass(acc,unpack4x8unorm(layers[other].rgba));
    other=layers[other].prev;
  }
  saveFocus(xy,front);
  return addGlass(acc,background);
}
@compute @workgroup_size(8,8)
fn resolveDisplays(@builtin(global_invocation_id) id:vec3u){
  let samples=view.settings.y;
  let start=id.xy*samples;
  if(any(start>=vec2u(view.image.xy))){return;}
  var sum=vec4f(0.0);
  for(var i=0u;i<samples;i++){
    for(var j=0u;j<samples;j++){sum+=traceGlass(start+vec2u(i,j));}
  }
  let finalColor=vec4f(sum.rgb/max(0.000001,sum.a),sum.a/f32(samples*samples));
  result[id.y*view.settings.w+id.x]=pack4x8unorm(finalColor);
}
