/* Client worker only. Decode long, identical byte runs in highly repetitive
   gzip files without writing tens of gigabytes of identical output. The
   regular DecompressionStream path remains the default for other files. */
(()=>{
  'use strict';
  const MiB=1048576,history=32768;
  // Sampling only selects a decoder. Every compressed code and the gzip
  // trailer still have to be consumed before handing a model to the viewer.
  globalThis.fyRunCandidate=async function(input,first,size){
    if(size<4*MiB||first[0]!==31||first[1]!==139||first[2]!==8||first[3]!==0)return false;
    try{
      for(const ratio of [.5,.75,.25]){
        const a=Math.floor(size*ratio),b=a+16384;
        const sample=input instanceof Uint8Array?input.subarray(a,b):new Uint8Array(await input.slice(a,b).arrayBuffer());
        let n=0;
        for(let i=0;i<sample.length;){
          const start=i++;
          while(i<sample.length&&sample[i]===sample[start])i++;
          if(i-start>=96)n+=i-start;
        }
        if(n<12288)return false;
      }
      return true;
    }catch{return false}
  };
  // Standard gzip CRC-32. Precompute the effect of appending 2^k copies
  // of a byte. This is the ordinary CRC recurrence evaluated in batches.
  function checksum(){
    const table=new Uint32Array(256),powers=[],byByte=new Map();
    for(let i=0;i<256;i++){
      let v=i;
      for(let j=0;j<8;j++)v=(v>>>1)^((v&1)?0xedb88320:0);
      table[i]=v;
    }
    function apply(map,value){
      let result=0;
      while(value){
        const low=value&-value;
        result^=map[31-Math.clz32(low)];value^=low;
      }
      return result;
    }
    const zero=Uint32Array.from({length:32},(_,i)=>((1<<i)>>>8)^table[(1<<i)&255]);
    powers.push(zero);
    for(let i=1;i<26;i++){
      const prev=powers[i-1];powers.push(prev.map(v=>apply(prev,v)));
    }
    let crc=-1;
    return {
      raw(bytes){let c=crc;for(let i=0;i<bytes.length;i++)c=(c>>>8)^table[(c^bytes[i])&255];crc=c},
      run(value,n){
        let add=byByte.get(value);
        if(!add){
          add=[table[value]];
          for(let i=1;i<powers.length;i++)add[i]=apply(powers[i-1],add[i-1])^add[i-1];
          byByte.set(value,add);
        }
        for(let i=0;n;n>>>=1,i++)if(n&1)crc=apply(powers[i],crc)^add[i];
      },
      value(){return ~crc>>>0}
    };
  }
  function unsupported(){
    const e=Error('需要使用系统解压器。');e.retryGzip=true;throw e;
  }
  function tree(widths,mode){
    const count=new Uint16Array(16),base=new Uint16Array(16);
    let max=0;
    for(const w of widths){if(w>15)unsupported();count[w]++;max=Math.max(w,max)}
    if(!max){if(mode==='distance')return {map:[0],mask:0};unsupported()}
    count[0]=0;
    let left=1;
    for(let b=1;b<=max;b++){
      base[b]=(base[b-1]+count[b-1])*2;
      left=left*2-count[b];if(left<0)unsupported();
    }
    if(left&&(mode==='lengths'||max!==1))unsupported();
    const map=new Uint16Array(1<<max);
    for(let s=0;s<widths.length;s++){
      const w=widths[s];if(!w)continue;
      let number=base[w]++,key=0;
      for(let n=w;n;n--){key=(key<<1)|(number&1);number>>>=1}
      for(let i=key;i<map.length;i+=1<<w)map[i]=(s<<4)|w;
    }
    return {map,mask:map.length-1};
  }
  const llBase=[3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
  const llExtra=[0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
  const order=[16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
  let fixed;
  function fixedTrees(){
    return fixed??=[tree(Uint8Array.from({length:288},(_,k)=>k<144?8:k<256?9:k<280?7:8),'literal'),
      tree(new Uint8Array(32).fill(5),'distance')];
  }
  // Yields null for an input refill. The bit cursor is relative to the
  // current ~2 MiB input window. The file and output offsets never wrap.
  function* expand(first,size,metrics){
    let src=first,base=0,bit=80,limit=Math.min(src.length,size-8)*8;
    const peek=()=>{
      const j=bit>>>3;
      return (src[j]|src[j+1]<<8|src[j+2]<<16|src[j+3]<<24)>>>(bit&7);
    };
    function bits(n){
      const v=peek()&((1<<n)-1);bit+=n;
      if(bit>limit)unsupported();
      return v;
    }
    function* refill(){
      const cut=bit>>>3,tail=src.subarray(cut),more=yield null;
      if(!more?.length||more.length>4*MiB||tail.length>2048)unsupported();
      const next=new Uint8Array(tail.length+more.length);
      next.set(tail);next.set(more,tail.length);base+=cut;bit&=7;src=next;
      limit=Math.min(src.length,size-8-base)*8;
    }
    const decode=h=>{
      const item=h.map[peek()&h.mask];bit+=item&15;
      if(!item||bit>limit)unsupported();return item>>>4;
    };
    function dynamicTrees(){
      const n=bits(5)+257,m=bits(5)+1,l=bits(4)+4;
      if(n>286||m>30)unsupported();
      const lengths=new Uint8Array(19);
      for(let j=0;j<l;j++)lengths[order[j]]=bits(3);
      const lens=tree(lengths,'lengths'),a=new Uint8Array(n+m);
      for(let j=0;j<a.length;){
        const code=decode(lens);
        if(code<16){a[j++]=code;continue}
        if(code===16&&!j)unsupported();
        const k=code===16?3+bits(2):code===17?3+bits(3):11+bits(7);
        if(j+k>a.length)unsupported();
        if(code===16)a.fill(a[j-1],j,j+k);
        j+=k;
      }
      if(!a[256])unsupported();
      return [tree(a.subarray(0,n),'literal'),tree(a.subarray(n),'distance')];
    }
    const crc=checksum(),span=256*1024,buf=new Uint8Array(history+span+history);
    let p=history,total=0,final=0,constant;
    function flush(){
      const a=buf.slice(history,p);crc.raw(a);total+=a.length;
      buf.copyWithin(0,p-history,p);p=history;return a;
    }
    do{
      if(bit+8192>=limit&&base+src.length<size)yield* refill();
      final=bits(1);
      const type=bits(2);
      if(type===3)unsupported();
      if(type===0){
        bit=(bit+7)&~7;
        let n=bits(16);if(bits(16)!==(65535^n))unsupported();
        while(n){
          if(bit+8192>=limit&&base+src.length<size)yield* refill();
          const take=Math.min(n,(limit-bit)>>>3,history+span-p);
          if(!take)unsupported();
          buf.set(src.subarray(bit>>>3,(bit>>>3)+take),p);
          p+=take;bit+=take*8;n-=take;
          if(p>=history+span)yield flush();
        }
        continue;
      }
      const [lit,dist]=type===1?fixedTrees():dynamicTrees();
      for(;;){
        if(bit+8192>=limit&&base+src.length<size)yield* refill();
        if(p>=history+span)yield flush();
        const begin=bit,prefix=peek(),item=lit.map[prefix&lit.mask],code=item>>>4;
        bit+=item&15;
        if(!item||bit>limit||code>285)unsupported();
        if(code<256){buf[p++]=code;continue}
        if(code===256)break;
        let len=llBase[code-257]+bits(llExtra[code-257]);
        const d=decode(dist);
        if(d>29)unsupported();
        const extra=(d>>>1)-1;
        const distance=d<4?d+1:1+((2+(d&1))<<extra)+bits(extra);
        if(distance>total+p-history)unsupported();
        if(distance===1){
          const value=buf[p-1],width=bit-begin;
          // A group is accepted only when all bits match the already
          // decoded length/distance token within this same Huffman block.
          if(code===285&&width<=12){
            const repetitions=Math.floor(24/width),step=repetitions*width,mask=(1<<step)-1;
            const token=prefix&((1<<width)-1);
            let pattern=token;
            for(let j=1;j<repetitions;j++)pattern=(pattern<<width)|token;
            while(bit+step<=limit&&len<8*MiB&&(peek()&mask)===pattern){
              len+=repetitions*258;bit+=step;
            }
          }
          if(len>=history){
            if(p!==history)yield flush();
            crc.run(value,len);total+=len;metrics.runBytes+=len;
            buf.fill(value,0,history);
            if(!constant||constant[0]!==value)constant=new Uint8Array(MiB).fill(value);
            while(len){
              const part=constant.subarray(0,Math.min(len,MiB));
              part.fyByte=value;yield part;len-=part.length;
            }
          }else{buf.fill(value,p,p+len);p+=len}
        }else if(distance>=len){
          buf.copyWithin(p,p-distance,p-distance+len);p+=len;
        }else{
          const end=p+len;
          for(;p<end;p++)buf[p]=buf[p-distance];
        }
      }
    }while(!final);
    if(p!==history)yield flush();
    const trailer=(bit+7)>>>3;
    if(base+trailer+8!==size||trailer+8>src.length)unsupported();
    const tail=new DataView(src.buffer,src.byteOffset+trailer,8);
    if(tail.getUint32(0,true)!==crc.value()||tail.getUint32(4,true)!==(total>>>0))
      throw Error('无法解压投影，文件校验失败。请确认文件完整。');
    metrics.output=total;
  }
  globalThis.fyRunReader=function(first,size,readNext){
    const metrics={runBytes:0},iter=expand(first,size,metrics);
    return {
      metrics,
      async read(){
        let s=iter.next();
        while(!s.done&&s.value===null)s=iter.next(await readNext());
        return s;
      },
      async cancel(){iter.return()},
      releaseLock(){}
    };
  };
})();
