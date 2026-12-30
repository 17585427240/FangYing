'use strict';
// Native selection stays convenient for small files. On large files only the
// visible rows exist in the DOM, including while searching 65,536 regions.
const regionThreshold=256,regionRowHeight=50;
const regionDialog=$('regionPicker'),regionSearch=$('regionSearch'),regionList=$('regionMatches');
let regionHits=null,regionAt=-1,regionDrawStart=-1;
function selectRegion(region){
  if(!source||busy||region>=0&&!analysis.counts[region])return;
  if(regionDialog.open)regionDialog.close();
  if(opt.region===region)return;
  updateScene({region,cut:null,zoom:1,pan:[[0,0],[0,0]]});
}
function resetRegionPicker(){
  if(regionDialog.open)regionDialog.close();
  const menu=$('region'),button=$('findRegion'),many=source.regions.length>regionThreshold;
  menu.hidden=many;button.hidden=!many;
  $('regionLabel').htmlFor=many?'findRegion':'region';
  const items=document.createDocumentFragment();
  if(!many){
    items.append(new Option('全部区域','-1'));
    source.regions.forEach((r,i)=>{
      const label='区域 '+r.name+'　·　'+r.size.join(' × ');
      const item=new Option(label+(analysis.counts[i]?'':'（空）'),String(i));
      item.disabled=!analysis.counts[i];items.append(item);
    });
  }
  menu.replaceChildren(items);
  syncRegionPicker();
}
function syncRegionPicker(){
  const menu=$('region'),button=$('findRegion');
  if(!menu.hidden){menu.value=opt.region;return}
  const i=opt.region,r=source.regions[i];
  button.textContent=r?'#'+(i+1)+'　'+r.name:'全部区域（'+fmt(source.regions.length)+'）';
  button.title=r?button.textContent+' · '+r.size.join(' × '):'按名称或序号选择子区域';
}
function regionTotal(){return regionHits?regionHits.length:source.regions.length}
function regionIndex(j){return regionHits?regionHits[j]:j}
function renderRegionRows(force=false){
  if(!regionDialog.open)return;
  const start=Math.max(0,Math.floor(regionList.scrollTop/regionRowHeight)-3);
  if(!force&&start===regionDrawStart)return;
  regionDrawStart=start;
  const space=$('regionSpace'),total=regionTotal(),out=document.createDocumentFragment();
  const end=Math.min(total,start+Math.ceil(regionList.clientHeight/regionRowHeight)+7);
  const height=total*regionRowHeight;
  space.style.height=total?height+'px':'100%';
  regionSearch.removeAttribute('aria-activedescendant');
  if(!total){
    const empty=document.createElement('div');empty.className='nomatch';
    empty.textContent='没有找到匹配的子区域';out.append(empty);
  }
  for(let j=start;j<end;j++){
    const i=regionIndex(j),r=source.regions[i],count=analysis.counts[i];
    const row=document.createElement('div'),serial=document.createElement('span');
    row.id='reg-'+i;row.dataset.region=i;row.className='regItem';
    row.style.top=j*regionRowHeight+'px';row.setAttribute('role','option');
    row.setAttribute('aria-disabled',!count);row.setAttribute('aria-selected',i===opt.region);
    row.setAttribute('aria-setsize',total);row.setAttribute('aria-posinset',j+1);
    if(j===regionAt){row.classList.add('aim');regionSearch.setAttribute('aria-activedescendant',row.id)}
    serial.textContent='#'+(i+1);
    const body=document.createElement('div'),name=document.createElement('strong'),desc=document.createElement('small');
    name.textContent=r.name||'未命名区域';
    desc.textContent=r.size.join(' × ')+'　·　坐标 '+r.origin.join(', ');
    row.title=name.textContent+'　'+desc.textContent;
    const status=document.createElement('span');
    status.textContent=!count?'空区域':i===opt.region?'当前':'';
    body.append(name,desc);row.append(serial,body,status);out.append(row);
  }
  space.replaceChildren(out);
}
function showRegionFocus(center=false){
  const h=regionList.clientHeight,y=regionAt*regionRowHeight;
  if(center)regionList.scrollTop=Math.max(0,y-(h-regionRowHeight)/2);
  else if(y<regionList.scrollTop)regionList.scrollTop=Math.max(0,y);
  else if(y+regionRowHeight>regionList.scrollTop+h)regionList.scrollTop=y+regionRowHeight-h;
  renderRegionRows(true);
}
function filterRegions(){
  const q=regionSearch.value.trim().toLowerCase(),all=source.regions;
  regionHits=q?[]:null;
  if(/^#\d+$/.test(q)){
    const i=Number(q.slice(1))-1;
    if(i>=0&&i<all.length)regionHits.push(i);
  }else if(q){
    for(let i=0;i<all.length;i++)if(all[i].name.toLowerCase().includes(q))regionHits.push(i);
  }
  const total=regionTotal();
  $('regionResult').textContent=q?'匹配 '+fmt(total)+' / '+fmt(all.length):'共 '+fmt(total)+' 个子区域';
  regionAt=!q&&opt.region>=0?opt.region:0;
  while(regionAt<total&&!analysis.counts[regionIndex(regionAt)])regionAt++;
  if(regionAt>=total)regionAt=-1;
  $('regionSpace').style.height=total*regionRowHeight+'px';
  showRegionFocus(true);
}
$('findRegion').onclick=()=>{
  if(!source||busy||regionDialog.open)return;
  regionSearch.value='';regionDialog.showModal();filterRegions();regionSearch.focus();
};
$('regionClose').onclick=()=>regionDialog.close();
$('regionAll').onclick=()=>selectRegion(-1);
regionDialog.onclose=()=>{
  if(regionDialog.open)return;
  regionHits=null;regionDrawStart=-1;$('regionSpace').replaceChildren();
  regionSearch.removeAttribute('aria-activedescendant');
};
regionList.onscroll=()=>renderRegionRows();
regionSearch.oninput=filterRegions;
regionList.onclick=e=>{
  const row=e.target.closest('[data-region]');
  if(row)selectRegion(Number(row.dataset.region));
};
regionSearch.onkeydown=e=>{
  if(e.isComposing)return;
  if(e.key==='Enter'){
    e.preventDefault();if(regionAt>=0)selectRegion(regionIndex(regionAt));return;
  }
  const page=Math.max(1,Math.floor(regionList.clientHeight/regionRowHeight));
  const delta={ArrowUp:-1,ArrowDown:1,PageUp:-page,PageDown:page}[e.key];
  if(!delta||regionAt<0)return;
  e.preventDefault();
  const total=regionTotal();
  let j=clamp(regionAt+delta,0,total-1);
  while(j>=0&&j<total&&!analysis.counts[regionIndex(j)])j+=Math.sign(delta);
  if(j>=0&&j<total){regionAt=j;showRegionFocus()}
};
new ResizeObserver(()=>renderRegionRows(true)).observe(regionList);
