// Local integer kernels for FangYing. No filesystem, threads or allocator.
// JS owns the palette/model resolver, NBT validation and all exported arrays.
typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;
#define API(x) __attribute__((export_name(#x)))
#define HOST(x) __attribute__((import_module("env"),import_name(#x)))
#define D 34
#define P (D*D)
#define MAX_TYPES 16384
#define MAX_PALETTE 65536
#define PAGE_BYTES (96*1024*1024)
#define AIR 2147483647
#define SIGN 2147483646
#define INVISIBLE 2147483645

struct Variant { int id; u32 ao, faces, layers; };
struct Type { int cull, family, full; u32 initialized[2]; };
struct Result {
    int used, maxID, adj, layers;
    int blocks, lx, ly, lz, hx, hy, hz;
    u32 faces;
};
static int grid[P*D], palette[MAX_PALETTE];
static u16 ownership[P*D];
static struct Type types[MAX_TYPES];
static struct Variant variants[MAX_TYPES][64];
static struct Result stats;
static u16 positions[32768];
static u32 ids[32768], occlusion[32768];
static u64 packed[PAGE_BYTES/8+1];
#define ONE_MB (1024u*1024u)
#define MAX_ROWS 131072u
static u8 codePage[ONE_MB+32768];
static u32 hits[MAX_PALETTE], firstSeen[MAX_PALETTE], rowMask[MAX_ROWS];
HOST(block) int block(int index);
HOST(sign) int signAt(int index,int x,int y,int z);
HOST(variant) void variant(int id,int mask,struct Variant *address);
API(address) unsigned address(int slot) {
    switch(slot){
    case 0:return (unsigned)grid;
    case 1:return (unsigned)ownership;
    case 2:return (unsigned)positions;
    case 3:return (unsigned)ids;
    case 4:return (unsigned)occlusion;
    case 5:return (unsigned)&stats;
    case 6:return (unsigned)packed;
    case 7:return (unsigned)palette;
    case 8:return (unsigned)codePage;
    case 9:return (unsigned)hits;
    case 10:return (unsigned)firstSeen;
    case 11:return (unsigned)rowMask;
    }
    return 0;
}
API(defineType) void defineType(int id,int faces,int family,int full){
    if((u32)id>=MAX_TYPES)__builtin_trap();
    types[id]=(struct Type){faces,family,full,{0,0}};
}
// NBT stores the 64-bit words in big endian byte order, packed LSB first.
// Swap once per job. Every <= 20-bit palette entry then needs just one
// unaligned 32-bit load, including entries crossing a 64-bit boundary.
API(prepare) void prepare(u32 size){
    if(size>PAGE_BYTES || (size&7))__builtin_trap();
    for(u32 i=0;i<size/8;i++)packed[i]=__builtin_bswap64(packed[i]);
    packed[size/8]=0;
}
// Lossless, local dictionary for a filled lattice of small, reused models.
// Each row of a 32^3 brick occupies exactly 'bits' native 32-bit words.
// A few sampled rows choose a bucket only. Equality always compares ALL
// rows in the original endian-corrected region, including the interior.
static int sameBrick(u32 a,u32 b,u32 stride,u32 layer,u32 bits){
    const u32 *p=(const u32 *)packed;
    for(u32 y=0;y<32;y++,a+=layer,b+=layer){
        for(u32 z=0,i=a,j=b;z<32;z++,i+=stride,j+=stride){
            u32 diff=0;
            for(u32 k=0;k<bits;k++)diff|=p[i+k]^p[j+k];
            if(diff)return 0;
        }
    }
    return 1;
}
API(bricks) int bricks(u32 sx,u32 sy,u32 sz,u32 bits){
    if(!sx||!sy||!sz||((sx|sy|sz)&31u)||bits<2||bits>8||
       sx>1048576||sy>1048576||sz>1048576||
       (u64)sx*sy*sz*bits>(u64)PAGE_BYTES*8)return -1;
    const u32 stride=(sx>>5)*bits,layer=stride*sz;
    const u32 *p=(const u32 *)packed;
    u32 *ids=(u32 *)codePage,n=0,used=0;
    __builtin_memset(hits,0,sizeof(hits));
    for(u32 y=0;y<sy;y+=32)for(u32 z=0;z<sz;z+=32)for(u32 x=0;x<sx;x+=32){
        u32 pos=y*layer+z*stride+(x>>5)*bits,h=0;
        for(u32 j=0;j<32;j+=3){
            const u32 i=pos+j*layer+((j*7)&31u)*stride;
            h=(h^p[i])*16777619u;
            h=(h^p[i+bits-1])*16777619u;
        }
        h=(h^(h>>16))&65535u;
        u32 id=hits[h];
        while(id&&!sameBrick(pos,firstSeen[id],stride,layer,bits))id=rowMask[id];
        if(!id){
            id=++used;
            firstSeen[id]=pos;
            rowMask[id]=hits[h];
            hits[h]=id;
        }
        ids[n++]=id-1;
    }
    return (int)used;
}
// For a full non-air palette one census of each verified brick suffices.
// Multiplicity gives the exact counts. The representative's original
// coordinates give the first occurrence of each state in NBT (Y,Z,X) order.
// Leave optional byte-per-cell bricks after the input for direct transfer.
API(brickCensus) int brickCensus(u32 sx,u32 sy,u32 sz,u32 bits,u32 colors,u32 byteLimit){
    if(!colors||colors>256)return -2;
    int unique=bricks(sx,sy,sz,bits);
    if(unique<=0)return -2;
    u32 cells=sx*sy*sz,num=cells>>15,bytes=(cells*bits)>>3;
    if((u32)unique*4>num*3)return -2;
    u32 *ids=(u32 *)codePage,initial[256];
    const u8 *data=(const u8 *)packed;
    const u32 mask=(1u<<bits)-1;
    const u32 store=(u32)unique*32768u<=byteLimit && (u32)unique*32768u<=PAGE_BYTES-bytes;
    u8 *dst=store?(u8 *)packed+bytes:0;
    __builtin_memset(rowMask,0,4*unique);
    __builtin_memset(initial,255,4*colors);
    __builtin_memset(hits,0,4*colors);
    for(u32 i=0;i<num;i++)rowMask[ids[i]]++;
    for(u32 k=0;k<(u32)unique;k++){
        u32 origin=firstSeen[k+1]*32/bits;
        const u32 weight=rowMask[k];
        for(u32 y=0;y<32;y++)for(u32 z=0;z<32;z++){
            u32 i=origin+(y*sz+z)*sx;
            for(u32 j=0,bit=i*bits;j<32;j++,bit+=bits){
                u32 raw;
                __builtin_memcpy(&raw,data+(bit>>3),4);
                u32 id=(raw>>(bit&7))&mask;
                if(id>=colors)return -1;
                if(i+j<initial[id])initial[id]=i+j;
                hits[id]+=weight;
                if(store)*dst++=(u8)id;
            }
        }
    }
    for(u32 id=0;id<colors;id++)firstSeen[id]=hits[id]?initial[id]:0;
    return store?unique:0;
}
// Decode 64-byte dictionary rows straight into the packed-state workspace.
// The caller checks the total state length before passing local page offsets.
API(unpack) int unpack(u32 pos,u32 n,u32 bytes){
    if(!n||n>ONE_MB||bytes>sizeof(codePage)||pos>PAGE_BYTES-ONE_MB)return 0;
    const u32 rows=(n+63u)>>6,base=2*((rows+1)&~1u);
    if(base>bytes)return 0;
    const u32 count=(bytes-base)/64;
    const u16 *keys=(const u16 *)codePage;
    u8 *dst=(u8 *)packed+pos;
    const u8 *src=codePage+base;
    for(u32 i=0;i<rows;i++,dst+=64){
        u32 c=keys[i];
        if(c>count)return 0;
        if(c)__builtin_memcpy(dst,src+(c-1)*64,64);
        else __builtin_memset(dst,0,64);
    }
    return 1;
}
// Statistics use exactly the same endian-corrected words as fill(). Only
// complete, bounded regions can use this path. Large global byte offsets
// and constant pages are still handled by the streaming reader.
API(census) int census(u32 cells,u32 sx,u32 sz,u32 bits,u32 colors,u32 rows){
    if(!sx||!sz||bits<2||bits>16||colors>MAX_PALETTE||rows>MAX_ROWS||
       (u64)cells*bits>(u64)PAGE_BYTES*8)return -2;
    __builtin_memset(hits,0,colors*4);
    __builtin_memset(firstSeen,0,colors*4);
    __builtin_memset(rowMask,0,rows*4);
    u32 mask=(1u<<bits)-1,tx=(sx+31)>>5,tz=(sz+31)>>5;
    const u8 *p=(const u8*)packed;
    u32 count=0,next=0,first=0,last=0;
    const int zeroAir=!palette[0];
    u32 step[8];
    for(u32 i=0;i<8;i++)step[i]=(32-i)/bits;
    for(u32 i=0,bit=0;i<cells;){
        u32 raw;
        __builtin_memcpy(&raw,p+(bit>>3),4);
        u32 shift=bit&7;
        if(!raw&&zeroAir){
            u32 run=step[shift];
            i+=run;bit+=run*bits;continue;
        }
        u32 n=(raw>>shift)&mask;
        if(n>=colors)return -1;
        if(palette[n]){
            if(!hits[n]++)firstSeen[n]=i;
            if(!count++)first=i;
            last=i;
            if(rows&&i>=next){
                const u32 line=i/sx,x=i-line*sx,y=line/sz,z=line-y*sz;
                const u32 code=((y>>5)*tz+(z>>5))*tx+(x>>5);
                if(code>=rows)return -2;
                rowMask[code]|=1u<<(y&31);
                u32 rest=32-(x&31);
                next=i+(sx-x<rest?sx-x:rest);
            }
        }
        i++;bit+=bits;
    }
    stats.lx=count?(int)first:-1;stats.hx=count?(int)last:-1;
    return (int)count;
}
API(fill) int fill(int sx,int sz,int x,int y,int z,int w,int h,int d,
                   int yMin,int yMax,int bits,int origin,u32 rows,int region){
    int x0=x>0?-1:0,x1=(x+w<sx?w+1:w);
    int z0=z>0?-1:0,z1=(z+d<sz?d+1:d);
    int y0=y>yMin?-1:yMin-y, y1=y+h<yMax?h+1:yMax-y;
    u32 active=rows|(rows>>1)|(rows<<1);
    int any=0,hidden=0;
    const u8 *data=(const u8*)packed;
    const u32 mask=(1u<<bits)-1;
    for(int a=y0;a<y1;a++){
        if(a>=0&&a<32&&!(active&(1u<<a)))continue;
        if((a<0&&!(rows&1))||(a==32&&!(rows&0x80000000u)))continue;
        for(int b=z0;b<z1;b++){
            int k=(a+1)*P+(b+1)*D+1+x0;
            u32 bit=origin+((a*sz+b)*sx+x0)*bits;
            for(int c=x0;c<x1;c++,k++,bit+=bits){
                u32 raw;
                __builtin_memcpy(&raw,data+(bit>>3),4);
                u32 n=(raw>>(bit&7))&mask;
                int id=palette[n];
                if(!id)id=palette[n]=block(n);
                if(id==AIR)continue;
                if(id==INVISIBLE){
                    if((u32)c<(u32)w&&(u32)b<(u32)d&&(u32)a<(u32)h)hidden++;
                    continue;
                }
                if(id==SIGN)id=signAt(n,x+c,y+a,z+b);
                any=1;
                grid[k]=id;
                if(region>=0)ownership[k]=region;
            }
        }
    }
    return (hidden<<1)|any;
}
static inline u32 ambient(const int *p) {
    // Offsets use exactly the same 27-bit mask as prepareCorners in scene.js.
    const int *a=p-P,*b=p+P;
    #define BIT(x,n) ((u32)((x)>0)<<(n))
    #define PLANE(g,n) (BIT(g[-D-1],n)|BIT(g[-D],n+1)|BIT(g[-D+1],n+2)|BIT(g[-1],n+3)|BIT(g[1],n+5)|BIT(g[D-1],n+6)|BIT(g[D],n+7)|BIT(g[D+1],n+8))
    return PLANE(a,0)|BIT(p[-D-1],9)|BIT(p[-D+1],11)|BIT(p[D-1],15)|BIT(p[D+1],17)|PLANE(b,18);
}
static inline int same(int n,int family){return n<0&&types[-n].family==family;}
// A full 32-block row fits one mask. Collect solid and occupied
// positions for the tile and halo in vectors, then visit only exposed
// cells. No assumptions about transparency are made for partial shapes.
typedef int i4 __attribute__((vector_size(16)));
typedef signed char i16 __attribute__((vector_size(16)));
static u32 solidRows[P],presentRows[P];
static inline void masks(int h,int d){
    for(int y=0;y<=h+1;y++)for(int z=0;z<=d+1;z++){
        int r=y*D+z;
        const int *p=grid+r*D+1;
        u32 positive=0,all=0;
        for(int k=0;k<32;k+=4){
            i4 v;
            __builtin_memcpy(&v,p+k,sizeof(v));
            positive|=(u32)__builtin_wasm_bitmask_i32x4(v>0)<<k;
            all|=(u32)__builtin_wasm_bitmask_i32x4(v!=0)<<k;
        }
        solidRows[r]=positive;presentRows[r]=all;
    }
}
static __attribute__((always_inline)) inline int meshImpl(int w,int h,int d,u32 rows,int region,int masked) {
    if(masked)masks(h,d);
    int used=0,blocks=0,max=0,lx=32,ly=32,lz=32,hx=-1,hy=-1,hz=-1;
    u32 faces=0,adj=0,layers=0;
    for(int y=0;y<h;y++){
        if(!(rows&(1u<<y)))continue;
        for(int z=0;z<d;z++){
            int line=(y+1)*P+(z+1)*D+1;
            u32 active=0;
            if(masked){
                const int r=(y+1)*D+z+1;
                const u32 occupied=presentRows[r];
                if(!occupied)continue;
                blocks+=__builtin_popcount(occupied);
                int a=__builtin_ctz(occupied),b=31-__builtin_clz(occupied);
                if(a<lx)lx=a;if(b>hx)hx=b;
                if(y<ly)ly=y;if(y>hy)hy=y;
                if(z<lz)lz=z;if(z>hz)hz=z;
                const u32 s=solidRows[r],left=(s<<1)|(grid[line-1]>0);
                const u32 right=(s>>1)|((u32)(grid[line+32]>0)<<31);
                const u32 covered=s&left&right&solidRows[r-1]&solidRows[r+1]&solidRows[r-D]&solidRows[r+D];
                active=occupied&~covered;
            }
            for(int n=0;masked?active!=0:n<w;n++){
                int x=masked?__builtin_ctz(active):n;
                if(masked)active&=active-1;
                int k=line+x;
                const int *p=grid+k;
                int value=*p;
                if(!masked){
                    if(!value||(region>=0&&ownership[k]!=region))continue;
                    blocks++;
                    if(x<lx)lx=x;if(x>hx)hx=x;
                    if(y<ly)ly=y;if(y>hy)hy=y;
                    if(z<lz)lz=z;if(z>hz)hz=z;
                }
                int id=value>0?value:-value;
                const struct Type *type=types+id;
                int key=(p[P]>0)|((p[-P]>0)<<1)|((p[-1]>0)<<2)|((p[1]>0)<<3)|((p[-D]>0)<<4)|((p[D]>0)<<5);
                if(key==63&&type->full)continue;
                int f=type->family;
                if(f){
                    key|=same(p[P],f)|(same(p[-P],f)<<1)|(same(p[-1],f)<<2)|(same(p[1],f)<<3)|(same(p[-D],f)<<4)|(same(p[D],f)<<5);
                }
                key&=type->cull;
                struct Variant *v=&variants[id][key];
                u32 bit=1u<<(key&31);
                if(!(type->initialized[key>>5]&bit)){
                    variant(id,key,v);
                    types[id].initialized[key>>5]|=bit;
                }
                if(v->id<0)continue;
                u32 ao=v->ao?ambient(p)&v->ao:0;
                adj|=ao;layers|=v->layers;faces+=v->faces;
                positions[used]=(y<<10)|(z<<5)|x;
                ids[used]=v->id;
                occlusion[used++]=ao;
                if(v->id>max)max=v->id;
            }
        }
    }
    stats=(struct Result){used,max,(int)adj,(int)layers,blocks,lx,ly,lz,hx,hy,hz,faces};
    return used;
}

