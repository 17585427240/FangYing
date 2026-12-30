const fs=require('fs'),path=require('path'),lucide=require('lucide');
const read=x=>fs.readFileSync(path.join(__dirname,x),'utf8');
let base=read('frame.html'),lib=fs.readFileSync(__dirname+'/library.gz').toString('base64');
const icons={};
for (let name of new Set([...Array.from(base.matchAll(/data-i="(\w+)"/g),m=>m[1]),'Box','FileBox','Layers','Scaling','Shrink'])){
 const body=lucide[name].map(([tag,attrs])=>'<'+tag+' '+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join('');
 icons[name]='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+body+'</svg>';
}
const license=fs.readFileSync(require.resolve('lucide/package.json').replace('package.json','LICENSE'),'utf8');
const kernel=fs.readFileSync(__dirname+'/voxel.wasm').toString('base64');
const codec=fs.readFileSync(__dirname+'/page.wasm').toString('base64');
const engine=['bulk','nbt','model','special','scene','voxel','display','displayRay','denseDisplay','sheet','overlap','grid','gridCpu','columns','large','resolution','parallel','tiles','render','quality'].map(x=>read(x+'.js')).join('\n')+
  "\nglobalThis.fyVoxel='"+kernel+"';globalThis.fyPageCodec='"+codec+"';"+
  '\nglobalThis.fyColumnsWGSL='+JSON.stringify(read('columns.wgsl'))+';'+
  '\nglobalThis.fyDisplayWGSL='+JSON.stringify(read('display.wgsl'))+';'+
  '\nglobalThis.fyDenseWGSL='+JSON.stringify({sheet:read('dense.wgsl')+read('sheet.wgsl'),overlap:read('dense.wgsl')+read('overlap.wgsl'),grid:read('grid.wgsl')})+';'+
  '\nglobalThis.fyQualityWGSL='+JSON.stringify(read('quality.wgsl'))+';';
const accel=['gpu','motion','queue','performance','power','navigation'].map(x=>read(x+'.js')).join('\n');
const blocks={'STYLE':read('studio.css')+'\n'+read('meter.css')+'\n'+read('navigation.css'),'LIBRARY':"/*\n"+license+"\n*/\nconst library='"+lib+"', example="+read('example.json')+",icons="+JSON.stringify(icons)+";\n",'ENGINE':engine,'UI':read('studio.js')};
blocks.ACCEL=accel;
blocks.UI+='\n'+read('regions.js');
for(const [key,value] of Object.entries(blocks)){
 if(/<\/script/i.test(value))throw Error('unsafe js');
 base=base.replace('/*'+key+'*/',()=>value);
}
// Since 1.6.1 this is a private WinForms resource. The released 1.6.0
// standalone page in outputs remains unchanged across desktop builds.
const out=path.join(__dirname,'client/Studio.html');
fs.writeFileSync(out,base);
console.log(out,fs.statSync(out).size);
