
// The lattice is the only geometry in this pass. No vertex buffers,
// fragment lists or depth render targets are needed.
@group(0) @binding(16) var<storage,read> gridInfo:array<u32>;
@group(0) @binding(17) var<storage,read> gridCells:array<u32>;
@group(0) @binding(18) var<storage,read> gridBins:array<u32>;
@group(0) @binding(19) var<storage,read> gridFaces:array<vec4u>;
fn gridModel(p:vec3u)->u32{
  let b=p>>vec3u(5u);
  let tile=gridInfo[16u+(b.y*gridInfo[7]+b.z)*gridInfo[6]+b.x];
  let j=(tile<<15u)|((p.y&31u)<<10u)|((p.z&31u)<<5u)|(p.x&31u);
  return (gridCells[j>>2u]>>((j&3u)*8u))&255u;
}
fn gridTest(slot:u32,xy:vec2f,interval:vec2f,init:vec4f)->vec4f{
  let bucket=gridBins[slot];
  let at=bucket>>8u;
  let end=at+(bucket&255u);
  var best=init;
  for(var i=at;i<end;i++){
    let off=gridBins[i]>>2u;
    let o=bitcast<vec4f>(gridFaces[off]);
    let inv=bitcast<vec4f>(gridFaces[off+1u]);
    let diff=xy-o.xy;
    let ab=vec2f(dot(inv.xy,diff),dot(inv.zw,diff));
    if(any(abs(ab-vec2f(0.5))>vec2f(0.500001))){continue;}
    let uv2=gridFaces[off+3u];
    let z=o.z+ab.x*o.w+ab.y*bitcast<f32>(uv2.z);
    if(z<best.w||z<interval.x-0.00025||z>interval.y+0.00025){continue;}
    let uv1=bitcast<vec4f>(gridFaces[off+2u]);
    let shadeInfo=gridFaces[off+4u];
    let uv=uv1.xy+ab.x*uv1.zw+ab.y*bitcast<vec2f>(uv2.xy);
    let tex=select(uv,fract(uv),abs(uv-0.5)>vec2f(0.500001));
    let wh=vec2u(shadeInfo.w&65535u,shadeInfo.w>>16u);
    let pos=min(wh-1u,vec2u(max(tex,vec2f(0.0))*vec2f(wh)));
    let address=uv2.w+pos.x+pos.y*wh.x;
    let rgba=gridFaces[address>>2u][address&3u];
    if((rgba>>24u)>=80u){
      best=vec4f(unpack4x8unorm(rgba).rgb*bitcast<vec3f>(shadeInfo.xyz),z);
    }
  }
  return best;
}
fn gridSample(pixel:vec2u)->vec4f{
  let right=view.right.xyz/view.image.z;
  let down=view.vertical.xyz/view.image.z;
  let toward=view.toward.xyz/view.toward.w;
  let flatAxes=abs(toward)<vec3f(1e-8);
  let n=select(toward,vec3f(0.0),flatAxes);
  let inv=1.0/select(n,vec3f(1.0),flatAxes);
  let size=vec3u(gridInfo[0],gridInfo[1],gridInfo[2]);
  let origin=vec3u(gridInfo[3],gridInfo[4],gridInfo[5]);
  let extra=bitcast<f32>(gridInfo[8]);
  let high=vec3f(size)+vec3f(0.0,extra,0.0);
  // Global sample positions make texture-edge rounding independent of
  // dispatch height, device memory budget and readback strip boundaries.
  let screen=(vec2f(pixel+vec2u(0u,view.settings.x))+0.5-vec2f(view.right.w,view.vertical.w))/view.image.z;
  let ray=right*screen.x+down*screen.y+vec3f(size)*0.5;
  if(any(flatAxes&((ray<vec3f(0.0))|(ray>=high)))){return vec4f(0.0);}
  let lowDepth=-ray*inv;
  let highDepth=(high-ray)*inv;
  let near3=select(max(lowDepth,highDepth),vec3f(1e20),flatAxes);
  let far3=select(min(lowDepth,highDepth),vec3f(-1e20),flatAxes);
  var near=min(near3.x,min(near3.y,near3.z));
  let far=max(far3.x,max(far3.y,far3.z));
  if(near<=far){return vec4f(0.0);}
  let direction=vec3i(sign(n));
  let edge=select(vec3f(0.0),vec3f(1.0),n<vec3f(0.0));
  let bounds=vec3i(ceil(high));
  var p=clamp(vec3i(floor(ray+near*n)),vec3i(0),bounds-1);
  let start=bitcast<vec2f>(vec2u(gridBins[0],gridBins[1]));
  let factor=bitcast<vec2f>(vec2u(gridBins[2],gridBins[3]));
  let dim=gridBins[5];
  let axis=gridBins[6];
  // The integer walk advances at least one axis on every iteration.
  for(var steps=0;steps<bounds.x+bounds.y+bounds.z;steps++){
    let exits=select((vec3f(p)+edge-ray)*inv,vec3f(-1e20),flatAxes);
    let next=max(far,max(exits.x,max(exits.y,exits.z)));
    let local=ray+near*n-vec3f(p);
    let xy=vec2f(dot(local,right),dot(local,down));
    let front=dot(local,n);
    let interval=vec2f(front+(next-near),front);
    let bin=vec2u(clamp((xy-start)*factor,vec2f(0.0),vec2f(f32(dim-1u))));
    let slot=8u+bin.y*dim+bin.x;
    let loc=vec3u(p)+origin;
    var hit=vec4f(0.0,0.0,0.0,-1e20);
    if(p.y<i32(size.y)){hit=gridTest(slot+gridModel(loc)*dim*dim,xy,interval,hit);}
    if(extra>0.0&&p.y>0&&local.y+min(0.0,n.y*(next-near))<extra+0.00025){
      let below=gridModel(loc-vec3u(0u,1u,0u));
      hit=gridTest(slot+gridBins[4]+below*dim*dim,xy,interval,hit);
    }
    if(hit.w> -1e19){
      saveFocus(pixel,0.5+(near+hit.w-front)*view.toward.w);
      return vec4f(min(hit.rgb*view.image.w,vec3f(1.0)),1.0);
    }
    if(next<=far){break;}
    var jump=0u;
    if(axis!=0u&&steps>=31&&p.y<i32(size.y)){
      let edgeCell=loc+vec3u(edge);
      let bound=select(edgeCell.z,edgeCell.x,axis==1u);
      if((bound&31u)==0u){
        let b=loc>>vec3u(5u);
        jump=gridBins[gridBins[7]+(b.y*gridInfo[7]+b.z)*gridInfo[6]+b.x];
      }
    }
    p-=select(vec3i(0),direction,exits>=vec3f(next))*(1+i32(jump));
    if(any(p<vec3i(0))||any(p>=bounds)){break;}
    near=next-f32(jump);
  }
  return vec4f(0.0);
}
@compute @workgroup_size(8,8)
fn resolveDense(@builtin(global_invocation_id) id:vec3u){
  let samples=view.settings.y;
  let start=id.xy*samples;
  if(any(start>=vec2u(view.image.xy))){return;}
  var sum=vec4f(0.0);
  for(var i=0u;i<samples;i++){
    for(var j=0u;j<samples;j++){sum+=gridSample(start+vec2u(i,j));}
  }
  result[id.y*view.settings.w+id.x]=pack4x8unorm(vec4f(sum.rgb/max(0.000001,sum.a),sum.a/f32(samples*samples)));
}
