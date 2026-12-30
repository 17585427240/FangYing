'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const fixtures=require('./fixtures155.cjs');
process.chdir(__dirname);
for(const name of ['nbt','model','special','scene','voxel','display','displayRay','large','tiles','render'])
  vm.runInThisContext(fs.readFileSync(name+'.js','utf8'),{filename:name+'.js'});
const opts={entities:true,displays:true,signal:true,ao:true,light:1,cut:null,region:-1,dual:false,zoom:1,pan:[[0,0],[0,0]],pitch:0};
const eq=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<tol,a+' vs '+b);
const point=(a,b)=>a.forEach((v,i)=>eq(v,b[i]));
function pixel(scene,angle,pitch=0){
  const p=projectScene(scene,{...opts,pitch},angle,1,1,0),rgba=new Uint8ClampedArray(4);
  paintRows(p,rgba,new Float32Array([-Infinity]),1,1,0,1);return [...rgba];
}
async function run(){
  const lib=await openLibrary(fs.readFileSync('library.gz').toString('base64'));
  const real=await readLitematic(fs.readFileSync('D:/QQ文件/blockscope-stress-max.litematic'));
  assert.deepEqual([real.volume,real.totalBlocks,real.blocks.length,real.displayCount,real.entities.length],[5120,260,260,120000,120000]);
  assert.ok(real.stats.displayMaterials.length===10&&real.stats.displayMaterials.every(o=>o.n===12000&&o.display));
  assert.equal(real.stats.materials.length,1);
  const s=makeLargeScene(lib,real,opts),{nodes,words,texels}=s.stack;
  assert.equal(s.stackCount,120000);assert.equal(s.displays,120000);assert.equal(s.faceCount,720806);
  assert.ok(!s.proxy.stack&&s.proxy.draft.instances<s.instances);
  const material=new Map();
  for(const rev of [0,1]){
    let visits=0,leaves=0;
    for(let n=1;n;){
      assert.ok(++visits<240000&&n*8<nodes.length);
      const j=8*n,m=words[j+3]>>>20;
      if(!m){n=n*2+rev;continue}
      const idx=rev?119999-leaves:leaves,e=real.entities[idx],p=[e.x,e.y,e.z];
      for(let k=0;k<3;k++){
        const low=p[k]-s.mid[k],high=low+e.nbt.transformation.scale[k];
        assert.equal(nodes[j+k],Math.fround(low));
        assert.equal(nodes[j+k+4],Math.fround(high));
      }
      const name=e.nbt.block_state.Name;
      if(!material.has(m)){
        const texture=lib.atlas.get('block/'+name.slice(10));
        const raw=new Uint8Array(texels.buffer,(m-1)*288*4,1024);
        assert.deepEqual([...raw],[...texture.rgba]);material.set(m,name);
      }
      assert.equal(material.get(m),name);leaves++;n=words[j+(rev?7:3)]&1048575;
    }
    assert.equal(visits,239999);assert.equal(leaves,120000);
  }
  assert.equal(material.size,10);
  assert.deepEqual(pixel(s,0),[111,55,156,255]);assert.deepEqual(pixel(s,180),[212,111,144,255]);
  const hidden=makeLargeScene(lib,real,{...opts,displays:false});
  assert.equal(hidden.count,260);assert.equal(hidden.displays,0);assert.equal(hidden.faceCount,806);
  assert.deepEqual(pixel(hidden,0),[0,0,0,0]);
  for(const item of real.stats.displayMaterials){
    const part=makeLargeScene(lib,real,{...opts,displayType:item.b.name});
    assert.equal(part.displays,item.n);assert.equal(part.stack.count,item.n);assert.equal(part.count,260);
    const rgb=lib.atlas.get('block/'+item.b.name.slice(10)).rgba;
    const center=pixel(part,0);
    for(let k=0;k<3;k++)eq(center[k],.875*rgb[k],.51);
    assert.equal(center[3],255);
  }
  console.log('PASS every leaf, original transforms and textures, both tree orders, 10 isolated colors, masks');
  const test=await readLitematic(fs.readFileSync(fixtures.transforms));
  assert.equal(test.displayCount,6);assert.equal(test.blocks.length,0);
  assert.equal(test.entities[1].nbt.block_state.Properties.facing,'south');
  const transformed=test.entities.map(displayTransform);
  const transformedPoint=(i,p)=>{const {x,y,z,m}=transformed[i];return displayVector(m,p).map((n,k)=>n+[x,y,z][k])};
  point(transformedPoint(0,[1,1,1]),[99,43,-19]);
  point(transformedPoint(1,[1,1,1]),[102,42,-19]);
  point(transformedPoint(2,[1,1,1]),[104,41.5,-19]);
  point(transformedPoint(3,[1,1,1]),[105,42,-18]);
  point(transformedPoint(4,[1,1,1]),[106,42,-21]);
  const compiled=makeLargeScene(lib,test,opts);
  assert.equal(compiled.displays,6);assert.equal(makeLargeScene(lib,test,{...opts,region:1}).displays,1);
  assert.equal(makeLargeScene(lib,test,{...opts,cut:40}).displays,5);
  const mirror=compiled.kinds[3].faces.find(f=>f.n[0]===1);
  assert.ok(mirror);eq(mirror.o[0],0);
  const axial=displayTransform({x:1,y:2,z:3,nbt:{transformation:{left_rotation:{axis:[0,0,1],angle:Math.PI/2}}}});
  point(displayVector(axial.m,[1,0,0]),[0,1,0]);
  const degenerate=await readLitematic(fs.readFileSync(fixtures.bad));
  const partial=makeLargeScene(lib,degenerate,opts);
  assert.equal(partial.displays,1);assert.equal(partial.skipped.length,1);
  console.log('PASS affine matrix, quaternion, axis/angle, mirrored scale, wrappers, state properties, negative region, cut, invalid transforms');
}
run().catch(e=>{console.error(e);process.exitCode=1});
