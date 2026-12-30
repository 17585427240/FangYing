const fs=require('node:fs'),path=require('node:path');
const sharp=require(require.resolve('sharp',{paths:[__dirname,path.dirname(process.execPath)]}));
const {outputDir}=require('./paths.cjs');
async function read(name){
 const p=fs.readFileSync(path.join(outputDir('v162'),name+'.log'),'utf8').split('\n')[0].trim();
 return sharp(path.join(p,'render-check.png')).removeAlpha().raw().toBuffer({resolveWithObject:true});
}
(async()=>{
 const [a,b]=await Promise.all(process.argv.slice(2,4).map(read));
 if(a.info.width!==b.info.width||a.info.height!==b.info.height)throw Error('dimension mismatch');
 const pixels=a.info.width*(+process.argv[4]||a.info.width/2);
 const hist=new Uint32Array(256);
 let error=0,mask=0,nonzero=0;
 for(let i=0;i<pixels*3;i+=3){
   let x=false,y=false;
   for(let k=i;k<i+3;k++){
    const delta=Math.abs(a.data[k]-b.data[k]);
    error+=delta;hist[delta]++;
    x||=!!a.data[k];y||=!!b.data[k];
   }
   if(x!==y)mask++;
   if(x||y)nonzero++;
 }
 const percentiles=[.5,.95,.99,.999,.9999,1].map(p=>{
   let n=0;
   for(let i=0;i<hist.length;i++)if((n+=hist[i])>=pixels*3*p)return i;
 });
 console.log(a.info.width,pixels,{errorMean:error/pixels/3,mask,nonzero,percentiles});
})().catch(e=>{console.error(e);process.exitCode=1})
