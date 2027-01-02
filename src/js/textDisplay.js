'use strict';
// Text displays use local system fonts. Components are data only: never insert
// them into the DOM, load a remote font, evaluate a selector or run a command.
const displayColors={
  black:'#000000',dark_blue:'#0000aa',dark_green:'#00aa00',dark_aqua:'#00aaaa',
  dark_red:'#aa0000',dark_purple:'#aa00aa',gold:'#ffaa00',gray:'#aaaaaa',
  dark_gray:'#555555',blue:'#5555ff',green:'#55ff55',aqua:'#55ffff',
  red:'#ff5555',light_purple:'#ff55ff',yellow:'#ffff55',white:'#ffffff'
};
function displayTextRuns(value,simplified,legacy){
  const runs=[],base={color:displayColors.white};
  let budget=8192,nodes=0;
  const warn=()=>simplified.add('部分文字样式或动态内容已简化');
  function push(str,style){
    if(!str)return;
    if(str.length>budget){str=str.slice(0,budget);warn()}
    budget-=str.length;
    if(str)runs.push({str,style});
  }
  function literal(str,style){
    if(!str.includes('§'))return push(str,style);
    const parts=str.split(/§([0-9a-fk-or])/i);
    let cur=style;
    push(parts[0],cur);
    for(let i=1;i<parts.length&&budget;i+=2){
      const k=parts[i].toLowerCase(),color=Object.values(displayColors)[parseInt(k,16)];
      const key={l:'bold',m:'strikethrough',n:'underlined',o:'italic'}[k];
      if(color)cur={...base,color};
      else if(k==='r')cur=style;
      else if(key)cur={...cur,[key]:true};
      else warn();
      push(parts[i+1],cur);
    }
  }
  function walk(v,parent,level){
    if(v==null)return parent;
    if(level>32||++nodes>4096||!budget){warn();return parent}
    if(typeof v!=='object'){literal(String(v),parent);return parent}
    if(Array.isArray(v)){
      const first=walk(v[0],parent,level+1);
      for(let i=1;i<v.length&&nodes<4096&&budget;i++)walk(v[i],first,level+1);
      return first;
    }
    if(Object.hasOwn(v,''))return walk(v[''],parent,level+1);
    const s={...parent};
    if(typeof v.color==='string'){
      const c=v.color.toLowerCase();
      if(Object.hasOwn(displayColors,c))s.color=displayColors[c];
      else if(/^#[a-f\d]{6}$/.test(c))s.color=c;
    }
    for(const k of ['bold','italic','underlined','strikethrough'])if(v[k]!=null)s[k]=!!v[k]&&v[k]!=='false';
    if(v.obfuscated||v.font&&v.font!=='minecraft:default')warn();
    if(v.text!=null)walk(v.text,s,level+1);
    else if(v.translate!=null){
      const fmt=String(v.fallback??v.translate),args=Array.isArray(v.with)?v.with:[];
      if(v.fallback==null)warn();
      let start=0,next=0;
      for(const m of fmt.matchAll(/%%|%(?:(\d+)\$)?s/g)){
        if(!budget||nodes>=4096)break;
        literal(fmt.slice(start,m.index),s);
        if(m[0]==='%%')push('%',s);
        else walk(args[m[1]?Number(m[1])-1:next++]??m[0],s,level+1);
        start=m.index+m[0].length;
      }
      literal(fmt.slice(start),s);
    }else if(v.keybind||v.selector||v.nbt||v.score){
      warn();literal(String(v.keybind??v.selector??v.nbt??v.score?.value??v.score?.name??''),s);
    }
    if(Array.isArray(v.extra)){
      for(const child of v.extra){
        if(!budget||nodes>=4096){warn();break}
        walk(child,s,level+1);
      }
    }else if(v.extra!=null)walk(v.extra,s,level+1);
    return s;
  }
  if(legacy&&typeof value==='string'&&/^\s*["\[{]/.test(value)){
    try{value=JSON.parse(value)}catch{/* Some editors write an unquoted literal. */}
  }
  walk(value,base,0);
  return runs;
}

function makeTextCompiler(variantFor,simplified,data,background=true){
  const dataVersion=data.dataVersion;
  const images=new Map(),variants=new Map(),widths=new Map();
  let canvas,ctx,pixels=0;
  // The wrap limit is NOT the bitmap size. Bound storage by visible text,
  // independently of line_width, world scale and the number of instances.
  const maxPixels=16*1024*1024;
  const imageKey=n=>JSON.stringify([n.text,background&&n.background,background&&n.default_background,n.text_opacity,n.shadow,n.alignment,n.line_width]);
  // Count distinct styles and strings, not placements. Dense collections use
  // a smaller sampling scale for every label, preserving their world sizes.
  let budget=1024*1024;
  if((data.textCount??data.entities?.length)>16){
    const keys=new Set();
    for(const e of data.entities)if(e.name==='minecraft:text_display'){
      keys.add(imageKey(e.nbt||{}));
      if(keys.size>=65536)break;
    }
    const count=keys.size>=65536?(data.textCount||data.entities.length):keys.size;
    if(count)budget=Math.max(1,Math.floor((count>256?6*1024*1024:maxPixels)/count));
  }
  function texture(n){
    if(!canvas){
      canvas=typeof OffscreenCanvas!=='undefined'?new OffscreenCanvas(16,16):
        typeof document!=='undefined'?document.createElement('canvas'):null;
      ctx=canvas?.getContext('2d',{willReadFrequently:true});
    }
    if(!ctx){simplified.add('当前环境不能生成文字纹理');return null}
    const runs=displayTextRuns(n.text,simplified,!dataVersion||dataVersion<4325);
    const lines=[{w:0,letters:[]}],wrap=n.line_width>0?Math.min(16384,n.line_width):200;
    const font=s=>(s.italic?'italic ':'')+(s.bold?'bold ':'')+'64px "Microsoft YaHei", Arial, sans-serif';
    let longest=0,line=lines[0];
    outer:for(const {str,style} of runs){
      const face=font(style);
      ctx.font=face;
      for(const ch of str.replace(/\r\n?/g,'\n')){
        const key=face+ch;
        let w=widths.get(key);
        if(w===undefined){
          w=ch==='\n'?0:Math.max(0,Math.round(ctx.measureText(ch).width/8*4)/4);
          if(widths.size<8192)widths.set(key,w);
        }
        if(ch==='\n'||line.w&&line.w+w>wrap){
          if(lines.length>=256){simplified.add('部分超长文字仅显示前 256 行');break outer}
          lines.push(line={w:0,letters:[]});
          if(ch==='\n')continue;
        }
        line.letters.push({x:line.w,w,ch,face,style});
        line.w+=w;longest=Math.max(longest,line.w);
      }
    }
    if(!longest)return null;
    const width=Math.ceil(longest)+2,height=10*lines.length+1;
    const factor=Math.min(8,1024/width,1024/height,Math.sqrt(budget/(width*height)));
    const w=Math.max(1,Math.min(budget,Math.floor(width*factor)));
    const h=Math.max(1,Math.min(Math.floor(budget/w),Math.floor(height*factor)));
    if(factor<1)simplified.add('文字较多或内容过长，已降低文字纹理分辨率');
    if(pixels+w*h>maxPixels){
      simplified.add('文字纹理超过内存预算，部分文字未显示');return null;
    }
    pixels+=w*h;
    if(canvas.width!==w)canvas.width=w;
    if(canvas.height!==h)canvas.height=h;
    ctx.setTransform(w/width/8,0,0,h/height/8,0,0);
    ctx.clearRect(0,0,width*8,height*8);
    ctx.textBaseline='middle';
    const opacity=(n.text_opacity??255)&255;
    ctx.globalAlpha=opacity/255;
    for(let y=0;y<lines.length;y++){
      const {w:advance,letters}=lines[y];
      const x0=n.alignment==='left'?1:n.alignment==='right'?width-1-advance:(width-advance)/2;
      for(let shadow=n.shadow?1:0;shadow>=0;shadow--){
        for(const a of letters){
          const s=a.style,x=(x0+a.x+shadow)*8,v=(y*10+5+shadow)*8;
          ctx.font=a.face;
          if(shadow){
            const c=parseInt(s.color.slice(1),16);
            ctx.fillStyle='#'+((c>>2)&0x3f3f3f).toString(16).padStart(6,'0');
          }else ctx.fillStyle=s.color;
          ctx.fillText(a.ch,x,v);
          if(s.underlined)ctx.fillRect(x,v+30,8*a.w,6);
          if(s.strikethrough)ctx.fillRect(x,v,8*a.w,6);
        }
      }
    }
    // NBT stores signed ARGB and signed opacity bytes. Composite the two
    // layers ourselves to keep even alpha=1 backgrounds in straight RGBA.
    const rgba=ctx.getImageData(0,0,w,h).data;
    const bg=background?(n.default_background?0x40000000:n.background??0x40000000)>>>0:0;
    const ba=(bg>>>24)/255,r=(bg>>16)&255,g=(bg>>8)&255,b=bg&255;
    if(ba)for(let i=0;i<rgba.length;i+=4){
      const t=rgba[i+3],a=(255-t)*ba,sum=t+a;
      rgba[i]=(rgba[i]*t+r*a)/sum;rgba[i+1]=(rgba[i+1]*t+g*a)/sum;
      rgba[i+2]=(rgba[i+2]*t+b*a)/sum;rgba[i+3]=sum;
    }
    return {width,height,t:{w,h,rgba,blend:true}};
  }
  return function compile(e){
    const n=e.nbt||{};
    const key=imageKey(n);
    if(!images.has(key)){
      const item=texture(n);if(item)item.index=images.size;
      images.set(key,item);
    }
    const image=images.get(key);
    if(!image)return null;
    const signature=JSON.stringify([image.index,n.transformation,n.Rotation,n.billboard,n.see_through]);
    if(variants.has(signature))return variants.get(signature);
    const transform=displayTransform({x:0,y:0,z:0,nbt:{transformation:n.transformation}});
    if(!transform){simplified.add('部分文字展示实体的变换无效，已跳过');return null}
    const {x,y,z,m}=transform;
    const o=displayVector(m,[-image.width/80,-1/40,0]).map((v,i)=>v+[x,y,z][i]);
    const a=displayVector(m,[image.width/40,0,0]),b=displayVector(m,[0,image.height/40,0]);
    const normal=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    const len=Math.hypot(...normal);
    if(!len)return null;
    const mode=n.billboard||'fixed',yaw=Number(n.Rotation?.[0])||0,pitch=Number(n.Rotation?.[1])||0;
    const f={o,a,b,n:normal.map(v=>v/len),u:0,v:1,du:1,dv:0,eu:0,ev:-1,
      t:image.t,tint:[1,1,1],light:1,mask:0,ao:false,shading:null,seeThrough:!!n.see_through,
      textDisplay:{mode,yaw,pitch}};
    const v=variantFor({faces:[f]},0);
    v.textDisplay=true;
    variants.set(signature,v);
    return v;
  };
}

// Consecutive, closely spaced camera-facing duplicates can otherwise require
// thousands of full-screen transparent passes. Preserve the original count,
// and only combine runs on a single Y level so a cut cannot split a run.
function compactTextBatch(batch,kinds){
  const {xyz,ids,bits,used}=batch;
  let dst=0,radius=0;
  for(let i=0;i<used;){
    const id=ids[i],kind=kinds[id],f=kind.faces[0],p=i*3,q=dst*3;
    let end=i+1,out=id;
    if(kind.textDisplay){
      const {o,a,b}=f;
      radius=Math.max(radius,Math.hypot(...o)+Math.hypot(...a)+Math.hypot(...b));
      if(f.textDisplay.mode==='center'&&a[0]>0&&b[1]>0&&!a[1]&&!a[2]&&!b[0]&&!b[2]&&
         i+32<=used&&ids[end]===id&&xyz[p+4]===xyz[p+1]){
        const x=xyz[p],z=xyz[p+2],dx=xyz[p+3]-x,dz=xyz[p+5]-z;
        const step=Math.hypot(dx,dz);
        if(step<=Math.min(a[0],b[1])*.02){
          while(end<used&&ids[end]===id&&xyz[end*3+1]===xyz[p+1]&&
            step*(end-i)<=Math.min(a[0],b[1])*.75&&
            Math.abs(xyz[end*3]-x-dx*(end-i))<1e-7&&Math.abs(xyz[end*3+2]-z-dz*(end-i))<1e-7)end++;
          if(end-i>=32){
            const delta=[xyz[(end-1)*3]-x,0,xyz[(end-1)*3+2]-z];
            const merged={...f,t:{...f.t},textRun:{count:end-i,delta}};
            out=kinds.length;
            kinds.push({id:out,faces:[merged],ao:0,textDisplay:true});
          }else end=i+1;
        }
      }
    }
    for(let k=0;k<3;k++)xyz[q+k]=(xyz[p+k]+xyz[(end-1)*3+k])*.5;
    ids[dst]=out;
    if(bits)bits[dst]=bits[i];
    dst++;i=end;
  }
  batch.used=dst;
  return {removed:used-dst,radius:radius*2};
}

// Traverse a translated run in texture space. A single texel can span many
// layers: combine the entire span with 1 - (1 - alpha)^n in one operation.
// The result is a bounded sprite, with the midpoint depth for the whole run.
function textRunTexture(t,count,u,v,preview){
  const tw=t.w,th=t.h,src=t.rgba;
  const scale=preview?1:Math.max(1,Math.min(8,640/Math.max(tw,th)));
  const w=Math.ceil(tw*scale),h=Math.ceil(th*scale),rgba=new Uint8ClampedArray(4*w*h);
  const du=u*tw/(count-1),dv=v*th/(count-1),faint=new Float64Array(count+1);
  for(let j=1;j<=count;j++)faint[j]=1-(254/255)**j;
  for(let y=0,i=0;y<h;y++){
    const y0=(((y+.5)/h-.5)*(1+Math.abs(v))+.5-v*.5)*th;
    let start=0,stop=count;
    if(dv>0){start=Math.max(start,Math.ceil(-y0/dv));stop=Math.min(stop,Math.ceil((th-y0)/dv))}
    else if(dv<0){start=Math.max(start,Math.floor((th-y0)/dv)+1);stop=Math.min(stop,Math.floor(-y0/dv)+1)}
    for(let x=0;x<w;x++,i+=4){
      const x0=(((x+.5)/w-.5)*(1+Math.abs(u))+.5-u*.5)*tw;
      let lo=start,hi=stop;
      if(du>0){lo=Math.max(lo,Math.ceil(-x0/du));hi=Math.min(hi,Math.ceil((tw-x0)/du))}
      else if(du<0){lo=Math.max(lo,Math.floor((tw-x0)/du)+1);hi=Math.min(hi,Math.floor(-x0/du)+1)}
      let a=0,r=0,g=0,b=0;
      while(lo<hi&&a<.99999){
        const tx=Math.max(0,Math.min(tw-1,Math.floor(x0+du*lo)));
        const ty=Math.max(0,Math.min(th-1,Math.floor(y0+dv*lo)));
        const ex=du>0?Math.ceil((tx+1-x0)/du):du<0?Math.floor((tx-x0)/du)+1:hi;
        const ey=dv>0?Math.ceil((ty+1-y0)/dv):dv<0?Math.floor((ty-y0)/dv)+1:hi;
        const end=Math.max(lo+1,Math.min(hi,ex,ey)),n=end-lo,j=(ty*tw+tx)*4,c=src[j+3];
        if(c){
          const k=(1-a)*(c===255?1:c===1?faint[n]:1-(1-c/255)**n);
          r+=src[j]*k;g+=src[j+1]*k;b+=src[j+2]*k;a+=k;
        }
        lo=end;
      }
      if(a){rgba[i]=r/a;rgba[i+1]=g/a;rgba[i+2]=b/a;rgba[i+3]=a*255}
    }
  }
  return {rgba,w,h,blend:true};
}
const textOrientations=new WeakMap();
function orientTextFace(f,angle,pitchAngle,preview=false){
  const {mode,yaw,pitch}=f.textDisplay||{mode:'center'};
  const old=textOrientations.get(f);
  if(old&&old.angle===angle&&old.pitch===pitchAngle&&old.preview===preview)return old.face;
  const y=-(mode==='vertical'||mode==='center'?180-angle:yaw)*Math.PI/180;
  const x=(mode==='horizontal'||mode==='center'?-pitchAngle:pitch)*Math.PI/180;
  const cy=Math.cos(y),sy=Math.sin(y),cx=Math.cos(x),sx=Math.sin(x);
  const rot=[cy,sy*sx,sy*cx,0,cx,-sx,-sy,cy*sx,cy*cx];
  let {o,a,b,t}=f;
  if(f.textRun){
    const {count,delta:[dx,,dz]}=f.textRun;
    const sign=(sy*dx+cy*dz)*cx>=0?1:-1;
    const u=sign*(cy*dx-sy*dz)/a[0],v=-sign*sx*(sy*dx+cy*dz)/b[1];
    t=textRunTexture(t,count,u,v,preview);
    o=[o[0]-Math.abs(u)*a[0]*.5,o[1]-Math.abs(v)*b[1]*.5,o[2]];
    a=[a[0]*(1+Math.abs(u)),0,0];b=[0,b[1]*(1+Math.abs(v)),0];
  }
  const face={...f,t,o:displayVector(rot,o),a:displayVector(rot,a),b:displayVector(rot,b),n:displayVector(rot,f.n)};
  // The game also draws the back of a label. Reverse the winding and UV on
  // that side together so a fixed label stays fixed when the camera orbits.
  if(!f.billboard&&(mode!=='center'||f.n[2]<0)){
    const theta=angle*Math.PI/180,phi=pitchAngle*Math.PI/180,[i,j,k]=face.n;
    if(j*Math.sin(phi)-(i*Math.sin(theta)+k*Math.cos(theta))*Math.cos(phi)<0){
      face.o=face.o.map((v,l)=>v+face.a[l]);face.a=face.a.map(v=>-v);
      face.n=face.n.map(v=>-v);face.u=1;face.du=-1;
    }
  }
  textOrientations.set(f,{angle,pitch:pitchAngle,preview,face});
  return face;
}
