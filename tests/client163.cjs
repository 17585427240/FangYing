'use strict';
// Local correctness tests. Generate a complete, tiny .litematic with no external samples.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const vm=require('node:vm'),zlib=require('node:zlib');
const {source,library,outputDir}=require('./paths.cjs');
const {opts}=require('./engine162.cjs');
const {createCanvas}=require(require.resolve('@napi-rs/canvas',{paths:[__dirname,path.dirname(process.execPath)]}));
globalThis.OffscreenCanvas=class {constructor(w,h){return createCanvas(w,h)}};
vm.runInThisContext(fs.readFileSync(source('parallel'),'utf8'),{filename:source('parallel')});

function smallFile(){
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
  const state=(id,p={})=>body(text('Name','minecraft:'+id),
    compound('Properties',...Object.entries(p).map(([k,v])=>text(k,v))));
  const palette=[state('air'),state('smooth_stone'),state('copper_slab',{type:'bottom',waterlogged:'false'}),
    state('oak_wall_sign',{facing:'north',waterlogged:'false'}),state('cyan_stained_glass'),state('stone_bricks')];
  const codes=[],tiles=[];
  for(let y=0;y<4;y++)for(let z=0;z<6;z++)for(let x=0;x<8;x++){
    let id=y===0?1:0;
    if(y===1&&z===0&&(x===2||x===3))id=2;
    if(z===4&&y>0&&x>0&&x<7)id=5;
    if(x===7&&z>1&&y>0)id=4;
    if(z===3&&y===2&&(x===2||x===3)){
      id=3;
      tiles.push(body(...xyz(x,y,z),compound('front_text',text('color','black'),
        list('messages',8,['方映',x===2?'投影':'预览','',''].map(str)))));
    }
    codes.push(id);
  }
  let bits=0n;
  for(let i=0;i<codes.length;i++)bits|=BigInt(codes[i])<<BigInt(3*i);
  const words=[];
  for(let i=0;i<codes.length*3;i+=64)words.push(num('writeBigUInt64BE',8,BigInt.asUintN(64,bits>>BigInt(i))));
  const entity=(id,pos,...parts)=>body(text('id','minecraft:'+id),list('Pos',6,pos.map(double)),...parts);
  const entities=[
    entity('armor_stand',[5,1,1.5],i8('ShowArms',1),list('Rotation',5,[155,0].map(float)),
      compound('Pose',list('LeftArm',5,[-45,0,15].map(float)))),
    entity('item_frame',[5.5,2.5,3.96875],i8('Facing',2),compound('Item',text('id','minecraft:diamond'),i32('count',1))),
    entity('glow_item_frame',[1.5,2.5,3.96875],text('facing','north'),i8('item_rotation',1),
      compound('item',text('id','minecraft:redstone_block'),i32('count',1)))
  ];
  const root=compound('',i32('Version',7),i32('MinecraftDataVersion',4325),
    compound('Metadata',text('Name','方映功能检查'),compound('EnclosingSize',...xyz(8,4,6))),
    compound('Regions',compound('场景',compound('Position',...xyz(0,0,0)),compound('Size',...xyz(8,4,6)),
      list('BlockStatePalette',10,palette),tag(12,'BlockStates',cat([int(words.length),...words])),
      list('Entities',10,entities),list('TileEntities',10,tiles))));
  return zlib.gzipSync(root);
}

