/* Offline Litematic reader. Coordinates use the file's placement origin. */
(() => {
  'use strict';
  const MiB = 1024 * 1024, GiB = 1024 * MiB;
  // Region ids stored by the geometry kernel are unsigned 16-bit, zero based.
  // Use Numbers (never bitwise arithmetic) for logical lengths and cell counts.
  const limits=globalThis.fyReadLimits=Object.freeze({file:256*GiB,expanded:256*GiB,regions:65_536,
    entities:16_777_216,ordinary:1_000_000});
  const MAX_BYTES=limits.expanded;
  const PAGE = MiB, READ_SIZE = 2 * MiB, FEED_SIZE = 32768;
  const formatBytes = n => n >= GiB ? (n / GiB).toFixed(2) + ' GiB' :
    n >= MiB ? (n / MiB).toFixed(1) + ' MiB' : Math.ceil(n / 1024) + ' KiB';
  // Flipping bit 2 with ^ would truncate an absolute byte offset to signed
  // 32 bits. Only test the low bit and do the addition at full precision.
  const flipWord = offset => offset + ((offset & 4) ? -4 : 4);
  const PACKED_BLOCKS = 600_000, PACKED_CELLS = 50_000_000;
  const fail = message => { throw new Error(message); };
  const requireTag = (ok, message = '投影文件损坏或缺少必要数据。') => { if (!ok) fail(message); };
  const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

  // Java's modified UTF-8 can store NUL as C0 80 and emoji as two UTF-16 units.
  function readText(bytes) {
    try { return utf8.decode(bytes); } catch {
      let start = 0, value = '';
      for (let i = 0; i < bytes.length; i++) {
        let c = bytes[i], b = bytes[i + 1], a = bytes[i + 2];
        if (c === 192 && b === 128) {
          value += utf8.decode(bytes.subarray(start, i)) + '\0';
          start = (i += 1) + 1;
        } else if (c === 237 && b >= 160 && b <= 191 && (a & 192) === 128) {
          value += utf8.decode(bytes.subarray(start, i)) + String.fromCharCode(0xd000 | (b & 63) << 6 | (a & 63));
          start = (i += 2) + 1;
        }
      }
      try { return value + utf8.decode(bytes.subarray(start)); }
      catch { fail('投影中的文字编码无效。'); }
    }
  }

  // Retain only BlockStates. Constant pages cost two words even for a
  // multi-GiB air volume. Other pages share a bounded worker read cache.
  // Immutable Blobs let the browser manage backing storage, including spill
  // to disk. Terminating the file's worker also releases every backing Blob.
  class PagePool {
    constructor(limit=128,writing=false,boost=null) {
      this.inlineLimit=(boost?.inline||48)*MiB;
      this.packedLimit=(boost?.packed||320)*MiB;
      this.limit=limit;
      this.sync = typeof FileReaderSync === 'function' ? new FileReaderSync() : null;
      this.hot = new Map();
      this.inline = 0;
      this.packedBytes = 0;
      if(writing){
        if(globalThis.fyPageCodec&&typeof WebAssembly!=='undefined'){
          try{
            const code=Uint8Array.from(atob(globalThis.fyPageCodec),c=>c.charCodeAt(0));
            const codec=new WebAssembly.Instance(new WebAssembly.Module(code),{}).exports;
            this.buffer=new Uint8Array(codec.memory.buffer,codec.input(),PAGE);
            this.codec=codec;
          }catch{}
        }
        if(!this.codec){
          this.dict=new Uint32Array(PAGE/4);
          this.map=new Uint16Array(PAGE/64);
          this.slots=new Uint16Array(32768);
          this.buffer=new Uint8Array(PAGE);
        }
      }
      this.direct = new Uint8Array(0);
      this.index = 0;
    }
    // Give small regions a shared aligned buffer. No retained references to
    // unrelated NBT, e.g. a giant unused inventory next to a small machine.
    reserve(size) {
      if (this.index + size > this.direct.length) {
        this.direct = new Uint8Array(PAGE);
        this.index = 0;
      }
      const dst = this.direct.subarray(this.index, this.index + size);
      this.index += size;
      this.inline += size;
      return dst;
    }
    seal(n) {
      let packed=null,constant=false;
      if(this.codec){
        const size=this.codec.seal(n);
        constant=size===0;
        if(size>0){
          const start=this.codec.output();
          packed=this.buffer.buffer.slice(start,start+size);
        }
      }else{
        const words=new Uint32Array(this.buffer.buffer,0,n/4);
        const hi=words[0],lo=words[1];
        let i=2;
        while(i<words.length&&words[i]===hi&&words[i+1]===lo)i+=2;
        constant=i===words.length;
        if(!constant&&n>=16384)packed=this.pack(n);
      }
      if(constant){
        const v=new DataView(this.buffer.buffer,this.buffer.byteOffset);
        return {constant:true,hi:v.getUint32(0),lo:v.getUint32(4)};
      }
      if(packed){
        this.packedBytes+=packed.byteLength;
        if(!this.sync||this.packedBytes<=this.packedLimit)return {packed,n};
        return {blob:new Blob([packed]),n};
      }
      const data = this.buffer.subarray(0, n);
      if (!this.sync || this.inline + n <= this.inlineLimit) {
        const dst = this.reserve(n);
        dst.set(data);
        return {view:new DataView(dst.buffer, dst.byteOffset, n)};
      }
      return {blob:new Blob([data])};
    }
    pack(n) {
      const strips = Math.ceil(n/64), size = (strips+1)&~1;
      this.buffer.fill(0,n,strips*64);
      const src=new Uint32Array(this.buffer.buffer),{slots,map,dict}=this;
      slots.fill(0);
      let used=0;
      for(let i=0;i<strips;i++){
        const j=i*16;
        let hash=0,any=0;
        for(let k=j;k<j+16;k++){
          const word=src[k];
          any|=word;
          hash=Math.imul(hash^word,16777619);
        }
        if(!any){map[i]=0;continue}
        const slot=(hash^(hash>>>16))&32767;
        let code=slots[slot];
        if(code){
          const start=(code-1)*16;
          for(let k=0;k<16;k++)if(dict[start+k]!==src[j+k]){code=0;break}
        }
        if(!code){
          if(used>=strips*.7)return null;
          const start=used*16;
          for(let k=0;k<16;k++)dict[start+k]=src[j+k];
          slots[slot]=code=++used;
        }
        map[i]=code;
      }
      const packed=new ArrayBuffer(size*2+used*64);
      new Uint16Array(packed,0,strips).set(map.subarray(0,strips));
      new Uint32Array(packed,size*2).set(dict.subarray(0,used*16));
      return packed;
    }
    expand(buffer,n) {
      const strips=Math.ceil(n/64), indices=new Uint16Array(buffer,0,strips);
      const dict=new Uint32Array(buffer,((strips+1)&~1)*2);
      const dst=new Uint32Array(strips*16);
      for(let i=0;i<strips;i++){
        const code=indices[i];
        if(!code)continue;
        const start=(code-1)*16,j=i*16;
        for(let k=0;k<16;k++)dst[j+k]=dict[start+k];
      }
      return new DataView(dst.buffer,0,n);
    }
    get(page) {
      if (page.view) return page.view;
      let view = this.hot.get(page);
      if (view) this.hot.delete(page);
      else {
        try {
          const buffer = page.packed||this.sync.readAsArrayBuffer(page.blob);
          if (page.blob && buffer.byteLength !== page.blob.size) throw Error();
          view = page.n?this.expand(buffer,page.n):new DataView(buffer);
        } catch { fail('无法读取投影缓存。请检查可用内存和系统盘空间。'); }
        if (this.hot.size >= this.limit) this.hot.delete(this.hot.keys().next().value);
      }
      this.hot.set(page,view);
      return view;
    }
  }
  class StatePages {
    constructor(pool, size) {
      this.pool=pool; this.byteLength=size;
      this.pages=[]; this.last=-1;
    }
    getUint32(offset) {
      const n = Math.floor(offset / PAGE);
      if (this.last !== n) {
        this.last = n;
        const page = this.page = this.pages[n];
        this.view = page.constant ? null : this.pool.get(page);
      }
      return this.view ? this.view.getUint32(offset & (PAGE-1)) : (offset & 4 ? this.page.lo : this.page.hi);
    }
  }

  // Decompress a single gzip stream incrementally. The gzip trailer contains
  // only size modulo 2^32. Never use it as an allocation size or a stop signal.
  // Keep just 32 bytes per compressed read window, never the previous
  // file's bytes. Metadata alone is not a reliable test for a re-open.
  async function digestWindow(bytes){
    try{return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes))}
    catch{return null}
  }
  globalThis.sameLitematic=async function(file,signatures,cancelled,progress){
    if(!signatures||signatures.length!==Math.ceil(file.size/READ_SIZE)||!globalThis.crypto?.subtle)return false;
    for(let i=0;i<signatures.length;i++){
      if(cancelled())throw Error('已取消打开投影。');
      if(i%4===0)progress('正在核对投影内容　'+Math.floor(100*i/signatures.length)+'%');
      let bytes;
      try{bytes=await file.slice(i*READ_SIZE,(i+1)*READ_SIZE).arrayBuffer()}catch{return false}
      const hash=await digestWindow(bytes),prior=signatures[i];
      if(cancelled())throw Error('已取消打开投影。');
      if(!hash||!prior||hash.length!==prior.length||!hash.every((v,j)=>v===prior[j]))return false;
    }
    return true;
  };
  async function parseInput(input, progress, onRegion,trackFile,boost,onDisplay,allowRuns=true) {
    const file = typeof Blob !== 'undefined' && input instanceof Blob;
    if (!file && !(input instanceof Uint8Array)) input = new Uint8Array(input);
    const size = file ? input.size : input.byteLength;
    requireTag(size > 2,'投影文件为空或不完整。');
    requireTag(size <= limits.file,'投影文件超过 '+(limits.file/GiB)+' GiB 读取上限。');
    const windows=file&&trackFile&&globalThis.crypto?.subtle?[]:null;
    async function piece(start) {
      const end = Math.min(start + READ_SIZE, size);
      if (!file) return input.subarray(start,end);
      let slice;
      try { slice = new Uint8Array(await input.slice(start,end).arrayBuffer()); }
      catch { fail('读取投影失败，请确认文件仍可访问且没有被修改。'); }
      requireTag(slice.length === end - start,'投影文件不完整。');
      if(windows){
        if(windows.length>=2)await windows[windows.length-2];
        windows.push(digestWindow(slice));
      }
      return slice;
    }
    let block = await piece(0), pos = 0, loaded = 0, expanded = 0;
    const gzip = block[0] === 31 && block[1] === 139;
    if (gzip) {
      requireTag(size >= 18,'投影压缩文件不完整。');
      if (typeof DecompressionStream !== 'function') fail('当前运行时缺少解压功能，请更新 Microsoft Edge WebView2。');
    }
    const runs=allowRuns&&gzip&&typeof document==='undefined'&&typeof fyRunCandidate==='function'&&
      await fyRunCandidate(input,block,size);
    let reader;
    if(runs){
      loaded=block.length;
      reader=fyRunReader(block,size,async()=>{
        if(loaded>=size)return null;
        const part=await piece(loaded);loaded+=part.length;return part;
      });
    }else{
      const stream = new ReadableStream({
        async pull(controller) {
          if (loaded >= size) { controller.close(); return; }
          if (pos === block.length) { block = await piece(loaded); pos = 0; }
          // Limit a single inflate step even on very high compression ratios.
          const part = block.subarray(pos,gzip ? pos + FEED_SIZE : block.length);
          pos += part.length; loaded += part.length;
          controller.enqueue(part);
        }
      });
      reader=(gzip ? stream.pipeThrough(new DecompressionStream('gzip')) : stream).getReader();
    }
    // Wait until validation before submitting a fast stream to the census.
    // A retry cannot leak unverified region data into the worker pool.
    const parser = readRoot(runs?null:onRegion,boost,onDisplay);
    let result = parser.next(), last = 0;
    try {
      while (true) {
        let chunk;
        try { chunk = await reader.read(); }
        catch (e) {
          if(runs)throw e;
          fail(gzip ? '无法解压投影，请检查文件是否完整或已损坏。' : e.message);
        }
        if (chunk.done) break;
        if (!chunk.value.length) continue;
        expanded += chunk.value.length;
        requireTag(expanded <= limits.expanded, '投影解压后超过 '+(limits.expanded/GiB)+' GiB 读取上限。');
        if (!result.done) result = parser.next(chunk.value);
        // Keep draining to verify the gzip checksum even after the NBT end tag.
        if (progress && Date.now() - last >= 120) {
          last = Date.now();
          progress((runs?'正在快速解压':gzip?'正在解压':'正在读取')+'　'+Math.min(99,Math.floor(loaded*100/size))+
                   '% · '+(gzip?'已展开 ':'')+formatBytes(expanded));
        }
      }
    } catch (e) {
      await reader.cancel().catch(()=>{});
      if(runs&&e.retryGzip){
        parser.return();progress?.('正在使用系统解压器重新读取…');
        return parseInput(input,progress,onRegion,trackFile,boost,onDisplay,false);
      }
      throw e;
    } finally { reader.releaseLock(); }
    requireTag(result.done,'NBT 数据不完整，请重新选择投影文件。');
    const signatures=windows?await Promise.all(windows):null;
    return {root:result.value, fileBytes:size, nbtBytes:expanded, gzip,runBytes:reader.metrics?.runBytes||0,
      signatures:signatures?.every(Boolean)?signatures:null};
  }

  // Limit materialized NBT to the portions the renderer uses. The rest is
  // still traversed with byte and depth checks, including variable-size lists.
  const schema = {
    root: {Regions:'regions', Metadata:'metadata', Version:1, SubVersion:1, MinecraftDataVersion:1},
    metadata: {Name:1, Author:1, Description:1, TimeCreated:1, TimeModified:1, TotalVolume:1, TotalBlocks:1, EnclosingSize:'coords'},
    region: {Position:'coords', Size:'coords', BlockStatePalette:'palette', BlockStates:'states', Entities:'entity', TileEntities:'tile'},
    coords: {x:1, y:1, z:1},
    palette: {Name:1, Properties:1},
    // Display components can be old JSON strings, direct compounds, or
    // lists (including NBT's empty-key wrappers). Never retain click/hover
    // actions or unrelated entity metadata for static text rendering.
    textComponent: {'':'textComponent',text:1,extra:'textComponent',translate:1,fallback:1,with:'textComponent',
      color:1,bold:1,italic:1,underlined:1,strikethrough:1,obfuscated:1,shadow_color:1,font:1,
      keybind:1,selector:1,score:'scoreText',nbt:1},
    scoreText: {name:1,objective:1,value:1},
    entity: {EntityData:'entity', Pos:1, Rotation:1, id:1, block_state:'palette', transformation:'transform',
      text:'textComponent',billboard:1,alignment:1,line_width:1,background:1,default_background:1,
      text_opacity:1,shadow:1,see_through:1,
      ShowArms:1,Small:1,Invisible:1,NoBasePlate:1,Pose:'pose',Facing:1,Item:'frameItem',ItemRotation:1,
      show_arms:1,small:1,invisible:1,no_base_plate:1,pose:'pose',facing:1,item:'frameItem',item_rotation:1},
    pose:{Head:1,Body:1,LeftArm:1,RightArm:1,LeftLeg:1,RightLeg:1,head:1,body:1,left_arm:1,right_arm:1,left_leg:1,right_leg:1},
    frameItem:{id:1,count:1,Count:1},
    transform: {translation:1, left_rotation:'rotation', right_rotation:'rotation', scale:1},
    rotation: {angle:1, axis:1},
    tile: {x:1, y:1, z:1, TileNBT:'tile', front_text:1, back_text:1, Text1:1, Text2:1, Text3:1, Text4:1, Color:1, GlowingText:1}
  };
  const fixed = [0, 1, 2, 4, 8, 4, 8];
  function hasSignText(tile) {
    const data = tile?.TileNBT || tile;
    return !!(data?.front_text || data?.back_text || data?.Text1 || data?.Text2 || data?.Text3 || data?.Text4);
  }

  // Retain independent display origins (for slicing) and their actual scale
  // and translation (for drawing). Allocate pages only as entries arrive.
  class DisplayRecords {
    constructor(limit){
      this.limit=limit;this.count=0;this.bytes=0;this.fast=0;
      this.pages=[];this.palette=[];this.ids=new Map();
      this.lo=[Infinity,Infinity,Infinity];this.hi=[-Infinity,-Infinity,-Infinity];
    }
    add(name,x,y,z,sx,sy,sz,dx,dy,dz,props=null,propKey='',entry=null){
      if(typeof name!=='string'||!name||!Number.isFinite(x+y+z+sx+sy+sz+dx+dy+dz)||sx<=0||sy<=0||sz<=0||
         Math.max(Math.abs(x),Math.abs(y),Math.abs(z),Math.abs(dx),Math.abs(dy),Math.abs(dz),sx,sy,sz)>1e9)return false;
      let slot=entry?.slot;
      if(slot==null){
        const key=props?JSON.stringify([name,propKey]):name;
        slot=this.ids.get(key);
        if(slot==null){
          if(this.palette.length>=65536)return false;
          slot=this.palette.length;
          this.ids.set(key,slot);this.palette.push({name:id(name),props,count:0});
        }
        if(entry)entry.slot=slot;
      }
      let pg=this.last;
      if(!pg||pg.used===pg.ids.length){
        const n=Math.min(this.limit-this.count,32768);
        pg=this.last={used:0,xyz:new Float64Array(3*n),scale:new Float32Array(3*n),ids:new Uint16Array(n),delta:null};
        this.pages.push(pg);this.bytes+=38*n;
      }
      const i=pg.used++,j=3*i;
      pg.xyz[j]=x;pg.xyz[j+1]=y;pg.xyz[j+2]=z;
      if(pg.scale.BYTES_PER_ELEMENT===4&&(Math.fround(sx)!==sx||Math.fround(sy)!==sy||Math.fround(sz)!==sz)){
        this.bytes+=pg.scale.byteLength;pg.scale=Float64Array.from(pg.scale);
      }
      pg.scale[j]=sx;pg.scale[j+1]=sy;pg.scale[j+2]=sz;
      if(dx||dy||dz){
        if(!pg.delta){pg.delta=new Float32Array(pg.xyz.length);this.bytes+=pg.delta.byteLength}
        if(pg.delta.BYTES_PER_ELEMENT===4&&(Math.fround(dx)!==dx||Math.fround(dy)!==dy||Math.fround(dz)!==dz)){
          this.bytes+=pg.delta.byteLength;pg.delta=Float64Array.from(pg.delta);
        }
        pg.delta[j]=dx;pg.delta[j+1]=dy;pg.delta[j+2]=dz;
      }
      pg.ids[i]=slot;this.palette[slot].count++;
      this.lo[0]=Math.min(this.lo[0],x);this.lo[1]=Math.min(this.lo[1],y);this.lo[2]=Math.min(this.lo[2],z);
      this.hi[0]=Math.max(this.hi[0],x);this.hi[1]=Math.max(this.hi[1],y);this.hi[2]=Math.max(this.hi[2],z);
      this.count++;return true;
    }
    append(item){
      const e=item?.EntityData||item,p=item?.Pos||e?.Pos,r=e?.Rotation;
      if(e?.id!=='minecraft:block_display'&&e?.id!=='block_display'||!Array.isArray(p)||p.length!==3||
        (r!=null&&(!Array.isArray(r)||r.length!==2||r[0]!==0||r[1]!==0)))return false;
      if(e.billboard==='center')return false;
      const b=e.block_state,t=e.transformation;
      const props=b?.Properties??null;
      if(typeof b?.Name!=='string'||props!=null&&(typeof props!=='object'||Array.isArray(props)||
        Object.keys(props).length>64||Object.values(props).some(v=>typeof v!=='string')))return false;
      const key=props?JSON.stringify(props):'';
      if(Array.isArray(t)){
        if(t.length!==16||t[15]!==1||t[1]!==0||t[2]!==0||t[4]!==0||t[6]!==0||t[8]!==0||
          t[9]!==0||t[12]!==0||t[13]!==0||t[14]!==0)return false;
        return this.add(b.Name,p[0],p[1],p[2],t[0],t[5],t[10],t[3],t[7],t[11],props,key);
      }
      if(t!=null&&typeof t!=='object')return false;
      const s=t?.scale||[1,1,1],d=t?.translation||[0,0,0];
      if(!Array.isArray(s)||s.length!==3||!Array.isArray(d)||d.length!==3)return false;
      for(const q of [t?.left_rotation,t?.right_rotation])if(q!=null&&
        (!Array.isArray(q)||q.length!==4||q[0]!==0||q[1]!==0||q[2]!==0||q[3]!==1))return false;
      return this.add(b.Name,p[0],p[1],p[2],s[0],s[1],s[2],d[0],d[1],d[2],props,key);
    }
  }
  // When a display faces the camera and only spins around its local Z axis
  // there is no need to retain a tree of NBT objects per placement. Keep
  // origins for clipping, and preserve the signed translation and rotation.
  class FacingRecords extends DisplayRecords {
    constructor(limit){super(limit);this.facing=true}
    put(name,x,y,z,w,h,d,dx,dy,dz,q,r,props,key,entry){
      const norm=q*q+r*r;
      if(!(norm>0&&Number.isFinite(norm)))return false;
      if(!this.add(name,x,y,z,w,h,d,dx,dy,dz,props,key,entry))return false;
      const pg=this.last,i=(pg.used-1)*2;
      if(!pg.spin){pg.spin=new Float32Array(pg.ids.length*2);this.bytes+=pg.spin.byteLength}
      pg.spin[i]=(r*r-q*q)/norm;pg.spin[i+1]=2*q*r/norm;
      return true;
    }
    append(item){
      const e=item?.EntityData||item,p=item?.Pos||e?.Pos;
      if((e?.id!=='minecraft:block_display'&&e?.id!=='block_display')||e.billboard!=='center'||
        !Array.isArray(p)||p.length!==3)return false;
      const b=e.block_state,props=b?.Properties??null,t=e.transformation;
      if(typeof b?.Name!=='string'||!b.Name||t!=null&&(Array.isArray(t)||typeof t!=='object')||
        props!=null&&(typeof props!=='object'||Array.isArray(props)||Object.keys(props).length>64||
        Object.values(props).some(v=>typeof v!=='string')))return false;
      const s=t?.scale??[1,1,1],v=t?.translation??[0,0,0],l=t?.left_rotation??[0,0,0,1],r=t?.right_rotation;
      if(!Array.isArray(s)||s.length!==3||!Array.isArray(v)||v.length!==3||
        !Array.isArray(l)||l.length!==4||l[0]!==0||l[1]!==0||
        (r!=null&&(!Array.isArray(r)||r.length!==4||r[0]!==0||r[1]!==0||r[2]!==0||r[3]!==1)))return false;
      return this.put(b.Name,p[0],p[1],p[2],s[0],s[1],s[2],v[0],v[1],v[2],l[2],l[3],
        props,props?JSON.stringify(props):'',null);
    }
  }
  // A plan is learned only after the general parser accepts a complete
  // placement. Compare every tag, length and constant field on subsequent
  // entries. Only the numeric payloads below are allowed to vary.
  function facingPlan(bytes,start,end,trace,item){
    if(!trace||trace.bytes!==bytes||item.EntityData||end-start>4096||end<=start)return null;
    const sample=bytes.slice(start,end),view=new DataView(sample.buffer,sample.byteOffset,sample.length);
    const spans=[];
    function range(offset,type,count,skip=0){
      const k=offset-start;
      if(!(k>=0&&k+5+count*fixed[type]<=sample.length)||view.getUint8(k)!==type||
         view.getUint32(k+1)!==count)return -1;
      const at=k+5+skip*fixed[type];
      spans.push([at,k+5+count*fixed[type]]);
      return at;
    }
    const pos=range(trace.pos,6,3),scale=range(trace.scale,5,3),delta=range(trace.translation,5,3);
    const spin=range(trace.left_rotation,5,4,2);
    if(pos<0||scale<0||delta<0||spin<0)return null;
    const uuid=trace.uuid-start;
    if(uuid>=0&&uuid+20<=sample.length&&view.getUint32(uuid)===4)spans.push([uuid+4,uuid+20]);
    spans.sort((a,b)=>a[0]-b[0]);
    const chunks=[],tail=[];
    let last=0;
    for(const [from,to] of [...spans,[sample.length,sample.length]]){
      if(last>from)return null;
      for(;last+4<=from;last+=4)chunks.push(last,view.getUint32(last));
      for(;last<from;last++)tail.push(last,sample[last]);
      last=to;
    }
    const words=Uint32Array.from(chunks),rest=Uint32Array.from(tail);
    const name=item.block_state.Name,props=item.block_state.Properties??null,key=props?JSON.stringify(props):'',entry={};
    return (v,b,i,regular,out)=>{
      if(i+sample.length>b.length)return 0;
      for(let j=0;j<words.length;j+=2)if(v.getUint32(i+words[j])!==words[j+1])return 0;
      for(let j=0;j<rest.length;j+=2)if(b[i+rest[j]]!==rest[j+1])return 0;
      const p=i+pos,s=i+scale,t=i+delta,q=i+spin;
      if(!out.put(name,v.getFloat64(p),v.getFloat64(p+8),v.getFloat64(p+16),
        v.getFloat32(s),v.getFloat32(s+4),v.getFloat32(s+8),
        v.getFloat32(t),v.getFloat32(t+4),v.getFloat32(t+8),
        v.getFloat32(q),v.getFloat32(q+4),props,key,entry))return 0;
      out.fast++;return i+sample.length;
    };
  }
  // Learn only from one fully parsed compound. Every byte of the tag
  // structure is checked again on every hit. Variable UUIDs, double Pos,
  // UTF-8 state names and matrix components are read at verified offsets.
  // A changed structure, new rotation or split record takes the general path.
  function displayPlan(bytes,start,end,trace,item){
    if(!trace||trace.bytes!==bytes||item.EntityData||!item.transformation||end-start>4096)return null;
    const {name,pos,uuid}=trace,matrix=Array.isArray(item.transformation);
    const transform=matrix?trace.transform:trace.scale,fields=matrix?16:3,width=fields*4;
    if(!(pos>=start&&pos+29<=name&&name+2<transform&&transform+5+width<=end))return null;
    const src=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if(src.getUint8(pos)!==6||src.getUint32(pos+1)!==3||
       src.getUint8(transform)!==5||src.getUint32(transform+1)!==fields)return null;
    const delta=matrix?null:item.transformation.translation||[0,0,0];
    const a=src.getUint16(name),prefix=name-start,suffix=end-name-a-2,p=pos-start+5;
    const m=transform-name-a-2+5;
    const fixed=bytes.slice(start,end),tmpl=new DataView(fixed.buffer,fixed.byteOffset,fixed.byteLength);
    const hole=uuid>=start&&uuid+20<=pos&&src.getUint32(uuid)===4?uuid-start+4:p;
    function same(v,at,k,n){
      for(;n>=16;n-=16,at+=16,k+=16){
        if(v.getUint32(at)!==tmpl.getUint32(k)||v.getUint32(at+4)!==tmpl.getUint32(k+4)||
           v.getUint32(at+8)!==tmpl.getUint32(k+8)||v.getUint32(at+12)!==tmpl.getUint32(k+12))return false;
      }
      for(;n>=4;n-=4,at+=4,k+=4)if(v.getUint32(at)!==tmpl.getUint32(k))return false;
      for(;n>0;n--,at++,k++)if(v.getUint8(at)!==fixed[k])return false;
      return true;
    }
    const names=new Map(),props=item.block_state.Properties??null,propKey=props?JSON.stringify(props):'';
    return (v,b,i,out)=>{
      if(i+prefix+2+suffix>b.length)return 0;
      const n=v.getUint16(i+prefix),j=i+prefix+2+n;
      if(!n||j+suffix>b.length||!same(v,i,0,hole)||
        (hole!==p&&!same(v,i+hole+16,hole+16,p-hole-16))||
        !same(v,i+p+24,p+24,prefix-p-24)||
        !same(v,j,prefix+2+a,m)||!same(v,j+m+width,prefix+2+a+m+width,suffix-m-width))return 0;
      const t=j+m;
      if(matrix&&(v.getUint32(t+60)!==0x3f800000||v.getUint32(t+4)||v.getUint32(t+8)||v.getUint32(t+16)||
        v.getUint32(t+24)||v.getUint32(t+32)||v.getUint32(t+36)||v.getUint32(t+48)||v.getUint32(t+52)||v.getUint32(t+56)))return 0;
      const o=j-n;
      let hash=n,k=o;
      for(;k+4<=j;k+=4)hash=Math.imul(hash^v.getUint32(k),16777619);
      for(;k<j;k++)hash=Math.imul(hash^b[k],16777619);
      let entry=names.get(hash);
      if(entry&&entry.raw.length===n){
        k=0;
        for(;k+4<=n;k+=4)if(entry.view.getUint32(k)!==v.getUint32(o+k)){entry=null;break}
        if(entry)for(;k<n;k++)if(entry.raw[k]!==b[o+k]){entry=null;break}
      }else entry=null;
      if(!entry){
        const raw=b.slice(o,j);
        entry={raw,view:new DataView(raw.buffer,raw.byteOffset,n),name:readText(raw),slot:null};
        if(names.size<4096)names.set(hash,entry);
      }
      if(!out.add(entry.name,v.getFloat64(i+p),v.getFloat64(i+p+8),v.getFloat64(i+p+16),
         v.getFloat32(t),v.getFloat32(t+(matrix?20:4)),v.getFloat32(t+(matrix?40:8)),
         matrix?v.getFloat32(t+12):delta[0],matrix?v.getFloat32(t+28):delta[1],matrix?v.getFloat32(t+44):delta[2],props,propKey,entry))return 0;
      out.fast++;return j+suffix;
    };
  }
  // A synchronous generator handles all scalars already in the current
  // window. Only refilling a window yields to the decompressor. Large arrays
  // can straddle any number of windows in either raw or gzip input.
  function* readRoot(onRegion,boost,onDisplay) {
    let bytes = yield, offset = 0, budget = 4_000_000,declared=0,trace=null;
    const pool = new PagePool(boost?.pages||128,true,boost);
    const displayStates=new Map();
    // Repeated glass panes often differ only in position and scale. Intern
    // the block state and omit identity transforms before storing the list.
    // Only reclaim the budget for fields which really were discarded.
    function compactDisplay(item){
      const e=item?.EntityData||item;
      if(e?.id!=='minecraft:block_display'&&e?.id!=='block_display')return item;
      const state=e.block_state,t=e.transformation;
      if(typeof state?.Name==='string'&&state.Properties==null){
        let shared=displayStates.get(state.Name);
        if(!shared)displayStates.set(state.Name,state);
        else {e.block_state=shared;budget+=2}
      }
      if(t&&!Array.isArray(t)){
        for(const key of ['left_rotation','right_rotation','translation']){
          const v=t[key],rotation=key!=='translation';
          if(Array.isArray(v)&&v.length===(rotation?4:3)&&v[0]===0&&v[1]===0&&v[2]===0&&(!rotation||v[3]===1)){
            t[key]=undefined;budget+=1+v.length;
          }
        }
      }
      // Null-prototype NBT compounds use per-object property dictionaries.
      // Keep just the fixed fields needed for display geometry after parsing.
      const transformation=t&&typeof t==='object'&&!Array.isArray(t)?
        {scale:t.scale,translation:t.translation,left_rotation:t.left_rotation,right_rotation:t.right_rotation}:t;
      return {id:'minecraft:block_display',Pos:item.Pos||e.Pos,Rotation:e.Rotation,block_state:e.block_state,transformation};
    }
    const windowView = () => new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let view = windowView();
    function* ensure(count) {
      while (offset + count > bytes.length) {
        const tail = bytes.subarray(offset), next = yield;
        if (tail.length) {
          bytes = new Uint8Array(tail.length+next.length);
          bytes.set(tail); bytes.set(next,tail.length);
        } else bytes = next;
        view = windowView();
        offset = 0;
      }
    }
    function* consume(count,dst,constantPage=false) {
      requireTag(count >= 0 && count <= MAX_BYTES,'NBT 数组长度无效。');
      let pos=0,fill=-1;
      while(pos<count) {
        if (offset === bytes.length) yield* ensure(1);
        const n=Math.min(bytes.length-offset,count-pos);
        if(dst){
          if(constantPage&&bytes.fyByte!==undefined&&(!pos||fill===bytes.fyByte))fill=bytes.fyByte;
          else{
            if(fill>=0){dst.fill(fill,0,pos);fill=-1}
            dst.set(bytes.subarray(offset,offset+n),pos);
          }
        }
        pos+=n;offset+=n;
      }
      return fill;
    }
    function* states(length) {
      if (length <= PAGE && pool.inline + length <= pool.inlineLimit) {
        const dst=pool.reserve(length);
        yield* consume(length,dst);
        return new DataView(dst.buffer,dst.byteOffset,length);
      }
      const pages=new StatePages(pool,length);
      for(let start=0;start<length;start+=PAGE) {
        const n=Math.min(PAGE,length-start);
        const fill=yield* consume(n,pool.buffer,true);
        if(fill>=0){
          const word=fill*0x01010101;
          pages.pages.push({constant:true,hi:word,lo:word});
        }else pages.pages.push(pool.seal(n));
      }
      return pages;
    }
    const take = n => { const start=offset;offset+=n;return start; };
    const byte = () => view.getUint8(take(1));
    const int = () => view.getInt32(take(4));
    const long = () => {
      const value = view.getBigInt64(take(8)), n = Number(value);
      return Number.isSafeInteger(n) ? n : String(value);
    };
    // NBT repeats short field names and IDs many thousands of times. The
    // table is bounded per input and validates *every* byte on a hit. Store
    // an independent copy so no decoded name can keep a stream page alive.
    const strings=new Array(2048);
    function shortString(n){
      const p=take(n);
      if(!n)return '';
      if(n>80)return readText(bytes.subarray(p,offset));
      let hash=n;
      for(let i=0;i<n;i++)hash=(Math.imul(hash,31)+bytes[p+i])|0;
      const slot=(hash^(hash>>>16))&2047,hit=strings[slot];
      if(hit&&hit.raw.length===n){
        let i=0;
        while(i<n&&hit.raw[i]===bytes[p+i])i++;
        if(i===n)return hit.text;
      }
      const raw=bytes.subarray(p,offset),text=readText(raw);
      if(!hit)strings[slot]={raw:new Uint8Array(raw),text};
      return text;
    }
    function* string() {
      if(offset+2>bytes.length)yield* ensure(2);
      const length=view.getUint16(take(2));
      if(offset+length>bytes.length)yield* ensure(length);
      return shortString(length);
    }
    function* skip(t,depth) {
      if (depth>64)fail('NBT 结构过于复杂，无法读取。');
      if(fixed[t]){
        if(offset+fixed[t]>bytes.length)yield* ensure(fixed[t]);
        offset+=fixed[t];return;
      }
      switch(t) {
        case 7: case 11: case 12:
          if(offset+4>bytes.length)yield* ensure(4);
          yield* consume(int()*(t===7?1:t===11?4:8));
          return;
        case 8:
          if(offset+2>bytes.length)yield* ensure(2);
          yield* consume(view.getUint16(take(2)));return;
        case 9: {
          if(offset+5>bytes.length)yield* ensure(5);
          const type=byte(),n=int();
          requireTag(n>=0&&(!n||type>0&&type<=12),'NBT 列表无效或过长。');
          if(fixed[type])yield* consume(n*fixed[type]);
          else for(let i=0;i<n;i++)yield* skip(type,depth+1);
          return;
        }
        case 10:
          while(true){
            if(offset===bytes.length)yield* ensure(1);
            const type=byte();
            if(!type)return;
            if(offset+2>bytes.length)yield* ensure(2);
            const size=view.getUint16(take(2));
            if(offset+size>bytes.length)yield* ensure(size);
            offset+=size;
            yield* skip(type,depth+1);
          }
        default: fail('文件包含无效的 NBT 标签。');
      }
    }
    function* payload(t, depth, role) {
      if (depth > 64 || --budget < 0) fail('NBT 结构过于复杂，无法读取。');
      if (fixed[t] && offset+fixed[t]>bytes.length)yield* ensure(fixed[t]);
      switch (t) {
        case 1: return view.getInt8(take(1));
        case 2: return view.getInt16(take(2));
        case 3: return int();
        case 4: return long();
        case 5: return view.getFloat32(take(4));
        case 6: return view.getFloat64(take(8));
        case 8: return yield* string();
        case 9: {
          if(offset+5>bytes.length)yield* ensure(5);
          const type = byte(), length = int(), tiles = role === 'tile' && type === 10;
          requireTag(length>=0&&(!length||type>0&&type<=12),'NBT 列表长度或类型无效。');
          if(role==='entity'&&depth===3&&type===10){
            declared+=length;
            requireTag(declared<=limits.entities,'投影实体列表超过 '+limits.entities.toLocaleString('en-US')+' 条。');
            const list=[],records=declared>=131072?new DisplayRecords(length):null;
            const plans=[],facing=new FacingRecords(length);
            let tries=0;
            for(let i=0;i<length;i++){
              let next=0;
              for(let k=0;k<plans.length&&!next;k++)next=plans[k](view,bytes,offset,records,facing);
              if(next){offset=next;continue}
              const before=budget,start=offset;
              if(records&&plans.length<6&&tries++<128)trace={bytes};
              const item=yield* payload(type,depth+1,role);
              if(facing.append(item)){
                if(trace){
                  const plan=facingPlan(bytes,start,offset,trace,item);
                  if(plan)plans.push(plan);
                }
                budget=before;
              }else if(records&&records.append(item)){
                if(trace){
                  const plan=displayPlan(bytes,start,offset,trace,item);
                  if(plan)plans.push(plan);
                }
                budget=before;
              }else list.push(compactDisplay(item));
              // Hint only after a validated placement. The render compiler
              // still examines every material, transform and region.
              if(onDisplay&&records&&(facing.count||records.count)){
                const sample=facing.count?facing:records;
                const name=sample.palette[0].name;
                if(sample.facing)onDisplay('facing');
                else if(/^minecraft:[a-z_]+_stained_glass$/.test(name)){
                  const [w,h,d]=sample.pages[0].scale;
                  onDisplay(d<=Math.min(w,h)*.25?'sheet':'overlap');
                }
                onDisplay=null;
              }
              trace=null;
            }
            if(records?.count){records.ids=null;list.displays=records}
            if(facing.count){facing.ids=null;list.facing=facing}
            return list;
          }
          requireTag(tiles||length<=budget,'NBT 附加列表超过可用内存预算。');
          // Positions, scales, rotations and matrices are short homogeneous
          // numeric lists. Read them as one bounded window, including when
          // a vector straddles two decompressed chunks.
          if((type===5||type===6)&&length<=16&&depth<64){
            const width=fixed[type],n=width*length;
            if(offset+n>bytes.length)yield* ensure(n);
            const v=new Array(length);
            budget-=length;
            if(type===5)for(let k=0;k<length;k++)v[k]=view.getFloat32(take(4));
            else for(let k=0;k<length;k++)v[k]=view.getFloat64(take(8));
            return v;
          }
          const list = [];
          for (let i = 0; i < length; i++) {
            const before = budget, item = yield* payload(type, depth + 1, role);
            if(role==='entity'&&type===10)list.push(compactDisplay(item));
            else if (!tiles || hasSignText(item)) list.push(item);
            else budget = before;
          }
          return list;
        }
        case 10: {
          const compound = Object.create(null), fields = schema[role];
          let regionCount=0;
          while(true) {
            if(offset===bytes.length)yield* ensure(1);
            const type=byte();
            if(!type)break;
            let name;
            if(offset+2<=bytes.length&&offset+2+view.getUint16(offset)<=bytes.length)
              name=shortString(view.getUint16(take(2)));
            else name=yield* string();
            if(trace){
              if(depth===4&&role==='entity'){
                if(name==='Pos'&&type===9)trace.pos=offset;
                if(name==='UUID'&&type===11)trace.uuid=offset;
                if(name==='transformation'&&type===9)trace.transform=offset;
              }else if(depth===5&&role==='palette'&&name==='Name'&&type===8)trace.name=offset;
              else if(depth===5&&role==='transform'&&type===9&&
                (name==='scale'||name==='translation'||name==='left_rotation'))trace[name]=offset;
            }
            if (fields && !Object.hasOwn(fields, name)) { yield* skip(type, depth + 1); continue; }
            if(role==='regions'&&!Object.hasOwn(compound,name)&&++regionCount>limits.regions)
              fail('投影区域数量超过 '+limits.regions.toLocaleString('en-US')+' 个。');
            const child = role === 'regions' ? 'region' : fields?.[name];
            if (child === 'tile' && type === 9 && Array.isArray(compound.BlockStatePalette) &&
                !compound.BlockStatePalette.some(p => typeof p?.Name === 'string' && p.Name.endsWith('_sign'))) {
              yield* skip(type, depth + 1);
              continue;
            }
            compound[name] = yield* payload(type, depth + 1, child);
            if(onRegion&&role==='regions'&&type===10)offerRegion(compound[name],onRegion);
          }
          return compound;
        }
        case 7: case 11: case 12: {
          if(offset+4>bytes.length)yield* ensure(4);
          const count = int(), length = count * (t === 7 ? 1 : t === 11 ? 4 : 8);
          requireTag(count >= 0 && length <= MAX_BYTES, 'NBT 数组损坏。');
          if (t === 12 && role === 'states' && depth === 3) return yield* states(length);
          budget -= count;
          requireTag(budget >= 0, 'NBT 附加数据过大。');
          const values = [], width=t===7?1:t===11?4:8;
          for (let i=0;i<count;i++) {
            if(offset+width>bytes.length)yield* ensure(width);
            values.push(t===7?view.getInt8(take(1)):t===11?int():long());
          }
          return values;
        }
        default: fail('文件包含无效的 NBT 标签。');
      }
    }
    requireTag(byte() === 10, '文件格式不符，请选择 .litematic 投影。');
    yield* string();
    return yield* payload(10, 0, 'root');
  }

  const air = new Set(['minecraft:air', 'minecraft:cave_air', 'minecraft:void_air']);
  const xyz = obj => [obj?.x, obj?.y, obj?.z];
  const validPos = vec => vec.every(v => Number.isInteger(v) && Math.abs(v) <= 100_000_000);
  const id = name => name.includes(':') ? name : 'minecraft:' + name;
  const text = field => typeof field === 'string' ? field : '';
  const numeric = (field, fallback = 0) => Number.isSafeInteger(field) ? field : fallback;

  function prepareRows(part,cells){
    const [sx,sy,sz]=part.size;
    part.tx=Math.ceil(sx/32);part.tz=Math.ceil(sz/32);
    // A fully verified uniform region needs neither occupancy masks nor a
    // second pass through workers. Repeated words alone are insufficient:
    // every slot in every word must contain the very same palette index.
    const {pages}=part.states;
    if(pages?.[0]?.constant){
      const word=pages[0].lo,index=word&part.mask;
      if((word===0||32%part.bits===0&&word===index*(0xffffffff/part.mask))&&
         pages.every(page=>page.constant&&page.hi===word&&page.lo===word)){
        part.singleCode=index;
        return;
      }
    }
    const tiles=part.tx*part.tz*Math.ceil(sy/32);
    if(cells>1_000_000&&tiles<=4_000_000&&tiles<=cells/128)part.rows=new Uint32Array(tiles);
  }
  // Statistics may run on finished regions while the next region is still
  // inflating. Admission here is deliberately conservative. The authoritative
  // validation, file totals and handling of duplicate NBT keys still run later.
  function offerRegion(r,offer){
    const states=r?.BlockStates,table=r?.BlockStatePalette,signed=xyz(r?.Size);
    if(!states?.pages||states.byteLength<MiB||!Array.isArray(table)||!table.length||table.length>1048576||
       !validPos(signed)||signed.some(v=>!v))return;
    const size=signed.map(Math.abs),cells=size[0]*size[1]*size[2];
    const bits=Math.max(2,Math.ceil(Math.log2(table.length))),mask=(1<<bits)-1;
    if(!Number.isSafeInteger(cells)||states.byteLength<Math.ceil(cells*bits/64)*8)return;
    const palette=table.map(entry=>air.has(id(text(entry?.Name)))?null:1);
    const part={size,states,bits,mask,palette,first:-1,last:-1,nonAir:0};
    prepareRows(part,cells);
    offer(part);
  }
  // LSB-first in each big-endian long, without padding between entries.
  // Byte offsets can exceed 2^32 even within a single LongArray.
  function paletteAt(states,bits,mask,i) {
    const bit=i*bits, word=Math.floor(bit/32)*4, shift=bit&31;
    let index=states.getUint32(flipWord(word))>>>shift;
    if(shift+bits>32)index|=states.getUint32(flipWord(word+4))<<(32-shift);
    return index&mask;
  }
  function blockAt(r, i, def) {
    const [ox,oy,oz] = r.origin, [sx,,sz] = r.size;
    return { x:ox + i % sx, y:oy + Math.floor(i / (sx * sz)), z:oz + Math.floor(i / sx) % sz,
      name:def.name, props:def.props, region:r.region, nbt:r.tileMap.get(i) || null };
  }
  // A bit marks an occupied Y level inside a 32^3 tile. Only the first
  // non-air cell of each X run needs to set it, even on dense terrain.
  function markRow(r,i) {
    const [sx,,sz]=r.size, line=Math.floor(i/sx), y=Math.floor(line/sz), z=line-y*sz, x=i-line*sx;
    const index=(Math.floor(y/32)*r.tz+Math.floor(z/32))*r.tx+Math.floor(x/32);
    r.rows[index] |= 1<<(y&31);
    return i+Math.min(32-(x&31),sx-x);
  }
  function record(r,hits,initial,index,i,run) {
    const def=r.palette[index];
    if(def===null)return;
    if(!def)fail('方块状态索引超出调色板范围。');
    if(!hits[index])initial[index]=i;
    hits[index]+=run;
    r.nonAir+=run;
    if(r.first<0)r.first=i;
    r.last=i+run-1;
    if(r.rows) {
      // Mark a large constant non-air span by whole layers.
      const stride=r.size[0]*r.size[2], width=r.tx*r.tz;
      if(run>=2*stride||run>32768) {
        const low=Math.floor(i/stride/32),high=Math.floor((i+run-1)/stride/32);
        r.rows.fill(0xffffffff,low*width,(high+1)*width);
      } else for(let j=i;j<i+run;)j=markRow(r,j);
    }
  }
  // Every local view is at most one page. Only the state split between
  // neighbouring pages needs a global read. No per-cell page lookups here.
  function scan(r, start, end, hits, initial, view, originBit) {
    const {palette,bits,mask}=r;
    let first=r.first,last=r.last,count=r.nonAir,next=-1;
    const perWord=32%bits===0?32/bits:0, repeated=0xffffffff/mask;
    for(let i=start;i<end;){
      const bit=i*bits-originBit, word=(bit>>>5)*4,shift=bit&31;
      const value=view.getUint32(word^4);
      let index=value>>>shift,run=1;
      if(shift+bits>32)index|=view.getUint32((word+4)^4)<<(32-shift);
      index&=mask;
      if(!shift){
        if(perWord&&value===index*repeated)run=Math.min(perWord,end-i);
        else if(!perWord&&!value&&i+32<=end){
          let k=1;
          while(k<bits&&!view.getUint32((word+k*4)^4))k++;
          if(k===bits)run=32;
        }
      }
      const def=palette[index];
      if(def!==null){
        if(!def)fail('方块状态索引超出调色板范围。');
        if(!hits[index])initial[index]=i;
        hits[index]+=run;
        count+=run;
        if(first<0)first=i;
        last=i+run-1;
        if(r.rows && last>=next){
          next=markRow(r,i);
          while(last>=next)next=markRow(r,next);
        }
      }
      i+=run;
    }
    r.first=first;r.last=last;r.nonAir=count;
  }
  function scanPage(r,n,cells,hits,initial) {
    const {states,bits,mask}=r;
    const originBit=n*PAGE*8,limit=Math.min(cells*bits,originBit+PAGE*8);
    const from=Math.ceil(originBit/bits),to=Math.floor(limit/bits);
    const page=states.pages?.[n];
    if(page?.constant){
      // A repeating 64-bit word need not contain only one material. The
      // bit offset repeats every 64/gcd(64,bits) cells, including for 3,
      // 5 and 9 bit palettes. Count each phase once even above 4 GiB.
      const period=64/Math.min(64,bits&-bits);
      let first=Infinity,last=-1;
      for(let i=from;i<Math.min(to,from+period);i++){
        const index=paletteAt(states,bits,mask,i),def=r.palette[index];
        if(def===null)continue;
        if(!def)fail('方块状态索引超出调色板范围。');
        const copies=1+Math.floor((to-1-i)/period);
        if(!hits[index])initial[index]=i;
        hits[index]+=copies;r.nonAir+=copies;
        first=Math.min(first,i);last=Math.max(last,i+(copies-1)*period);
      }
      if(last>=0){
        if(r.first<0)r.first=first;
        r.last=last;
        if(r.rows){
          const stride=r.size[0]*r.size[2],width=r.tx*r.tz;
          const lo=Math.floor(first/stride/32),hi=Math.floor(last/stride/32);
          r.rows.fill(0xffffffff,lo*width,(hi+1)*width);
        }
      }
    }else{
      const view=page?states.pool.get(page):states;
      scan(r,from,to,hits,initial,view,originBit);
    }
    if(to*bits<limit)record(r,hits,initial,paletteAt(states,bits,mask,to),to,1);
  }

  // Secondary workers receive just the immutable pages that intersect their
  // Y range. Each worker owns a small decompression cache and a local reader.
  globalThis.hydratePages = function(regions,limit=32) {
    const pool=new PagePool(limit);
    for(const r of regions){
      const s=r.states;
      if(!s.pages)continue;
      const data=new StatePages(pool,s.byteLength);
      for(let j=0;j<s.pages.length;j++)data.pages[s.start+j]=s.pages[j];
      r.states=data;
    }
    return pool;
  };
  // Only one column is shared between touching regions. Keep a local palette
  // per side and never clone a whole cathedral to shade a single neighbour.
  function makeRims(part){
    const {states,bits,mask,size:[sx,,sz],brickData}=part;
    const base=Math.floor(part.first/(sx*sz)),end=Math.floor(part.last/(sx*sz))+1;
    const rims=[sz,sz,sx,sx].map(n=>({base,keys:[],codes:new Uint16Array(n*(end-base))}));
    const maps=rims.map(()=>new Int32Array(part.palette.length).fill(-1));
    const row=sx*sz;
    for(let y=base;y<end;y++){
      for(let face=0;face<4;face++){
        const rim=rims[face],ids=maps[face],n=face<2?sz:sx;
        const stride=face<2?sx:1;
        let offset=y*row+(face===1?sx-1:face===3?row-sx:0);
        for(let j=0;j<n;j++,offset+=stride){
          const p=brickData&&typeof gridCell==='function'?
            gridCell(brickData,face<2?(face?sx-1:0):j,y,face<2?j:(face===3?sz-1:0)):
            paletteAt(states,bits,mask,offset);
          let code=ids[p];
          if(code<0){ids[p]=code=rim.keys.length;rim.keys.push(p)}
          rim.codes[(y-base)*n+j]=code;
        }
      }
    }
    return rims;
  }
  globalThis.scanPackedPart = function(part){
    const hits=new Float64Array(part.palette.length),initial=new Float64Array(hits.length);
    const cells=part.size[0]*part.size[1]*part.size[2];
    const nPages=Math.ceil(cells*part.bits/(8*PAGE));
    if(part.singleCode!=null)record(part,hits,initial,part.singleCode,0,cells);
    else if(typeof voxelCensus!=='function'||!voxelCensus(part,hits,initial))
      for(let n=0;n<nPages;n++)scanPage(part,n,cells,hits,initial);
    const rims=part.wantRims&&part.nonAir?makeRims(part):null;
    return {hits,initial,nonAir:part.nonAir,first:part.first,last:part.last,rows:part.rows,rims,brickData:part.brickData};
  };
  // Ship packed local cell and state indices to the UI, not a structured
  // clone of up to 600k objects. Recreate the same blocks once, in order.
  globalThis.restoreSmallBlocks=function(data){
    if(!data?.blockWire)return data;
    const {refs,parts}=data.blockWire;
    const blocks=new Array(refs.length/2);
    for(const part of parts){
      for(let j=part.start;j<part.end;j++){
        blocks[j]=blockAt(part,refs[2*j],part.defs[refs[2*j+1]]);
      }
    }
    delete data.blockWire;data.blocks=blocks;
    return data;
  };
  globalThis.readLitematic = async function readLitematic(input, filename = '', {forcePacked = false,progress,timing,scanner,transferSmall=false,trackFile=false,boost=null,onDisplay=null} = {}) {
    const mark=timing?performance.now():0;
    const {root,fileBytes,nbtBytes,gzip,signatures,runBytes}=await parseInput(input,progress,scanner?.offer,trackFile,boost,onDisplay), meta=root.Metadata||{};
    const parsed=timing?performance.now():0;
    if(timing&&runBytes)timing.runBytes=runBytes;
    if(timing)timing.read=parsed-mark;
    requireTag(root.Regions && typeof root.Regions === 'object', '未找到 Litematic 的区域数据，请确认文件类型。');
    const entries = Object.entries(root.Regions);
    requireTag(entries.length > 0 && entries.length <= limits.regions, '区域数量必须在 1 至 '+limits.regions.toLocaleString('en-US')+' 之间。');
    let volume = 0, total = 0, sincePause = 0, scanned = 0, lastReport = 0;
    const regions = [], packed = [], entities = [], materials = new Map(), displayMaterials = new Map();
    let displayCount=0,compactCount=0,displayBytes=0;
    const displaySets=[];
    const stats = {lo:Infinity, hi:-Infinity, counts:new Float64Array(entries.length)};
    const scanBytes = entries.reduce((n,[,r])=>n+(r?.BlockStates?.byteLength||0),0);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const onMainThread = typeof document !== 'undefined';
    const pause = () => new Promise(resolve => setTimeout(resolve, 0));
    for (const [regionName, r] of entries) {
      const pos = xyz(r?.Position), signed = xyz(r?.Size);
      requireTag(validPos(pos) && validPos(signed) && signed.every(v => v !== 0), '区域尺寸或坐标无效。');
      const size = signed.map(Math.abs);
      const [sx, sy, sz] = size, cells = sx * sy * sz;
      volume += cells;
      requireTag(Number.isSafeInteger(volume) && volume <= MAX_BYTES*4,'区域体积与方块状态数据不匹配。');
      // Even when the selected corner is reversed, the packed array starts at the minimum corner.
      const origin = pos.map((v, k) => v + Math.min(0, signed[k] + 1));
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], origin[k]);
        hi[k] = Math.max(hi[k], origin[k] + size[k]);
      }
      const region = regions.length;
      regions.push({name: regionName, size, pos, origin, signedSize: signed});
      const palette = r.BlockStatePalette, states = r.BlockStates;
      requireTag(Array.isArray(palette) && palette.length && palette.length <= 1_048_576, '方块调色板缺失或无效。');
      const table = palette.map(entry => {
        requireTag(text(entry?.Name), '调色板中有无效的方块。');
        const name = id(entry.Name);
        return air.has(name) ? null : { name, props: entry.Properties || Object.create(null) };
      });
      const bits = Math.max(2, Math.ceil(Math.log2(table.length))), mask = (1 << bits) - 1;
      requireTag((states instanceof DataView || states instanceof StatePages) && states.byteLength >= Math.ceil(cells * bits / 64) * 8, '方块状态数组不完整。');
      const tileMap = new Map();
      const tiles = r.TileEntities || [], items = r.Entities || [];
      requireTag(Array.isArray(tiles) && Array.isArray(items), '区域实体数据无效。');
      for (const tile of tiles) {
        const [x, y, z] = xyz(tile);
        if (validPos([x,y,z]) && x >= 0 && y >= 0 && z >= 0 && x < sx && y < sy && z < sz) {
          tileMap.set((y * sz + z) * sx + x, tile.TileNBT || tile);
        }
      }
      for(const set of [items.displays,items.facing]){
        if(!set)continue;
        const bounds=regions[region];
        set.region=region;set.pos=pos;displaySets.push(set);
        displayCount+=set.count;compactCount+=set.count;displayBytes+=set.bytes;
        if(timing)timing.fastEntities=(timing.fastEntities||0)+set.fast;
        bounds.entityMin=set.lo.map((v,k)=>Math.min(bounds.entityMin?.[k]??Infinity,Math.floor(v+pos[k])));
        bounds.entityMax=set.hi.map((v,k)=>Math.max(bounds.entityMax?.[k]??-Infinity,Math.floor(v+pos[k])));
        stats.lo=Math.min(stats.lo,bounds.entityMin[1]);stats.hi=Math.max(stats.hi,bounds.entityMax[1]);
        stats.counts[region]+=set.count;
        for(const {name,props,count} of set.palette){
          if(air.has(name))continue;
          let entry=displayMaterials.get(name);
          if(!entry){
            entry={b:{name,props:props||Object.create(null),x:0,y:0,z:0,region},n:0,display:true};
            displayMaterials.set(name,entry);
          }
          entry.n+=count;
        }
      }
      for (const item of items) {
        const nbt = item?.EntityData || item;
        const xyzPos = item?.Pos || nbt?.Pos;
        if (!text(nbt?.id) || !Array.isArray(xyzPos) || xyzPos.length !== 3 || !xyzPos.every(Number.isFinite)) continue;
        const [x,y,z] = xyzPos.map((v, k) => v + pos[k]);
        requireTag(entities.length < limits.ordinary,'复杂实体超过 '+limits.ordinary.toLocaleString('en-US')+' 个，无法继续读取。');
        const name=id(nbt.id);
        if(name==='minecraft:block_display'){
          displayCount++;
          nbt.Pos=undefined;
          const state=nbt.block_state,block=text(state?.Name);
          if(block&&!air.has(id(block))){
            const key=id(block);
            let material=displayMaterials.get(key);
            if(!material){
              material={b:{name:key,props:state.Properties||Object.create(null),x:0,y:0,z:0,region},n:0,display:true};
              displayMaterials.set(key,material);
            }
            material.n++;
          }
        }

        const bounds=regions[region];
        bounds.entityMin??=[Infinity,Infinity,Infinity];bounds.entityMax??=[-Infinity,-Infinity,-Infinity];
        for(let k=0;k<3;k++){
          const coord=Math.floor(xyzPos[k]+pos[k]);
          bounds.entityMin[k]=Math.min(bounds.entityMin[k],coord);
          bounds.entityMax[k]=Math.max(bounds.entityMax[k],coord);
        }
        entities.push({x,y,z,name,region,nbt});
        stats.lo = Math.min(stats.lo, Math.floor(y)); stats.hi = Math.max(stats.hi, Math.floor(y));
        stats.counts[region]++;
      }
      const part = {origin, size, region, states, bits, mask, palette:table, tileMap, first:-1, last:-1, nonAir:0};
      packed.push(part);
      prepareRows(part,cells);
    }
    const counted=scanner&&scanBytes>=64*MiB&&packed.length>1?
        await scanner.finish(packed,scanBytes):null;
    for(const part of packed){
      const {origin,size:[sx,sy,sz],region,states,bits,palette:table}=part;
      const cells=sx*sy*sz;
      const prior=counted?.[region];
      const hits=prior?.hits||new Float64Array(table.length),initial=prior?.initial||new Float64Array(table.length);
      if(prior){
        part.nonAir=prior.nonAir;part.first=prior.first;part.last=prior.last;part.rows=prior.rows;
        if(prior.rims)part.rims=prior.rims;
        counted[region]=null;
      }
      const nPages=Math.ceil(cells*bits/(8*PAGE));
      if(!prior&&part.singleCode!=null)record(part,hits,initial,part.singleCode,0,cells);
      const scannedFast=part.singleCode!=null||(!prior&&!onMainThread&&packed.length===1&&typeof voxelCensus==='function'&&voxelCensus(part,hits,initial));
      for(let n=0;!prior&&!scannedFast&&n<nPages;n++){
        scanPage(part,n,cells,hits,initial);
        if(progress && Date.now()-lastReport>=140){
          lastReport=Date.now();
          progress('正在统计方块　'+Math.floor((scanned+n*PAGE)*100/scanBytes)+'% · 区域 '+(region+1)+' / '+entries.length);
        }
        if(onMainThread && ++sincePause>=5){sincePause=0;await pause()}
      }
      scanned+=states.byteLength;
      // Last-page fast paths must not pin a separate MiB per region when a
      // file contains thousands of small, non-word-aligned palettes.
      if(states.pages){states.last=-1;states.view=states.page=null}
      if (!part.nonAir) continue;
      stats.lo = Math.min(stats.lo, origin[1] + Math.floor(part.first / (sx * sz)));
      stats.hi = Math.max(stats.hi, origin[1] + Math.floor(part.last / (sx * sz)));
      total += part.nonAir;
      stats.counts[region] += part.nonAir;
      const used = [];
      for (let i = 0; i < table.length; i++) if (hits[i]) used.push(i);
      part.usedStates=used.length;
      if(part.nonAir===cells){
        part.filled=used;
        if(used.length===1)part.uniform=used[0];
      }
      used.sort((a,b) => initial[a] - initial[b]);
      for (const index of used) {
        const def = table[index];
        let item = materials.get(def.name);
        if (!item) {
          item = { b:blockAt(part, initial[index], def), n:0 };
          materials.set(def.name, item);
        }
        item.n += hits[index];
      }
    }
    const dims = xyz(meta.EnclosingSize);
    if(timing)timing.scan=performance.now()-parsed;
    const data = {
      name: text(meta.Name) || String(filename).split(/[\\/]/).pop().replace(/\.litematic$/i, '') || '未命名投影',
      author: text(meta.Author), description: text(meta.Description),
      created: numeric(meta.TimeCreated), modified: numeric(meta.TimeModified),
      version: numeric(root.Version), subVersion: numeric(root.SubVersion), dataVersion: numeric(root.MinecraftDataVersion),
      // Some writers clamp TotalVolume to INT_MAX or wrap it negative.
      volume: volume>2147483647 || meta.TotalVolume<0 ? volume : numeric(meta.TotalVolume,volume),
      totalBlocks: total>2147483647 || meta.TotalBlocks<0 ? total : numeric(meta.TotalBlocks,total),
      fileBytes,nbtBytes,gzip,
      size: validPos(dims) && dims.every(v => v > 0) ? dims : hi.map((v, i) => v - lo[i]),
      regions, entities, displayCount,textCount:entities.reduce((s,e)=>s+(e.name==='minecraft:text_display'),0),entityCount:entities.length+compactCount,ordinaryEntities:entities.length,displaySets
    };
    if(signatures)data.signatures=signatures;
    const pool=packed.find(r=>r.states?.pool)?.states.pool;
    data.residentBytes=displayBytes+(pool?pool.inline+Math.min(pool.packedLimit,pool.packedBytes):scanBytes);
    // Keep the entity list worker-local, even for display-only files with
    // almost empty block palettes. Only counters and the preview are cloned.
    // Keep the text payload and full block mesh together in the renderer.
    // Otherwise the UI builds a large object graph only to clone it back.
    const textHeavy=transferSmall&&total>=32768&&packed.some(part=>part.tileMap.size>=256);
    if (displayCount || textHeavy || forcePacked || total > PACKED_BLOCKS || volume > PACKED_CELLS || packed.some(part=>part.usedStates>4096)) {
      if(displayCount)stats.displayMaterials=[...displayMaterials.values()].sort((a,b)=>b.n-a.n||a.b.name.localeCompare(b.b.name));
      if (!Number.isFinite(stats.lo)) fail('投影中只有空气，没有可渲染的方块或实体。');
      stats.materials = [...materials.values()].sort((a,b) => b.n - a.n || a.b.name.localeCompare(b.b.name));
      return {...data, blocks:{length:total}, packed, stats};
    }
    if(transferSmall&&total>1024){
      const refs=new Uint32Array(total*2),parts=[];
      let pos=0;
      for(const r of packed){
        if(!r.nonAir)continue;
        const {states,bits,mask,palette,origin,size,region,tileMap}=r;
        const remap=new Uint32Array(palette.length),defs=[],start=pos;
        for(let i=r.first;i<=r.last;i++){
          const k=paletteAt(states,bits,mask,i),def=palette[k];
          if(!def)continue;
          if(!remap[k])remap[k]=defs.push(def);
          refs[pos*2]=i;refs[pos*2+1]=remap[k]-1;pos++;
        }
        parts.push({start,end:pos,origin,size,region,defs,tileMap});
      }
      requireTag(pos===total,'方块计数与投影内容不符。');
      stats.materials=[...materials.values()].sort((a,b)=>b.n-a.n||a.b.name.localeCompare(b.b.name));
      return {...data,blockWire:{refs,parts},stats};
    }
    const blocks = new Array(total);
    let at = 0;
    for (const r of packed) {
      if (!r.nonAir) continue;
      for (let i = r.first; i <= r.last; i++) {
        if (onMainThread && ++sincePause >= 1_000_000) {
          sincePause = 0;
          await pause();
        }
        const def = r.palette[paletteAt(r.states, r.bits, r.mask, i)];
        if (def) blocks[at++] = blockAt(r, i, def);
      }
    }
    return {...data, blocks};
  };
})();