API(mesh) int mesh(int w,int h,int d,u32 rows,int region,int fullCubes) {
    if(fullCubes&&w==32&&region<0)return meshImpl(w,h,d,rows,region,1);
    return meshImpl(w,h,d,rows,region,0);
}

// Once the mesh is complete, reuse its bounded scratch area to gather the
// visible quads of each model. Keep camera fitting in double precision and
// emit the exact opaque/translucent lists used by the GPU compute shader.
struct Box { double x0,y0,x1,y1; };
struct Quad { struct Box b; double depth; };
struct Shape { float x0,y0,x1,y1; u32 start,count,glass,layers; };
static inline void include(struct Box *a,struct Box b){
    if(b.x0<a->x0)a->x0=b.x0;
    if(b.y0<a->y0)a->y0=b.y0;
    if(b.x1>a->x1)a->x1=b.x1;
    if(b.y1>a->y1)a->y1=b.y1;
}
// Dense GPU views only need a face index and ten floats per visible
// quad. Compute facing, bounds and depth in f64 before the final cast.
// Static material, UV and ambient-occlusion data stay in the JS atlas.
struct Point3 { double x,y,z; };
struct Plane { struct Point3 origin,a,b,n; double blend; };
struct DrawQuad { float ox,oy,od,ax,ay,ad,bx,by,bd,depth; u32 face; };
static inline double low(double a){return a<0?a:0;}
static inline double high(double a){return a>0?a:0;}
API(transform) int transform(u32 faces,u32 extra,u32 keys,
     double rx,double rz,double dx,double dy,double dz,double nx,double ny,double nz){
    if((extra&7)||(keys&3)||extra+(u64)faces*(sizeof(struct Plane)+sizeof(struct DrawQuad))>PAGE_BYTES||
       keys<(u64)faces*sizeof(struct Quad)||keys+(u64)faces*4>extra)return -1;
    u8 *base=(u8*)packed;
    struct Quad *q=(struct Quad*)base;
    int *refs=(int*)(base+keys);
    const struct Plane *source=(const struct Plane*)(base+extra);
    struct DrawQuad *out=(struct DrawQuad*)(source+faces);
    u32 used=0;
    for(u32 i=0;i<faces;i++){
        const struct Plane *p=source+i;
        const struct Point3 v=p->n;
        refs[i]=0;
        if(v.x*nx+v.y*ny+v.z*nz<1e-8)continue;
        const struct Point3 o=p->origin,a=p->a,b=p->b;
        const double ax=a.x*rx+a.z*rz,ay=a.x*dx+a.y*dy+a.z*dz;
        const double bx=b.x*rx+b.z*rz,by=b.x*dx+b.y*dy+b.z*dz;
        if(__builtin_fabs(ax*by-ay*bx)<1e-10)continue;
        const double ox=o.x*rx+o.z*rz,oy=o.x*dx+o.y*dy+o.z*dz;
        const double od=o.x*nx+o.y*ny+o.z*nz,ad=a.x*nx+a.y*ny+a.z*nz,bd=b.x*nx+b.y*ny+b.z*nz;
        const double depth=od+(ad+bd)*.5;
        q[used]=(struct Quad){{ox+low(ax)+low(bx),oy+low(ay)+low(by),
                               ox+high(ax)+high(bx),oy+high(ay)+high(by)},depth};
        out[used]=(struct DrawQuad){ox,oy,od,ax,ay,ad,bx,by,bd,depth,i};
        refs[i]=(p->blend?-1:1)*(int)(used+1);
        used++;
    }
    return (int)used;
}
API(project) int project(u32 kinds,u32 length,u32 faces){
    if((u64)kinds*68+(u64)faces*44+(u64)length*8+36>PAGE_BYTES)return -1;
    const struct Quad *quads=(const struct Quad *)packed;
    struct Box *rect=(struct Box *)(quads+faces);
    struct Box *total=rect+kinds;
    struct Shape *out=(struct Shape *)(total+1);
    const int *refs=(const int *)(out+kinds);
    const u32 *offset=(const u32 *)(refs+faces);
    const u32 *indices=offset+kinds+1;
    u32 *order=(u32 *)(indices+length);
    const double inf=__builtin_inf();
    struct Box empty={inf,inf,-inf,-inf};
    struct Box all=empty;
    u32 used=0,blend=0,glass[64];
    for(u32 i=0;i<kinds;i++){
        const u32 start=used,end=offset[i+1];
        struct Box box=empty;
        u32 count=0;
        for(u32 j=offset[i];j<end;j++){
            int code=refs[indices[j]];
            if(!code)continue;
            u32 id=__builtin_abs(code)-1;
            include(&box,quads[id].b);
            if(code>0)order[used++]=id;
            else{
                if(count==64)return -1;
                u32 k=count++;
                while(k&&quads[glass[k-1]].depth>quads[id].depth){
                    glass[k]=glass[k-1];k--;
                }
                glass[k]=id;
            }
        }
        rect[i]=box;
        if(box.x0==inf){
            out[i]=(struct Shape){0,0,0,0,start,0,0,0};
            continue;
        }
        out[i]=(struct Shape){box.x0,box.y0,box.x1,box.y1,start,used-start,used,count};
        for(u32 j=0;j<count;j++)order[used++]=glass[j];
        blend|=count;
        include(&all,box);
    }
    *total=all;
    return (int)((used<<1)|(blend!=0));
}
