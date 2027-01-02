'use strict';
// GPU page format, shared with readPiece() in quality.wgsl. All fields
// are lossless u32s. The first two words hold the count and palette offset.
// A zero offset means triples, 0xffffffff means pairs with zero AO.
//
// Grouping 128 consecutive runs matches one culling workgroup. The group
// stores a base key, then key deltas and indices into (model, AO) pairs.
// If both fields fit, one word suffices. Otherwise two runs use three words.
// Positions, run lengths and anchor references are preserved bit for bit.
function makePieceEncoder(capacity){
  const GROUP=128, MAX_CODES=65536;
  let table,palette,words;
  const codes=new Uint16Array(GROUP);
  function encode(input,n){
    if(n<1||n>capacity||n*3+2>input.length)throw RangeError('无效的渲染分块长度');
    input[0]=n;input[1]=0;
    const end=2+3*n;
    // Small pages cost more to index than they save. For a very diverse
    // palette it can still be useful to omit a uniformly zero AO column.
    function simple(){
      for(let i=4;i<end;i+=3)if(input[i])return input.subarray(0,end);
      input[1]=0xffffffff;
      for(let i=2,j=2;i<end;i+=3){
        input[j++]=input[i];input[j++]=input[i+1];
      }
      return input.subarray(0,2+2*n);
    }
    if(n<64)return simple();
    if(!table){
      table=new Uint32Array(MAX_CODES*2);
      palette=new Uint32Array(MAX_CODES*2);
    }else table.fill(0);
    const groups=Math.ceil(n/GROUP);
    // The scratch space is reused immediately after queue.writeBuffer.
    // The GPU never needs an expanded copy of a compressed page.
    const required=2+groups*2+Math.ceil(n*1.5)+Math.min(MAX_CODES,n)*2;
    if(!words||words.length<required)words=new Uint32Array(Math.min(2+3*capacity,Math.max(required,words?.length*2||0)));
    let dest=2+groups*2,used=0;
    words[0]=n;
    for(let start=0,g=2;start<n;start+=GROUP,g+=2){
      const len=Math.min(GROUP,n-start),at=2+start*3;
      let low=0xffffffff,high=0,largest=0;
      for(let i=0,j=at;i<len;i++,j+=3){
        const key=input[j],model=input[j+1],ao=input[j+2];
        low=Math.min(low,key);high=Math.max(high,key);
        let hash=Math.imul(model,0x9e3779b1)^Math.imul(ao,0x85ebca6b);
        let slot=(hash^(hash>>>16))&131071,id=table[slot]-1,probes=0;
        while(id>=0&&(palette[id*2]!==model||palette[id*2+1]!==ao)){
          // A crafted palette must not cause an unbounded linear scan.
          if(++probes>48)return simple();
          slot=(slot+1)&131071;id=table[slot]-1;
        }
        if(id<0){
          if(used===MAX_CODES)return simple();
          id=used++;table[slot]=used;
          palette[id*2]=model;palette[id*2+1]=ao;
        }
        codes[i]=id;
        largest=Math.max(largest,id);
      }
      const bits=32-Math.clz32(high-low);
      // An offset uses 24 bits. The per-page run limit keeps it in range.
      if(dest>=0x1000000||dest+len+2*used>=end)return simple();
      if(bits<32&&bits<=Math.clz32(largest)){
        words[g]=dest|(bits<<24);words[g+1]=low;
        for(let i=0,j=at;i<len;i++,j+=3)words[dest++]=(input[j]-low)|(codes[i]<<bits);
      }else{
        words[g]=dest|0x20000000;words[g+1]=dest+len;
        for(let i=0,j=at;i<len;i++,j+=3)words[dest++]=input[j];
        for(let i=0;i<len;i+=2)words[dest++]=codes[i]|((i+1<len?codes[i+1]:0)<<16);
      }
    }
    if(dest+2*used>=end)return simple();
    words[1]=dest;
    words.set(palette.subarray(0,2*used),dest);
    return words.subarray(0,dest+2*used);
  }
  return encode;
}

