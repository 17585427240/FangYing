'use strict';
// Run offline with the existing test canvas. The optional sample path is
// local only. Generated fixtures cover both text encodings without downloads.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {outputDir,library}=require('./paths.cjs');
const {opts}=require('./engine162.cjs');
const {createCanvas}=require(require.resolve('@napi-rs/canvas',{paths:[__dirname,path.dirname(process.execPath)]}));
globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
const out=outputDir('v165');
function fixture(legacy=false,empty=false,mixed=false){
  const cat=Buffer.concat,byte=n=>Buffer.from([n]);
  function num(method,size,n){const b=Buffer.alloc(size);b[method](n);return b}
  const int=n=>num('writeInt32BE',4,n),double=n=>num('writeDoubleBE',8,n),float=n=>num('writeFloatBE',4,n);
  const str=s=>{const b=Buffer.from(s);return cat([num('writeUInt16BE',2,b.length),b])};
  const tag=(type,key,body)=>cat([byte(type),str(key),body]);
  const body=(...parts)=>cat([...parts,byte(0)]);
  const compound=(key,...parts)=>tag(10,key,body(...parts));
  const list=(key,type,values)=>tag(9,key,cat([byte(type),int(values.length),...values]));
  const text=(k,v)=>tag(8,k,str(v)),i32=(k,v)=>tag(3,k,int(v)),i8=(k,v)=>tag(1,k,byte(v));
  const xyz=(x,y,z)=>[i32('x',x),i32('y',y),i32('z',z)];
  const entity=(id,pos,...parts)=>body(text('id','minecraft:'+id),list('Pos',6,pos.map(double)),...parts);
  const vec=(k,values)=>list(k,5,values.map(float));
  const transform=(s,tilt=0)=>compound('transformation',vec('scale',[s,s,1]),
    vec('left_rotation',[0,0,Math.sin(tilt/2),Math.cos(tilt/2)]),vec('translation',[0,0,0]));
  const title=legacy?text('text',JSON.stringify({text:'方映 ',color:'#70f0bc',bold:true,extra:[
    {text:'文字展示',color:'white'},{text:'\nText Display',color:'#ffca70',bold:false}]})):
    compound('text',text('text','方映 '),text('color','#70f0bc'),i8('bold',1),
      list('extra',10,[body(text('text','文字展示'),text('color','white')),
        body(text('text','\nText Display'),text('color','#ffca70'),i8('bold',0))]),
      compound('click_event',text('action','run_command'),text('command','ignored')));
  const header=entity('text_display',[6,3.65,3],text('billboard','center'),i8('shadow',1),i8('text_opacity',-1),
    i32('background',0xcf102539|0),i32('line_width',300),title,transform(5.6));
  const left=entity('text_display',[9,1.45,2.3],text('billboard','vertical'),text('alignment','left'),i8('shadow',1),
    i32('background',0xa11d314e|0),legacy?text('text','"§b北门"'):compound('text',text('text','北门'),text('color','aqua')),transform(4,.18));
  const right=entity('text_display',[3,1.45,2.3],text('billboard','fixed'),vec('Rotation',[180,0]),text('alignment','right'),
    i32('background',0xa1392735|0),i8('text_opacity',-20),i8('see_through',1),transform(4,-.18),
    legacy?text('text','{"text":"南门","color":"gold","underlined":true}'):
      compound('text',text('text','南门'),text('color','gold'),i8('underlined',1)));
  const entities=empty?[header]:[header,left,right,entity('armor_stand',[6,1,2],i8('ShowArms',1),vec('Rotation',[180,0]))];
  if(mixed)entities.push(entity('block_display',[4,1,3],compound('block_state',text('Name','minecraft:gold_block'))));
  const palette=['air','deepslate_tiles','polished_deepslate','sea_lantern'].map(id=>body(text('Name','minecraft:'+id)));
  const words=[];
  for(let i=0;i<12*6*7;i+=32){
    let bits=0n;
    for(let j=0;j<32;j++){
      const k=i+j,x=k%12,z=Math.floor(k/12)%6,y=Math.floor(k/72);
      const post=(x===0||x===11)&&(z===0||z===5);
      const id=empty?0:y===0?(x===0||z===0||x===11||z===5?2:1):post&&y<=2?y===2?3:1:0;
      bits|=BigInt(id)<<(BigInt(j)*2n);
    }
    words.push(num('writeBigUInt64BE',8,bits));
  }
  const root=compound('',i32('Version',legacy?6:7),i32('MinecraftDataVersion',legacy?3465:4325),
    compound('Metadata',text('Name','方映 · 文字展示'),compound('EnclosingSize',...xyz(12,7,6))),
    compound('Regions',compound('文字',compound('Position',...xyz(0,0,0)),compound('Size',...xyz(12,7,6)),
      list('BlockStatePalette',10,palette),tag(12,'BlockStates',cat([int(words.length),...words])),
      list('Entities',10,entities),list('TileEntities',10,[]))));
  return zlib.gzipSync(root);
}

