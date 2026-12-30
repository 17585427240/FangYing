"""Read-only independent NBT checks for the three local display stress samples."""
import struct, collections, gzip, pathlib, time, hashlib, json
import os
p=pathlib.Path(os.environ.get('FY_SAMPLES') or 'D:/QQ文件')
output=pathlib.Path(__file__).resolve().parents[1]/'outputs'/'tests'/'v162'
output.mkdir(parents=True,exist_ok=True)
marker=b'\x08\x00\x02id\x00\x17minecraft:block_display'
pos=b'\x09\x00\x03Pos\x06\x00\x00\x00\x03'
state=b'\x0a\x00\x0bblock_state\x08\x00\x04Name'
matrix=b'\x09\x00\x0etransformation\x05\x00\x00\x00\x10'
scale=b'\x09\x00\x05scale\x05\x00\x00\x00\x03'
trans=b'\x09\x00\x0btranslation\x05\x00\x00\x00\x03'
entities=b'\x09\x00\x08Entities\x0a'
def inspect(name):
 f=p/(name+'.litematic')
 t=time.perf_counter()
 n=0
 names,scales,zs,ratios,offsets=map(lambda _:collections.Counter(),range(5))
 lo=[1e10]*3;hi=[-1e10]*3
 atypical=misaligned=0
 amt=0
 with gzip.open(f,'rb') as g:
  data=g.read(4096);amt+=len(data)
  offset=data.index(entities)+len(entities)
  count=struct.unpack_from('>i',data,offset)[0]
  print(name,'declared',count,flush=True)
  data=data[offset+4:]
  while True:
   chunk=g.read(4194304);amt+=len(chunk)
   items=(data+chunk).split(marker)
   if not chunk:
    parts=items[1:]
   else:
    parts=items[1:-1];data=marker+items[-1]
   for item in parts:
    i=item.index(pos)+len(pos)
    x,y,z=struct.unpack_from('>ddd',item,i)
    k=item.index(state)+len(state);l=struct.unpack_from('>H',item,k)[0]
    mat=item[k+2:k+2+l]
    if matrix in item:
     m=struct.unpack_from('>16f',item,item.index(matrix)+len(matrix))
     sx,sy,sz=m[0],m[5],m[10];dx,dy,dz=m[3],m[7],m[11]
     if any(m[j] for j in [1,2,4,6,8,9,12,13,14]) or m[15]!=1:atypical+=1
     if (x*16)%1 or (y*16)%1 or (sx*16)%1 or (sy*16)%1:misaligned+=1
     ratios[(sz,z)]+=1
    else:
     sx,sy,sz=struct.unpack_from('>3f',item,item.index(scale)+len(scale))
     dx,dy,dz=struct.unpack_from('>3f',item,item.index(trans)+len(trans))
    if n<2 or n==count-1:print(n,mat,(x,y,z),(sx,sy,sz),(dx,dy,dz))
    names[mat]+=1
    scales[(sx,sy,sz)]+=1
    offsets[(dx,dy,dz)]+=1
    if len(zs)<10000 or z in zs:zs[z]+=1
    lo[0]=min(lo[0],x+dx);lo[1]=min(lo[1],y+dy);lo[2]=min(lo[2],z+dz)
    hi[0]=max(hi[0],x+dx+sx);hi[1]=max(hi[1],y+dy+sy);hi[2]=max(hi[2],z+dz+sz)
    n+=1
   if not chunk:break
 assert n==count,(n,count)
 print('count',n,'min',lo,'max',hi,'names',len(names),names.most_common(12),'scales',len(scales),scales.most_common(10),'offsets',len(offsets),offsets.most_common(2),'Z',len(zs),zs.most_common(4),'atypical',atypical,'misaligned',misaligned,'raw',amt,'seconds',time.perf_counter()-t,flush=True)
 h=hashlib.sha256(f.read_bytes()).hexdigest()
 (output/(name+'.json')).write_text(json.dumps(dict(name=name,sha256=h,bytes=amt,count=n,lo=lo,hi=hi,materials={k.decode():v for k,v in names.items()}),ensure_ascii=False,indent=2),encoding='utf8')
for name in ['Overdraw-262k','_test_overdraw_262k','小鸟游星野']:inspect(name)
