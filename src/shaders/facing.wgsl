
// A threaded, preordered tree of affine UV bounds. Each node has the
// maximum depth of its descendants, and a jump over the entire subtree.
// Alpha-tested texels only. Translucent materials use a different pass.
fn traceDense(ray:vec3f,n:vec3f,uv:vec2f,s:ptr<function,Composite>){
  let last=arrayLength(&cells)-2u;
  let xy=uv-vec2f(bitcast<f32>(cells[last]),bitcast<f32>(cells[last+1u]));
  let a=select(0u,4u,xy.x<0.0);
  let b=select(1u,5u,xy.y<0.0);
  var stop=(*s).stop;
  var best=0u;
  var p=0u;
  loop {
    if(p>=last){break;}
    let next=cells[p+7u];
    if(bitcast<f32>(cells[p+3u])<stop){p=next;continue;}
    let lo=vec2f(bitcast<f32>(cells[p+a]),bitcast<f32>(cells[p+8u+a]))*xy.x+
           vec2f(bitcast<f32>(cells[p+b]),bitcast<f32>(cells[p+8u+b]))*xy.y+
           vec2f(bitcast<f32>(cells[p+2u]),bitcast<f32>(cells[p+10u]))-0.00002;
    let hi=vec2f(bitcast<f32>(cells[p+4u-a]),bitcast<f32>(cells[p+12u-a]))*xy.x+
           vec2f(bitcast<f32>(cells[p+6u-b]),bitcast<f32>(cells[p+14u-b]))*xy.y+
           vec2f(bitcast<f32>(cells[p+6u]),bitcast<f32>(cells[p+14u]))+0.00002;
    if(any(lo>=vec2f(16.0))||any(hi<vec2f(0.0))){p=next;continue;}
    let l=vec2u(max(lo,vec2f(0.0)));
    let h=vec2u(min(hi,vec2f(15.0)));
    let cols=(65535u<<l.x)&((2u<<h.x)-1u);
    if((info[16u*l.y+h.y]&cols)==0u){p=next;continue;}
    let end=cells[p+15u];
    for(var j=cells[p+11u];j<end;j+=8u){
      let z=bitcast<f32>(records[j+3u]);
      if(z<stop){continue;}
      let st=vec2f(bitcast<f32>(records[j]),bitcast<f32>(records[j+4u]))*xy.x+
             vec2f(bitcast<f32>(records[j+1u]),bitcast<f32>(records[j+5u]))*xy.y+
             vec2f(bitcast<f32>(records[j+2u]),bitcast<f32>(records[j+6u]));
      if(any(st<vec2f(0.0))||any(st>=vec2f(16.0))){continue;}
      let texel=colors[records[j+7u]+u32(st.x)+16u*u32(st.y)];
      if(texel!=0u){best=texel;stop=z;}
    }
    p+=16u;
  }
  if(best!=0u){denseLayer(s,stop,vec4f(unpack4x8unorm(best).rgb*0.875,1.0),1.0);}
}