const own=(name)=>path.join(out,name);
function makePreview(scene,angle=0,pitch=14){
  const cv=createCanvas(1060,650);
  const g=cv.getContext('2d');
  paintView(g,scene,{...opts,pitch},angle,0,1060,650,1,0);
  const {data}=g.getImageData(0,0,cv.width,cv.height);
  let mint=0,gold=0,alpha=0;
  for(let i=0;i<data.length;i+=4){
    if(data[i]<160&&data[i+1]>205&&data[i+2]>150)mint++;
    if(data[i]>220&&data[i+1]>130&&data[i+2]<140)gold++;
    if(data[i+3]>0&&data[i+3]<255)alpha++;
  }
  assert(mint>1000&&gold>1000&&alpha>1000,JSON.stringify({mint,gold,alpha}));
  g.globalCompositeOperation='destination-over';g.fillStyle='#0e141c';g.fillRect(0,0,cv.width,cv.height);
  return cv.toBuffer('image/png');
}
// Block seams at exactly coplanar edges can use a different tie order in
// tiled scenes. Isolate the label contribution without changing the framing.
function textCoverage(scene){
  function paint(){
    const cv=createCanvas(1060,650),g=cv.getContext('2d');
    paintView(g,scene,{...opts,pitch:14},0,0,cv.width,cv.height,1,0);
    const p=g.getImageData(0,0,cv.width,cv.height).data;
    return new Uint32Array(p.buffer,p.byteOffset,p.length/4);
  }
  const pixels=paint(),saved=new Map();
  for(const v of scene.kinds)if(v.textDisplay){
    const t=v.faces[0].t;
    if(!saved.has(t)){saved.set(t,t.rgba);t.rgba=new Uint8ClampedArray(t.rgba.length)}
  }
  const bare=paint();
  for(const [t,rgba] of saved)t.rgba=rgba;
  return {pixels,bare,mask:Uint8Array.from(pixels,(value,i)=>value!==bare[i])};
}
async function checkFixture(lib,legacy,empty){
  const name=empty?'仅文字':legacy?'旧版文字':'彩色文字';
  const raw=fixture(legacy,empty),expected=empty?1:3;
  fs.writeFileSync(own(name+'.litematic'),raw);
  let image,ref;
  for(const packed of [false,true]){
    const d=await readLitematic(new Blob([raw]),name,{trackFile:true,forcePacked:packed});
    assert.equal(d.textCount,expected);
    assert.equal(typeof d.entities[0].nbt.text,legacy?'string':'object');
    assert.equal(d.entities[0].nbt.text.click_event,undefined);
    assert.equal(d.entities[0].nbt.text_opacity,-1);
    const build=o=>packed?makeLargeScene(lib,d,o):makeScene(lib,d,o);
    const scene=build(opts);
    assert.equal(scene.entities,empty?1:4);
    assert.equal(scene.textCount,expected);
    assert.equal(scene.count,empty?0:80);
    assert.deepEqual(scene.skipped,[]);
    assert(!scene.simplified.some(s=>s.includes('文字')));
    const noText=build({...opts,textDisplays:false});
    assert.equal(noText.textCount,0);assert.equal(noText.entities,empty?0:1);
    assert.equal(noText.count,scene.count);
    const ink=build({...opts,textBackground:false});
    assert.equal(ink.textCount,expected);
    assert(ink.kinds.filter(v=>v.textDisplay).every(v=>v.faces[0].t.rgba[3]===0));
    assert.equal(scene.kinds.find(v=>v.textDisplay).faces[0].t.rgba[3],207);
    const only=build({...opts,entities:false,textDisplays:true});
    assert.equal(only.entities,expected);assert.equal(only.textCount,expected);
    assert.equal(build({...opts,cutAxis:'x',cutMode:'only',cut:6}).textCount,1);
    const cut=packed?build({...opts,cut:2}):sliceScene(scene,2);
    assert.equal(cut.textCount,expected-1);
    const png=makePreview(scene);
    const check=textCoverage(scene);
    if(!packed){image=png;ref=check;fs.writeFileSync(own(name+'.png'),image)}
    else{
      assert.equal(Buffer.compare(check.mask,ref.mask),0,'all text must cover the same pixels in the tiled renderer');
      if(empty)assert.equal(Buffer.compare(png,image),0,'text-only projection');
      for(let i=0;i<check.pixels.length;i++){
        if(check.bare[i]===ref.bare[i]&&check.pixels[i]!==ref.pixels[i])assert.fail('label color mismatch at pixel '+i);
      }
      scene.boundsOnly=true;scene.gpuOnly=true;
      const v=viewGeometry(scene,27,56,1);
      assert(v.right>v.left&&v.templates.blend);
    }
  }
  return image;
}
function checkComponents(lib){
  const warnings=new Set();
  const parts=displayTextRuns({text:'甲',bold:1,color:'gold',extra:[{'':'乙'},{text:'丙',italic:1},{translate:'name',
    fallback:' %2$s → %1$s %%',with:['东','西']}]},warnings,false);
  assert.equal(parts.map(p=>p.str).join(''),'甲乙丙 西 → 东 %');
  assert(parts[1].style.bold&&parts[2].style.italic&&parts[2].style.color==='#ffaa00');
  assert.equal(displayTextRuns('"引号"',warnings,false)[0].str,'"引号"');
  assert.equal(displayTextRuns('"引号"',warnings,true)[0].str,'引号');
  assert.equal(warnings.size,0);
  const {entityVariant}=makeScene(lib,{compilerOnly:true,dataVersion:4325},opts);
  const make=n=>entityVariant({name:'minecraft:text_display',x:0,y:0,z:0,nbt:{text:'ABCD',background:0,billboard:'center',...n}}).faces[0];
  const f=make({text_opacity:-128}),t=f.t;
  assert.equal(t.rgba[3],0);
  assert.equal(t.rgba.reduce((a,c,j)=>j%4===3?Math.max(c,a):a,0),128);
  assert.equal(make({default_background:1}).t.rgba[3],64);
  assert.equal(make({background:0x0100ffff}).t.rgba[3],1);
  assert(make({line_width:7}).t.h>t.h);
  for(const [yaw,pitch] of [[0,0],[95,20],[312,-23],[14,90],[220,-90]]){
    const q=orientTextFace(f,yaw,pitch),y=yaw*Math.PI/180,x=pitch*Math.PI/180;
    const dir=[-Math.sin(y)*Math.cos(x),Math.sin(x),-Math.cos(y)*Math.cos(x)];
    assert(Math.abs(dir.reduce((s,v,i)=>s+v*q.n[i],0)-1)<1e-8);
    assert(q.a[0]*-Math.cos(y)+q.a[2]*Math.sin(y)>0);
  }
  const fixed=make({billboard:'fixed',Rotation:[180,0]});
  assert.equal(orientTextFace(fixed,0,0).du,1);
  assert.equal(orientTextFace(fixed,180,0).du,-1);
  const plane=make({billboard:'horizontal',transformation:[1,0,0,3,0,1,0,4,0,0,1,5,0,0,0,1]});
  assert.equal(plane.o[2],5);
  assert(orientTextFace(plane,180,30).n[1]>.49);
  const vertical=make({billboard:'vertical'});
  assert.equal(orientTextFace(vertical,270,60).n[1],0);
  const screen=make({see_through:1});
  assert(screen.seeThrough);
  const fg=make({text:'红',background:0xffff0000,see_through:1});
  const values=new Uint8ClampedArray(4),depth=new Float32Array([5]);
  const q={f:fg,t:fg.t,x0:0,x1:1,y0:0,y1:1,ox:0,oy:0,ax:1,ay:0,bx:0,by:1,od:0,ad:0,bd:0};
  rasterize([{...q,f:{...fg,seeThrough:false}}],1,0,0,0,0,values,depth,1,1,1,true);
  assert.equal(values[3],0);
  rasterize([q],1,0,0,0,0,values,depth,1,1,1,true);
  assert.equal(values[3],255);
  assert.deepEqual(displaySummary(opts,{displayCount:8,textCount:1000}),{label:'展示总数（方块 / 文字）',value:'8 / 1,000'});
}

