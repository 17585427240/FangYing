"""Emit valid deterministic gzip NBT at and immediately above 256 GiB.
Only the compressed files are written. The CRC uses Python's native zlib."""
from pathlib import Path
import sys,struct,zlib,time,shutil
base=Path(__file__).resolve().parents[1]/"outputs"/"tests"/"v161"
base.mkdir(parents=True,exist_ok=True)
unit=1<<20
limit=256<<30
fixed=bytes([0x55])*(16*unit)
def piece(b,end=False):
    obj=zlib.compressobj(6,zlib.DEFLATED,-15)
    return obj.compress(b)+obj.flush(zlib.Z_FINISH if end else zlib.Z_SYNC_FLUSH)
bulk=piece(fixed)
def field(s):
    b=s.encode('ascii')
    return struct.pack('>H',len(b))+b
def tag(t,k,v=b''):return bytes([t])+field(k)+v
def integer(k,n):return tag(3,k,struct.pack('>i',n))
def strings(k,s):return tag(8,k,field(s))
def xyz(name,x,y,z):
    return tag(10,name)+integer("x",x)+integer("y",y)+integer("z",z)+b'\0'
def block(k):return strings('Name','minecraft:'+k)+b'\0'
palette=tag(9,'BlockStatePalette',b'\x0a\0\0\0\2')+block('air')+block('hopper')
count=0
state=0
t=time.perf_counter()
def emit(data,encoded=None):
    global state,count
    file.write(piece(data) if encoded is None else encoded)
    state=zlib.crc32(data,state)
    count+=len(data)
positive=base/'exact-256.litematic'
negative=base/'over-256.litematic'
with positive.open('wb') as file:
    file.write(bytes.fromhex('1f8b08000000000000ff'))
    emit(tag(10,'')+integer('Version',6)+integer('MinecraftDataVersion',3953)+tag(10,'Metadata')+
         strings('Name','Reader test 256 GiB')+strings('Author','Test')+xyz('EnclosingSize',65536,256,65536)+b'\0'+tag(10,'Regions'))
    for i in range(32):
        x,y,z=16384,256,8192-int(i==31)
        size=x*y*z//4
        emit(tag(10,'r'+str(i))+xyz('Position',x*(i%4),0,8192*(i//4))+xyz('Size',x,y,z)+palette+
             tag(12,'BlockStates',struct.pack('>i',size//8)))
        n,tail=divmod(size,len(fixed))
        for j in range(n):emit(fixed,bulk)
        if tail:emit(fixed[:tail])
        emit(b'\0')
        if i%4==3:print(i+1,count,file.tell(),round(time.perf_counter()-t,3),flush=True)
    emit(b'\0')
    marker=tag(7,'Padding')
    remain=limit-count-len(marker)-4-1
    assert 0<remain<unit
    offset=file.tell()
    def finish(extra):
        pad=remain+extra
        suffix=marker+struct.pack('>i',pad)+bytes(pad)+b'\0'
        assert count+len(suffix)==limit+extra
        return piece(suffix,True)+struct.pack('<II',zlib.crc32(suffix,state),(count+len(suffix))&0xffffffff)
    file.write(finish(0))
with positive.open('rb') as src,negative.open('wb') as dst:
    while offset:
        data=src.read(min(4*unit,offset))
        assert data
        dst.write(data)
        offset-=len(data)
    dst.write(finish(1))
print("valid",limit,positive.stat().st_size,"over",limit+1,negative.stat().st_size)
print('expected cells',(65536*65536-16384)*256,"seconds",time.perf_counter()-t)
