const fs=require('node:fs'),path=require('node:path');
// Resolve local modules first, then look beside the installed Node distribution.
const resolveModule=name=>require.resolve(name,{paths:[__dirname,path.dirname(process.execPath)]});
const lucide=require(resolveModule('lucide'));
const file=rel=>path.join(__dirname,rel);
// Normalize before JSON.stringify so Windows checkouts embed identical WGSL strings.
const read=rel=>fs.readFileSync(file(rel),'utf8').replace(/\r\n/g,'\n');
const binary=rel=>fs.readFileSync(file(rel)).toString('base64');
const js=name=>read('src/js/'+name+'.js');
const css=name=>read('src/css/'+name+'.css');
const shader=name=>read('src/shaders/'+name+'.wgsl');
const template=fs.readFileSync(file('src/templates/frame.html'),'utf8');
let base=template.replace(/\r\n/g,'\n');
const lib=binary('assets/library.gz');
const icons={};
for (let name of new Set([...Array.from(base.matchAll(/data-i="(\w+)"/g),m=>m[1]),'Box','FileBox','Layers','Scaling','Shrink'])){
 const body=lucide[name].map(([tag,attrs])=>'<'+tag+' '+Object.entries(attrs).map(([k,v])=>k+'="'+v+'"').join(' ')+'/>').join('');
 icons[name]='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+body+'</svg>';
}
const license=fs.readFileSync(path.join(path.dirname(resolveModule('lucide/package.json')),'LICENSE'),'utf8').replace(/\r\n/g,'\n');
const kernel=binary('src/wasm/voxel.wasm');
const codec=binary('src/wasm/page.wasm');
const engine=['bulk','nbt','model','special','textDisplay','scene','voxel','display','displayRay','denseDisplay','facing','sheet','overlap','grid','gridCpu','columns','large','resolution','parallel','tiles','render','gpuPages','quality'].map(js).join('\n')+
  "\nglobalThis.fyVoxel='"+kernel+"';globalThis.fyPageCodec='"+codec+"';"+
  '\nglobalThis.fyColumnsWGSL='+JSON.stringify(shader('columns'))+';'+
  '\nglobalThis.fyDisplayWGSL='+JSON.stringify(shader('display'))+';'+
  '\nglobalThis.fyDenseWGSL='+JSON.stringify({facing:shader('dense')+shader('facing'),sheet:shader('dense')+shader('sheet'),overlap:shader('dense')+shader('overlap'),grid:shader('grid')})+';'+
  '\nglobalThis.fyQualityWGSL='+JSON.stringify(shader('quality'))+';';
const accel=['gpu','motion','queue','performance','power','navigation'].map(js).join('\n');
const blocks={'STYLE':['studio','meter','navigation'].map(css).join('\n'),'LIBRARY':"/*\n"+license+"\n*/\nconst library='"+lib+"', example="+read('assets/example.json')+",icons="+JSON.stringify(icons)+";\n",'ENGINE':engine,'UI':js('studio')};
blocks.ACCEL=accel;
blocks.UI+='\n'+js('regions');
for(const [key,value] of Object.entries(blocks)){
 if(/<\/script/i.test(value))throw Error('unsafe js');
 base=base.replace('/*'+key+'*/',()=>value);
}
// Since 1.6.1 this is a private WinForms resource. The released 1.6.0
// standalone page in outputs remains unchanged across desktop builds.
const out=file('client/Studio.html');
// Match the template's checkout convention without changing escaped shader text.
const html=template.includes('\r\n')?base.replace(/\n/g,'\r\n'):base;
if(!fs.existsSync(out)||fs.readFileSync(out,'utf8')!==html)fs.writeFileSync(out,html);
console.log(out,fs.statSync(out).size);
