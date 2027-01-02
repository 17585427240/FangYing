'use strict';
// Prepare one finer level after the first finished image. Use the compressed
// mesh, not a second import. Yield to the active camera and abandon all
// scratch storage when this scene is replaced, parked or under pressure.
async function fineShell(regions,tiles,original,step,budget,task){
  const bytes=budget*1048576;
  if(!task.active||step<1||!budget||!tiles.length||original.length>524288)return;
  const base=makeOverview(regions,true,{step,bytes});
  if(!base)return;
  const runScratch={skipAO:true};
  let next=performance.now()+6;
  async function pause(){
    do{await new Promise(resolve=>setTimeout(resolve,task.painting?30:0))}while(task.active&&task.painting);
    next=performance.now()+6;
  }
  for(let i=0;i<tiles.length;i++){
    const tile=tiles[i];
    const batch=tileRuns(tile,runScratch);
    if(!batch?.pos)return;
    base.add(tile,batch);
    if(!(i&15)&&performance.now()>next){await pause();if(!task.active)return}
  }
  // Packed X/Z use 11 bits apiece, Y uses 10. Partition the finer mesh
  // horizontally, so camera zoom also reduces the number of submitted faces.
  const {w,h,d,grid}=base,layer=w*d;
  const tile=64,volume=tile*tile*h;
  const capacity=Math.min(13500000,Math.floor((bytes-grid.byteLength-volume*24-12582912)/16));
  if(capacity<1024)return;
  const temp=Array.from({length:6},()=>new Uint32Array(volume));
  const counts=new Uint32Array(6);
  // Reserve the address range but grow the actual face storage only as
  // occupied cells are found. Transfer a fixed-size view to WebGL.
  const growable=typeof ArrayBuffer.prototype.resize==='function'&&
    typeof ArrayBuffer.prototype.transferToFixedLength==='function';
  const storage=growable?new ArrayBuffer(Math.min(capacity*8,1048576),{maxByteLength:capacity*8}):
    new ArrayBuffer(capacity*8);
  let faces=new Uint32Array(storage,0,storage.byteLength/4);
  const sets=Array.from({length:6},()=>[]);
  const palette=new Uint32Array(original.length);
  for(let id=0;id<original.length;id++)if(original[id]?.length)palette[id]=draftColor(original[id]);
  let used=0;
  for(let Z=0;Z<d;Z+=tile)for(let X=0;X<w;X+=tile){
    const right=Math.min(X+tile,w),bottom=Math.min(Z+tile,d);
    let lo=h,hi=-1;
    counts.fill(0);
    for(let y=0;y<h;y++){
      let hit=false;
      for(let z=Z;z<bottom;z++){
        let at=y*layer+z*w+X,code=(y<<22)|(z<<11)|X;
        for(let x=X;x<right;x++,at++,code++){
          if(!grid[at])continue;
          hit=true;
          if(!x||!grid[at-1])temp[0][counts[0]++]=code;
          if(x===w-1||!grid[at+1])temp[1][counts[1]++]=code;
          if(!y||!grid[at-layer])temp[2][counts[2]++]=code;
          if(y===h-1||!grid[at+layer])temp[3][counts[3]++]=code;
          if(!z||!grid[at-w])temp[4][counts[4]++]=code;
          if(z===d-1||!grid[at+w])temp[5][counts[5]++]=code;
        }
      }
      if(hit){lo=Math.min(lo,y);hi=y}
    }
    for(let side=0;side<6;side++){
      const count=counts[side],array=temp[side];
      if(!count)continue;
      const required=used+count*2;
      if(required>capacity*2)return;
      if(required>faces.length){
        storage.resize(Math.min(capacity*8,Math.max(storage.byteLength*2,required*4)));
        faces=new Uint32Array(storage,0,storage.byteLength/4);
      }
      sets[side].push({at:used/2,count,x:(X+right)*.25-.5,y:(lo+hi+1)*.25-.5,z:(Z+bottom)*.25-.5,
        sx:(right-X)*.25,sy:(hi-lo+1)*.25,sz:(bottom-Z)*.25});
      for(let i=0;i<count;i++){
        const v=array[i],p=(v&2047)+(v>>>22)*layer+(v>>>11&2047)*w;
        faces[used++]=v;faces[used++]=palette[(grid[p]&0xffffff)-1];
      }
    }
    if(performance.now()>next){await pause();if(!task.active)return}
  }
  if(!used)return null;
  const result=growable?new Uint32Array(storage.transferToFixedLength(used*4)):
    used===faces.length?faces:faces.slice(0,used);
  return {faces:result,sets,step};
}