async function checkMixed(lib){
  const raw=fixture(false,false,true);
  fs.writeFileSync(own('混合实体.litematic'),raw);
  const d=await readLitematic(new Blob([raw]),'combined',{trackFile:true});
  assert(d.packed&&d.displayCount===1&&d.textCount===3);
  const build=o=>makeLargeScene(lib,d,{...opts,...o});
  const counts=s=>[s.count,s.displays,s.textCount,s.entities-s.textCount];
  assert.deepEqual(counts(build({})),[80,1,3,1]);
  assert.deepEqual(counts(build({textDisplays:false})),[80,1,0,1]);
  assert.deepEqual(counts(build({entities:false,textDisplays:true})),[80,1,3,0]);
  assert.deepEqual(counts(build({displays:false})),[80,0,3,1]);
  assert.deepEqual(counts(build({region:1})),[0,0,0,0]);
}
async function checkMany(lib){
  const d=await readLitematic(new Blob([fixture(false,true)]),'many',{trackFile:true});
  const e=d.entities[0];d.textCount=d.entityCount=1000;
  d.entities=Array.from({length:1000},(_,i)=>({...e,x:(i%40)*12,y:Math.floor(i/40)*2,
    nbt:{...e.nbt,text:{text:'第 '+(i+1)+' 号标签',color:'#55ffee'}}}));
  const scene=makeScene(lib,d,opts);
  assert.equal(scene.textCount,1000);
  assert.equal(scene.kinds.length,1000);
  const size=scene.kinds.reduce((s,v)=>s+v.faces[0].t.rgba.byteLength,0);
  assert(size<=24*1024*1024);
  for(const v of scene.kinds)assert(v.faces[0].t.rgba.some((val,i)=>i%4===3&&val===255));
  console.log('Distinct labels',scene.textCount,'bitmap bytes',size);
  d.entities=d.entities.map((_,i)=>({...e,x:16+i*.01,y:16,z:16-i*.01,nbt:{text:'A',billboard:'center',
    background:0x01ffffff,text_opacity:-1,line_width:100000,transformation:{scale:[200,200,1]}}}));
  checkStack(makeScene(lib,d,opts));
}
function checkStack(scene){
  assert.equal(scene.textCount,1000);assert.deepEqual(scene.skipped,[]);
  assert(scene.instances<=2);
  const f=scene.kinds.find(k=>k.faces[0].textRun)?.faces[0];
  assert.equal(f.textRun.count,1000);
  assert(f.t.w<160&&f.t.h<160);
  const v=orientTextFace(f,45,35),t=v.t,alpha=Math.round(255*(1-(254/255)**1000));
  assert.equal(t.rgba[(5*t.w+Math.floor(t.w/2))*4+3],alpha);
  assert(t.rgba.some((val,i)=>i%4===3&&val===255));
  assert.equal(orientTextFace(f,45,35,true).t.w,f.t.w);
  if(!scene.tiles){
    assert.equal(sliceScene(scene,16).textCount,1000);
    assert.equal(sliceScene(scene,15).textCount,0);
  }
}
async function main(){
  const lib=await openLibrary(library());
  checkComponents(lib);
  const modern=await checkFixture(lib,false,false);
  const old=await checkFixture(lib,true,false);
  assert.equal(Buffer.compare(old,modern),0,'equivalent legacy and NBT formatting');
  await checkFixture(lib,false,true);
  await checkMixed(lib);
  await checkMany(lib);
  if(process.argv[2]){
    for(const forcePacked of [false,true]){
      const file=await fs.openAsBlob(process.argv[2]);
      const d=await readLitematic(file,'local',{trackFile:true,forcePacked});
      checkStack(forcePacked?makeLargeScene(lib,d,opts):makeScene(lib,d,opts));
    }
    console.log('PASS 1000-layer local sample, small and tiled');
  }
  console.log('PASS text display, rich text, transforms, independent visibility, slices, transparency and bounded textures');
}
main().catch(e=>{console.error(e);process.exitCode=1});