// Work on a bounded strip of the original sample grid. Only the number of
// rows in flight changes. Keep room for both the output and its mapped copy,
// the focus-depth samples, and a single indirect instance stream.
function gpuStripPlan(device,model,mat,opts,w,top,ss,scene){
  const MiB=1048576,limit=device.limits.maxStorageBufferBindingSize;
  const plain=!mat.grid&&!model.dense&&!model.stack&&!mat.blend;
  const budget=Math.min(128,opts.boost?.targets||64)*MiB;
  const fixed=mat.grid?0:model.maxFaces*8;
  const available=Math.max(2*MiB,budget-fixed-65536);
  const layers=mat.blend?Math.min(limit,Math.floor(available*.48)):16;
  // A conservative nine bytes per output pixel covers two RGBA buffers
  // and both focus buffers, including row alignment for narrow strips.
  const bytesPerRow=w*((mat.grid?0:plain?8:12)*ss*ss+9)+64;
  const pixels=Math.min((opts.boost?.samples||4)*MiB,Math.floor(limit/4),
    scene.displayMode==='facing'?MiB:scene.displayMode==='overlap'?2*MiB:scene.gridCount?(opts.boost?.gpu>=4096?4:2)*MiB:Infinity);
  const rows=Math.max(1,Math.floor(Math.min(top,device.limits.maxTextureDimension2D/ss,
    pixels/(w*ss*ss),(available-layers)/bytesPerRow)));
  return {rows,plain,floor:0,used:0,limit:Math.floor(layers/16)};
}

// The same immutable page backs both the WebGPU upload window and the
// CPU paths (bounds, near LOD, CPU rendering). Only expand the requested
// tile. A non-integral entity mesh is never converted into voxel positions.
function readRunTile(ref,scratch){
  const {data,start,n,used}=ref,palette=data[1];
  // The optional workspace is private to one traversal. A translucent
  // merge retaining multiple tiles requests independent storage instead.
  function vector(name,Type){
    if(!scratch)return new Type(n);
    let array=scratch[name];
    if(!array||array.length<n)array=scratch[name]=new Type(Math.max(32768,n));
    return array.subarray(0,n);
  }
  const pos=vector('pos',Uint16Array);
  const ids=ref.narrow?vector('ids16',Uint16Array):vector('ids32',Uint32Array);
  const ao=ref.ao&&!scratch?.skipAO?vector('ao',Uint32Array):null;
  const lengths=ref.span?vector('lengths',Uint8Array):null;
  for(let i=0;i<n;i++){
    const id=i+start;
    let key,k;
    if(!palette){
      k=2+id*3;
      key=data[k++];
    }else if(palette===0xffffffff){
      k=2+id*2;
      key=data[k++];
    }else{
      const g=2+((id>>>7)<<1),head=data[g],bits=head>>>24,aux=data[g+1],lane=id&127;
      const word=data[(head&0xffffff)+lane];
      let code;
      if(bits===32){
        key=word;
        code=(data[aux+(lane>>>1)]>>>((lane&1)*16))&65535;
      }else{
        key=aux+(word&((1<<bits)-1));
        code=word>>>bits;
      }
      k=palette+2*code;
    }
    pos[i]=key&32767;
    if(lengths)lengths[i]=((key>>>15)&31)+1;
    ids[i]=data[k];
    if(ao)ao[i]=palette===0xffffffff?0:data[k+1];
  }
  return {pos,ids,ao,lengths,used};
}

// Each page can address the same GPU storage buffer with disjoint aligned
// subranges. Submit the preceding draws before overwriting the window.
function gpuPageLayout(pieces,anchors,alignment){
  const align=size=>Math.ceil(size/alignment)*alignment;
  const split=align(pieces.byteLength);
  return {pieces,anchors,split,size:split+align(anchors.byteLength)};
}
