
// Only three ordered streams can face the viewer. Merging the next depth
// costs constant space even when hundreds of thousands of volumes overlap.
fn nextDepth(pos:u32,end:u32,r:f32,n:f32)->f32{
  if(pos>=end){return -1e34;}
  return (bitcast<f32>(records[cells[pos]])-r)/n;
}
fn streamBase(a:u32,u:f32,v:f32,z:f32)->u32{
  let k=1u+a*6u;
  let dim=cells[0];
  let fx=bitcast<f32>(cells[k])*u+bitcast<f32>(cells[k+1u])*z+bitcast<f32>(cells[k+2u]);
  let fy=bitcast<f32>(cells[k+3u])*v+bitcast<f32>(cells[k+4u])*z+bitcast<f32>(cells[k+5u]);
  if(fx<0.0||fy<0.0||fx>=f32(dim)||fy>=f32(dim)){return 0u;}
  return 24u+a*dim*dim+u32(fy)*dim+u32(fx);
}
fn volumeTexel(a:u32,positive:bool,j:u32,u:f32,v:f32)->vec4f{
  let b=(a+1u)%3u;
  let c=(a+2u)%3u;
  let lo=vec2f(bitcast<f32>(info[j+b]),bitcast<f32>(info[j+c]));
  let hi=vec2f(bitcast<f32>(info[j+4u+b]),bitcast<f32>(info[j+4u+c]));
  let uv=(vec2f(u,v)-lo)/max(hi-lo,vec2f(1e-12));
  var st:vec2f;
  var light:f32;
  if(a==0u){
    st=vec2f(select(uv.y,1.0-uv.y,positive),1.0-uv.x);light=0.77;
  }else if(a==1u){
    st=vec2f(uv.y,select(1.0-uv.x,uv.x,positive));light=select(0.54,1.02,positive);
  }else{
    st=vec2f(select(1.0-uv.x,uv.x,positive),1.0-uv.y);light=0.875;
  }
  let texel=vec2u(clamp(st*16.0,vec2f(0),vec2f(15.0)));
  let src=unpack4x8unorm(colors[info[j+3u]*256u+texel.x+16u*texel.y]);
  return vec4f(src.rgb*light,src.a);
}
fn traceDense(ray:vec3f,n:vec3f,screenUV:vec2f,s:ptr<function,Composite>){
  var pos=vec3u(0);
  var end=vec3u(0);
  var near=vec3f(-1e34);
  for(var a=0u;a<3u;a++){
    if(abs(n[a])<1e-8){continue;}
    let h=streamBase(a,ray[(a+1u)%3u],ray[(a+2u)%3u],ray[a]);
    if(h==0u){continue;}
    pos[a]=cells[h];end[a]=cells[h+1u];
    near[a]=nextDepth(pos[a],end[a],ray[a],n[a]);
  }
  while((*s).acc.a<=0.99999){
    let t=max(near.x,max(near.y,near.z));
    if(t<(*s).stop||t< -1e33){break;}
    let a=select(select(2u,1u,near.y==t),0u,near.x==t);
    let j=cells[pos[a]];
    pos[a]=pos[a]+1u;
    near[a]=nextDepth(pos[a],end[a],ray[a],n[a]);
    let b=(a+1u)%3u;
    let c=(a+2u)%3u;
    let u=ray[b]+n[b]*t;
    let v=ray[c]+n[c]*t;
    if(u<bitcast<f32>(records[j+1u])||v<bitcast<f32>(records[j+2u])||
       u>=bitcast<f32>(records[j+3u])||v>=bitcast<f32>(records[j+4u])){continue;}
    let box=u32(bitcast<f32>(records[j+5u]));
    denseLayer(s,t,volumeTexel(a,n[a]>0.0,box,u,v),1.0);
  }
}
