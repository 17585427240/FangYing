'use strict';
// Isolated worker for an independent band of an orthographic cutout image.
// The immutable brick dictionary is sent once per lane and reused on zoom.
function gridCPULane(){
  let grid,trace,width,scale,tx,ty,ss,guide;
  self.onmessage=e=>{
    try{
      if(e.data.grid){grid=e.data.grid;return}
      const {view,row,rows}=e.data;
      if(view){
        view.dense.grid=grid;
        trace=gridTracer(view,e.data.light);
        ({width,scale,tx,ty,ss,guide}=e.data);
      }
      const stride=width*ss,cols=Math.ceil(width/4);
      const depth=guide?new Float32Array(cols*Math.ceil(rows/4)).fill(-Infinity):null;
      const pixels=new Uint8ClampedArray(width*rows*4);
      const z=new Float32Array(stride*ss);
      const box=ss===1?null:new Uint8ClampedArray(stride*ss*4);
      for(let y=0;y<rows;y++){
        const offset=y*width*4,rgba=box||pixels.subarray(offset,offset+width*4);
        if(box)box.fill(0);
        if(depth&&!(y&3))z.fill(-Infinity);
        for(let j=0,i=0;j<ss;j++){
          const v=((row+y)*ss+j+.5-ty)/scale;
          for(let x=0;x<stride;x++)trace((x+.5-tx)/scale,v,rgba,z,i++);
        }
        if(depth&&!(y&3)){
          const base=(ss>>1)*(stride+1);
          for(let x=0;x<width;x+=4)depth[(y>>2)*cols+(x>>2)]=z[base+x*ss];
        }
        if(box){
          for(let x=0,k=offset;x<width;x++,k+=4){
            let r=0,g=0,b=0,n=0;
            for(let i=0;i<ss;i++)for(let j=0;j<ss;j++){
              const p=((i*width+x)*ss+j)*4;
              if(box[p+3]){r+=box[p];g+=box[p+1];b+=box[p+2];n++}
            }
            if(n){
              pixels[k]=r/n;pixels[k+1]=g/n;pixels[k+2]=b/n;pixels[k+3]=255*n/(ss*ss);
            }
          }
        }
      }
      self.postMessage({row,rows,pixels,depth},depth?[pixels.buffer,depth.buffer]:[pixels.buffer]);
    }catch(ex){self.postMessage({error:ex.message||'CPU 分块失败'})}
  };
}
function gridCPU(){
  const pool=[];
  let current=null,abort=null,disabled=false;
  function reset(){
    for(const w of pool)w.terminate();
    pool.length=0;current=null;
  }
  function clear(){abort?.();reset()}
  function create(grid,opts){
    if(current===grid&&pool.length)return;
    reset();
    const cores=navigator.hardwareConcurrency||4;
    const limit=(opts.boost?224:96)*1048576;
    const size=grid.cells.byteLength+grid.tiles.byteLength+3*1048576;
    const lanes=Math.min(cores-1,opts.boost?8:5,Math.floor(limit/size));
    if(lanes<2)return;
    const code=[gridCell,gridTracer].map(fn=>fn.toString()).join('\n')+
      '\nconst prepareGridView=v=>v.gridIndex;\n('+gridCPULane.toString()+')();';
    const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}));
    try{
      for(let i=0;i<lanes;i++){
        const worker=new Worker(url);
        pool.push(worker);
        worker.postMessage({grid});
      }
      current=grid;
    }finally{URL.revokeObjectURL(url)}
  }
  function band(frame,ctx,x,top,guide,job,report){
    return new Promise((resolve,reject)=>{
      const {width,ss}=frame,cols=Math.ceil(width/4);
      const stride=Math.max(4,Math.min(128,Math.floor(65536/(4*width*ss*ss))*4));
      let next=0,done=0,running=true;
      function finish(error){
        if(!running)return;
        running=false;abort=null;
        for(const w of pool)w.onerror=w.onmessage=w.onmessageerror=null;
        if(error)reject(error);else resolve();
      }
      abort=()=>{finish();reset()};
      function submit(w,init){
        if(next>=top)return;
        const row=next,rows=Math.min(top-row,stride);
        next+=rows;w.postMessage(init?{...frame,row,rows}:{row,rows});
      }
      for(const w of pool){
        w.onerror=w.onmessageerror=e=>{e.preventDefault?.();finish(Error(e.message||'CPU 工作线程不可用'))};
        w.onmessage=e=>{
          if(!running)return;
          if(job?.canceled){abort();return}
          const {error,pixels,depth,row,rows}=e.data;
          if(error){finish(Error(error));return}
          try{
            ctx.putImageData(new ImageData(pixels,width,rows),x,row);
            if(guide)guide.sections.push({row,rows,cols,depth});
            done+=rows;report(done/top);
            if(done===top){
              if(guide)guide.sections.sort((a,b)=>a.row-b.row);
              finish();
            }else submit(w,false);
          }catch(ex){finish(ex)}
        };
        submit(w,true);
      }
    });
  }
  async function render(scene,opts,width,top,ss,ctx,job,stats){
    if(disabled||typeof Worker!=='function'||scene.dense?.kind!=='grid')return false;
    const {grid,start,size,extra}=scene.dense;
    try{
      create(grid,opts);
      if(!pool.length)return false;
      const views=opts.dual?2:1,w=width/views;
      stats.ratios=[];stats.cpuWorkers=pool.length;stats.displayMode='grid';
      for(let i=0;i<views;i++){
        if(job?.canceled)return true;
        const proj=projectScene(scene,opts,opts.yaw+180*i,w*ss,top*ss,i);
        const {scale,tx,ty,view}=proj,guide=opts._guides?.[i];
        if(guide)guide.ss=ss;
        stats.ratios.push(proj.ratio);
        const {rx,rz,dx,dy,dz,nx,ny,nz}=view;
        const packet={rx,rz,dx,dy,dz,nx,ny,nz,gridIndex:prepareGridView(view),dense:{start,size,extra}};
        const frame={width:w,scale,tx,ty,view:packet,ss,guide:!!guide,light:opts.light};
        await band(frame,ctx,w*i,top,guide,job,p=>scene.progress?.(Math.floor((i+p)*100/views)));
      }
      return true;
    }catch(ex){
      clear();disabled=true;
      delete stats.cpuWorkers;
      if(opts._guides)opts._guides.length=0;
      console.warn('使用单线程体素追踪',ex.message);
      return false;
    }
  }
  return {render,clear,cancel:()=>abort?.()};
}
