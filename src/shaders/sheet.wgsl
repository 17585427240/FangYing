
// Trace through the true depth of every mosaic plane. Only the rectangle
// under this sample is fetched, including its original size and material.
fn traceDense(ray:vec3f,n:vec3f,screenUV:vec2f,s:ptr<function,Composite>){
  let inv=1.0/select(n,vec3f(1e-25),abs(n)<vec3f(1e-8));
  let low=vec2f(bitcast<f32>(info[0]),bitcast<f32>(info[1]));
  let high=vec2f(bitcast<f32>(info[4]),bitcast<f32>(info[5]));
  let rate=vec2f(bitcast<f32>(info[3]),bitcast<f32>(info[10]));
  let count=info[7];
  let gridSize=vec2u(info[8],info[9]);
  let area=gridSize.x*gridSize.y;
  let a=(low-ray.xy)*inv.xy;
  let b=(high-ray.xy)*inv.xy;
  let hi=max(a,b);
  let lo=min(a,b);
  let entry=min(hi.x,hi.y);
  let far=max((*s).stop,max(lo.x,lo.y));
  if(entry<=far){return;}
  let parallel=abs(n.z)<1e-8;
  let negativeStep=inv.xy>vec2f(0.0);
  for(var j=0u;j<count&&(*s).acc.a<=0.99999;j++){
    let plane=select(j,count-1u-j,inv.z>0.0);
    let z0=bitcast<f32>(info[12u+2u*plane]);
    let z1=bitcast<f32>(info[13u+2u*plane]);
    let cover=select(1.0,min(0.5,(z1-ray.z)*view.image.z)-max(-0.5,(z0-ray.z)*view.image.z),parallel);
    if(cover<=0.0){continue;}
    let limit=min(1.0,(*s).acc.a+cover);
    let az=select((z0-ray.z)*inv.z,-1e34,parallel);
    let bz=select((z1-ray.z)*inv.z,1e34,parallel);
    var near=min(entry,max(az,bz));
    let end=max(far,min(az,bz));
    if(near<=end){continue;}
    var face=select(select(2u,1u,near==hi.y),0u,near==hi.x);
    var pos=(ray.xy+n.xy*near-low)*rate;
    var cell=vec2i(clamp(select(floor(pos),ceil(pos)-1.0,negativeStep),vec2f(0.0),vec2f(gridSize)-1.0));
    for(var it=0u;it<=gridSize.x+gridSize.y;it++){
      if(any(cell<vec2i(0))||any(vec2u(cell)>=gridSize)){break;}
      let id=cells[plane*area+u32(cell.x)+u32(cell.y)*gridSize.x];
      var anchor=cell;
      var size=vec2i(1);
      if(id!=0u){
        let k=id*3u;
        let o=records[k];
        let d=records[k+1u];
        anchor=vec2i(i32(o&65535u),i32(o>>16u));
        size=vec2i(i32(d&65535u),i32(d>>16u));
        let z=select((ray.z+n.z*near-z0)/(z1-z0),0.5,parallel&&cover<1.0);
        var uv=(pos-vec2f(anchor))/vec2f(size);
        if(face==0u){uv.x=z;}
        if(face==1u){uv.y=z;}
        let side=face*2u+select(0u,1u,inv[face]>0.0);
        let dim=select(z1-z0,min(f32(size.x)/rate.x,f32(size.y)/rate.y),face==2u)*view.image.z;
        var span=1u;
        if(dim>=12.0){span=16u;}else if(dim>=6.0){span=8u;}else if(dim>=3.0){span=4u;}else if(dim>=1.5){span=2u;}
        let start=(records[k+2u]*6u+side)*341u+(1024u-4u*span*span)/3u;
        let texel=vec2u(clamp(uv*f32(span),vec2f(0),vec2f(f32(span-1u))));
        let src=unpack4x8unorm(colors[start+texel.x+span*texel.y]);
        denseLayer(s,near,src,limit);
        if(limit-(*s).acc.a<0.00001){break;}
      }
      let edge=select(anchor+size,anchor,negativeStep);
      let exitT=select((low+vec2f(edge)/rate-ray.xy)*inv.xy,vec2f(-1e34),abs(n.xy)<vec2f(1e-8));
      near=max(exitT.x,exitT.y);
      if(near<=end){break;}
      face=select(1u,0u,exitT.x>=exitT.y);
      pos=(ray.xy+n.xy*near-low)*rate;
      let nextCell=clamp(vec2i(floor(pos)),anchor,anchor+size-1);
      cell=select(nextCell,edge-select(vec2i(0),vec2i(1),negativeStep),exitT>=exitT.yx);
    }
  }
}