async function main(){
  const lib=await openLibrary(library());
  const {base,specials,bake,missing,simplified}=makeScene(lib,{compilerOnly:true},opts);
  for(const [type,lo,hi] of [['bottom',0,.5],['top',.5,1],['double',0,1]]){
    const slab=base({name:'minecraft:copper_slab',props:{type,waterlogged:'false'}});
    const y=slab.faces.flatMap(f=>f.p.map(v=>v[1]));
    assert.equal(slab.name,'minecraft:copper_slab');
    assert.deepEqual([Math.min(...y),Math.max(...y)],[lo,hi]);
  }
  const props={facing:'north',waterlogged:'false'};
  const sign=(a,b='',color='black')=>base({name:'minecraft:oak_wall_sign',props,
    nbt:{front_text:{messages:[a,b,'',''],color}}});
  const single=sign('A'),double=sign('A','B');
  assert.equal(single,sign('A'));
  assert.equal(single.faces.length,sign('').faces.length+1);
  assert.equal(double.faces.at(-2),single.faces.at(-1));
  assert.notEqual(double.faces.at(-1).t,single.faces.at(-1).t);
  assert.notEqual(sign('A','','red').faces.at(-1).t,single.faces.at(-1).t);
  for(let i=0;i<=1024;i++)assert.equal(sign(String(i)).faces.length,single.faces.length);
  assert(![...simplified].some(t=>t.includes('贴图预算')));
  const normals=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
  for(const [facing,normal] of normals.entries()){
    const fs=specials.entity({name:'minecraft:item_frame',nbt:{Facing:facing,Item:{id:'minecraft:diamond',Count:1}}});
    assert(fs.length>1);
    assert(bake(fs.at(-1)).n.every((v,i)=>Math.abs(v-normal[i])<1e-5));
  }
  assert.deepEqual([...missing],[]);
  assert.deepEqual(specials.entity({name:'minecraft:armor_stand',nbt:{Invisible:1}}),[]);
  const distant={name:'minecraft:armor_stand',x:23500123.5,y:2.25,z:-20222333.25,region:0,nbt:{ShowArms:1}};
  const standalone={blocks:[],entities:[distant],regions:[{}]};
  const solo=makeScene(lib,standalone,opts);
  assert.deepEqual(solo.mid,[distant.x,distant.y,distant.z]);
  assert.deepEqual(sliceScene(solo,2).mid,solo.mid);
  assert.deepEqual(sliceScene(solo,2).simplified,solo.simplified);
  assert.equal(sliceScene(solo,1).entities,0);
  assert.equal(makeScene(lib,standalone,{...opts,entities:false}).instances,0);

  const raw=new Uint8Array([9,1,2,3,9]),lane={seen:new Set(),left:4096},transfer=[];
  const r={states:new DataView(raw.buffer,1,3),palette:[null],tileMap:new Map(),region:1};
  const q={r,y:0,layer:1},job={start:0,end:1,q,deps:[q]};
  const wire=meshInput(job,lane,transfer);
  assert.equal(wire[0].states.buffer.byteLength,3);
  const clone=structuredClone(wire,{transfer});
  assert.deepEqual([...new Uint8Array(clone[0].states.buffer)],[1,2,3]);
  assert.deepEqual([...raw],[9,1,2,3,9]);
  assert(meshInput(job,lane,[])[0].reuse);

  const content=smallFile();
  const data=await readLitematic(content,'client163.litematic');
  assert.equal(data.entities.length,3);
  assert.deepEqual(data.entities[0].nbt.Pose.LeftArm,[-45,0,15]);
  assert.equal(data.entities[1].nbt.Item.id,'minecraft:diamond');
  assert.equal(data.entities[2].nbt.item_rotation,1);
  assert.equal(data.blocks.filter(b=>b.nbt?.front_text).length,2);
  const scene=makeScene(lib,data,opts);
  assert.equal(scene.entities,3);
  assert.equal(scene.count,82);
  assert.deepEqual(scene.missing,[]);
  assert.deepEqual(scene.skipped,[]);
  const packed=await readLitematic(content,'client163.litematic',{forcePacked:true});
  const large=makeLargeScene(lib,packed,opts);
  assert.equal(large.entities,3);
  assert.equal(large.count,82);
  assert.equal(large.proxy.draft.instances,large.instances);
  assert.equal(large.proxy.draft.batches.reduce((n,b)=>n+b.used,0),large.instances);
  assert.equal(makeLargeScene(lib,packed,{...opts,entities:false}).entities,0);
  fs.writeFileSync(path.join(outputDir('v163'),'client163.litematic'),content);
  console.log('PASS client entities, camera origin, slice, signs, slabs, transfer ownership, NBT and packed preview');
}
main().catch(e=>{console.error(e);process.exitCode=1});
