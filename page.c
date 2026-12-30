// Lossless one-MiB page encoder, used only during streaming input. An entry
// is reused only after comparison of all 64 bytes. The JS reader uses the
// same packet format and can decode packets produced by either path.
typedef unsigned int u32;
typedef unsigned short u16;
typedef unsigned long long u64;
typedef unsigned char u8;
typedef u32 vec __attribute__((vector_size(16)));
#define API(x) __attribute__((export_name(#x)))
#define SIZE (1024*1024)
static u8 src[SIZE] __attribute__((aligned(16)));
static u8 dst[SIZE+32768] __attribute__((aligned(16)));
static u16 slots[32768];
API(input) unsigned input(void){return (unsigned)src;}
API(output) unsigned output(void){return (unsigned)dst;}
static inline u32 any(vec v){return v[0]|v[1]|v[2]|v[3];}
// Returns 0 for a constant page, -1 for a raw page, else the packed length.
API(seal) int seal(u32 n){
    if(!n||n>SIZE||(n&7))__builtin_trap();
    const u64 *words=(const u64*)src;
    const u64 value=words[0];
    // Solid and air-filled regions dominate huge repeated builds. Check
    // eight 128-bit vectors per branch, including both halves of the word.
    // The remainder still compares all final eight-byte groups exactly.
    u32 i=0;
    if(n>=128){
        const u32 lo=(u32)value,hi=(u32)(value>>32);
        const vec repeat={lo,hi,lo,hi};
        const vec *v=(const vec*)src;
        for(;i+16<=n/8;i+=16,v+=8){
            const vec a=(v[0]^repeat)|(v[1]^repeat)|(v[2]^repeat)|(v[3]^repeat);
            const vec b=(v[4]^repeat)|(v[5]^repeat)|(v[6]^repeat)|(v[7]^repeat);
            if(any(a|b))break;
        }
    }
    for(;i<n/8&&words[i]==value;i++){}
    if(i==n/8)return 0;
    if(n<16384)return -1;
    const u32 rows=(n+63)>>6,base=2*((rows+1)&~1u);
    if(n&63)__builtin_memset(src+n,0,rows*64-n);
    __builtin_memset(slots,0,sizeof(slots));
    u16 *codes=(u16*)dst;
    u32 count=0;
    for(i=0;i<rows;i++){
        const vec *v=(const vec*)(src+64*i);
        vec a=v[0],b=v[1],c=v[2],d=v[3];
        if(!any(a|b|c|d)){codes[i]=0;continue;}
        vec mixed=a*3u+b*13u+c*53u+d*211u;
        u32 key=((mixed[0]*31u+mixed[1])*31u+mixed[2])*31u+mixed[3];
        key=(key*2654435761u)>>17;
        u32 ref=slots[key];
        if(ref){
            const vec *q=(const vec*)(src+64*(ref-1));
            if(!any((a^q[0])|(b^q[1])|(c^q[2])|(d^q[3]))){
                codes[i]=codes[ref-1];continue;
            }
        }
        if(count*10>=rows*7)return -1;
        __builtin_memcpy(dst+base+64*count,v,64);
        codes[i]=++count;slots[key]=i+1;
    }
    if(rows&1)codes[rows]=0;
    return base+64*count;
}
