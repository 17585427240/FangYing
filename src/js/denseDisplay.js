'use strict';
// The saved origin determines selection. Bounding, shading and projection use
// the translated corner. Keep both in doubles until the scene centre is known.
function displaySelection(data,options,facing=false){
  const groups=[],states=[],box=sectionBox(options);
  for(const set of data.displaySets||[]){
    if(!!set.facing!==facing||options.region>=0&&set.region!==options.region)continue;
    const map=new Int32Array(set.palette.length).fill(-1);
    for(let k=0;k<set.palette.length;k++){
      const {name,props}=set.palette[k];
      if(options.displayType&&options.displayType!==name)continue;
      map[k]=states.length;
      states.push({name,props:props||{},x:0,y:0,z:0,region:set.region});
    }
    groups.push({set,map});
  }
  function visit(accept){
    for(const {set,map} of groups){
      const [x0,y0,z0]=set.pos;
      for(const {xyz,ids,delta,scale,spin,used} of set.pages){
        for(let i=0,j=0;i<used;i++,j+=3){
          const slot=map[ids[i]];
          if(slot<0)continue;
          let x=xyz[j]+x0,y=xyz[j+1]+y0,z=xyz[j+2]+z0;
          if(x<box.x0||x>=box.x1||y<box.y0||y>=box.y1||z<box.z0||z>=box.z1)continue;
          if(spin){
            if(accept(x,y,z,scale[j],scale[j+1],scale[j+2],slot,spin[2*i],spin[2*i+1],
              delta?delta[j]:0,delta?delta[j+1]:0,delta?delta[j+2]:0)===false)return false;
            continue;
          }
          if(delta){x+=delta[j];y+=delta[j+1];z+=delta[j+2]}
          if(accept(x,y,z,scale[j],scale[j+1],scale[j+2],slot)===false)return false;
        }
      }
    }
    return true;
  }
  return {states,visit};
}
function denseDisplay(selection,base){
  if(!selection.states.length||selection.states.length>8192)return null;
  const lo=[Infinity,Infinity,Infinity],hi=[-Infinity,-Infinity,-Infinity];
  const commonMin=hi.slice(),commonMax=lo.slice(),planes=new Map();
  let sheet=true,common=true,count=0,unitX=Infinity,unitY=Infinity;
  const possible=selection.visit((x,y,z,w,h,d)=>{
    count++;
    lo[0]=Math.min(lo[0],x);lo[1]=Math.min(lo[1],y);lo[2]=Math.min(lo[2],z);
    hi[0]=Math.max(hi[0],x+w);hi[1]=Math.max(hi[1],y+h);hi[2]=Math.max(hi[2],z+d);
    if(common){
      commonMin[0]=Math.max(commonMin[0],x);commonMin[1]=Math.max(commonMin[1],y);commonMin[2]=Math.max(commonMin[2],z);
      commonMax[0]=Math.min(commonMax[0],x+w);commonMax[1]=Math.min(commonMax[1],y+h);commonMax[2]=Math.min(commonMax[2],z+d);
      common=commonMin[0]<commonMax[0]&&commonMin[1]<commonMax[1]&&commonMin[2]<commonMax[2];
    }
    if(sheet){
      unitX=Math.min(unitX,w);unitY=Math.min(unitY,h);
      const item=planes.get(z);
      if(d>Math.min(w,h)*.25||item&&item.d!==d||!item&&planes.size>=32)sheet=false;
      else if(!item)planes.set(z,{z,d});
    }
    return common||sheet;
  });
  if(!count||!possible)return null;
  const info={lo,hi,count,selection,base,unitX,unitY};
  if(sheet){
    const result=compileSheet(info,planes);
    if(result)return {lo,hi,count,dense:result};
  }
  if(common&&count>=64&&typeof compileOverlap==='function'){
    const result=compileOverlap(info,commonMin,commonMax);
    if(result)return {lo,hi,count,dense:result};
  }
  return null;
}
// The interactive mesh and the full scene share the same bounds, even if
// every ordinary block has been hidden by a section or material filter.
function densePreviewBox(draft,lo,hi,faces){
  if(draft.overview)return;
  const w=hi[0]-lo[0],h=hi[1]-lo[1],d=hi[2]-lo[2];
  const models=displayFaces(faces,[w,0,0,0,h,0,0,0,d]);
  const ids=new Uint32Array([draft.kinds.length]);
  draft.kinds.push({faces:models});
  draft.batches.push({xyz:Float64Array.from(lo),ids,bits:new Uint32Array(1),used:1,lo:lo[1],hi:hi[1],entity:true});
  draft.instances++;draft.faceCount+=models.length;
}
function denseBoxModel(base){
  return base({name:'minecraft:stone',props:{},x:0,y:0,z:0,region:0}).faces;
}
function denseBounds(lo,hi,mid){
  return {low:lo.map((x,i)=>x-mid[i]),high:hi.map((x,i)=>x-mid[i])};
}
function densePixel(pixels,i,r,g,b,remain){
  const k=i*4,w=remain*pixels[k+3]/255,alpha=1-remain+w;
  if(!alpha)return;
  pixels[k]=(r+pixels[k]*w)/alpha;pixels[k+1]=(g+pixels[k+1]*w)/alpha;
  pixels[k+2]=(b+pixels[k+2]*w)/alpha;pixels[k+3]=alpha*255;
}
