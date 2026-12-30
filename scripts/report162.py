"""Summarise only verified, isolated desktop smoke runs of the shipped client."""
from pathlib import Path
from statistics import median
from hashlib import sha256
from zipfile import ZipFile
from datetime import datetime
import json, re

root = Path(__file__).resolve().parents[1]
out = root / 'outputs'
qa = out / 'tests' / 'v162'
binary = out / '方映投影渲染器-1.6.2.exe'
with ZipFile(out / '方映1.6.2-客户端.zip') as z:
    assert z.read(binary.name)==binary.read_bytes()
    assert z.testzip() is None and len(z.namelist())==2
    manual=out / '方映1.6.2-使用说明.txt'
    assert z.read(manual.name)==manual.read_bytes()
assert (qa/'release-check'/binary.name).read_bytes()==binary.read_bytes()
release_smoke=max((qa/'release-check').glob('FangYingCheck-*/result.log'),key=lambda p:p.stat().st_mtime)
demo=release_smoke.read_text(encoding='utf-8-sig')
assert 'Exit 0' in demo and 'Validated exported PNG 1024 x 731' in demo
counts=json.loads((qa/'checked-counts.json').read_text(encoding='utf-8'))

def loaded(key):
    log=(qa / ('final-'+key+'.log')).read_text(encoding='utf-8-sig').splitlines()
    local=Path(log[0])
    text=(local/'result.log').read_text(encoding='utf-8-sig')
    assert 'Exit 0' in text and 'Stable canvas pixels OK' in text,key
    def entry(prefix):
        line=next(row for row in text.splitlines() if prefix in row)
        return json.loads(line.split(': ',1)[1])
    n=entry('Input file imported')
    if key in counts:
        c=counts[key]
        assert n[4]==c['n'] and n[5]==c['visible']==n[4]-sum(c['skip'].values()),(key,n,c)
    else:
        assert n[4]==n[5],(key,n)
    assert n[7]==n[8],(key,n)
    size=re.search(r'Validated exported PNG (\d+) x (\d+)',text).groups()
    image=(local/'render-check.png').read_bytes()
    assert image.startswith(b'\x89PNG') and int.from_bytes(image[16:20],'big')==int(size[0]) and int.from_bytes(image[20:24],'big')==int(size[1])
    ph,first=entry('Load profile and first')
    png=entry('PNG profile')
    rot=entry('After rotation')
    for value in [first,rot,png]:
        assert value['backend']==('cpu' if key=='compat' else 'webgpu'),(key,value)
    status=entry('Performance strip').splitlines()
    print(key, int(n[4]),n[7],status[1],round(rot['elapsed'],1),status[5],'×'.join(size))
    if key.startswith('tuff'):
        assert entry('Zoomed single view')[1]['ss']==2 and png['ss']==2
        assert entry('Camera and dimensions')==[45,35.26439,256,True,[[0,0],[0,0]],3000,1387,[4096,2152,1894]]
        assert first['displayMode']=='grid' and first['bytes']==17924160 and n[4]==1073741824 and n[6]==57856350213
        assert ph['gridCount']==543 and ph['reusedBricks']==32768
    if key in ['over','sheet','test']:
        assert 'Selected display material:' in text and 'Display slice:' in text and 'All display entities restored:' in text
    return dict(key=key,count=int(n[4]),region=n[2],ents=n[7],load=status[1],rot=rot['elapsed'],zoom=status[5],
        render=png['elapsed'],encode=png['encode'],size=' × '.join(size),text=text,digest=sha256(image).hexdigest(),ph=ph)

def human(s):
    return s.replace(' ms',' 毫秒').replace(' s',' 秒')

t=[loaded(k) for k in ('tuff','tuff2','tuff3')]
assert len({j['digest'] for j in t})==1
assert t[0]['digest']==sha256((out/'TuffViewer-1.6.2-局部4K.png').read_bytes()).hexdigest()
assert 'Camera history restored' in t[1]['text'] and 'Superseded close-up' in t[0]['text']
cpu=loaded('compat')
assert 'Superseded close-up' in cpu['text'] and '"cpuWorkers":7' in cpu['text']
match=loaded('match')
camera=lambda run:re.search(r'Camera and dimensions: (.*)',run['text'])[1]
assert camera(cpu)==camera(match) and cpu['size']==match['size']=='1024 × 585'
compare=(qa/'match1024.log').read_text(encoding='utf-8-sig')
assert '1024 528384' in compare and 'percentiles: [ 0, 0, 1,' in compare
assert 'mask: 73,' in compare and 'errorMean: 0.0761' in compare
head='''# 方映 1.6.2 客户端实测

## TuffViewer_DDA_Hell_20MB.litematic

测试使用 Windows x64 客户端、AMD Radeon RX 7900 XTX、31,801 MiB 系统内存和 WebView2 159.0.4402.78。每次新建独立的客户端测试目录，直接读取同一份原投影，没有复用上一次的模型。系统磁盘缓存和硬件负载会影响时间。

文件大小为 19,503,606 字节，展开后为 805,409,103 字节。16 个子区域共 **1,073,741,824 个非空气方块**。旧版截图显示载入耗时 60.61 秒，放大后已等待 20.36 秒，当时高清图仍未完成。后者只代表已等待的时间。

每次从默认双视图开始，再切到单视图铺满窗口，水平角 45°、俯仰角 35.26439°、缩放 25,600%。窗口客户区 2560 × 1369，输出为 4096 × 2152，采用 WebGPU 四次采样。与截图相同的视角用于放大和导出。

| 测试 | 读取和统计 | 构建 | 首张高清 | 放大后高清 | PNG 绘制 | PNG 编码 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
'''
for i,r in enumerate(t,1):
    p=r['ph']
    head+=f"| 第 {i} 次 | {p['read']+p['scan']:.1f} 毫秒 | {p['build']:.1f} 毫秒 | {human(r['load'])} | {human(r['zoom'])} | {r['render']:.1f} 毫秒 | {r['encode']:.1f} 毫秒 |\n"
def duration(s):
    return float(s.split()[0])*(1 if s.endswith(' ms') else 1000)
loadtime=median(duration(r['load']) for r in t)
zoomtime=median(duration(r['zoom']) for r in t)
head+=f"\n三次中位数为 **{loadtime/1000:.2f} 秒载入**、**{zoomtime:.1f} 毫秒完成放大后的高清渲染**。\n"
head+='\n首张高清从打开投影计时，包含读取、构建、显卡准备和画面显示，不含程序及运行时启动。放大耗时取自性能面板，包含排队。PNG 绘制和编码分别计时，不含选择保存位置及写盘。三份 PNG 的全部字节一致。\n'
def launch_seconds(log):
    def stamp(label):
        return datetime.strptime(next(line[:12] for line in log.splitlines() if label in line),'%H:%M:%S.%f')
    return (stamp('Stable canvas pixels OK')-stamp('Startup')).total_seconds()%86400
launch=[launch_seconds(r['text']) for r in t]
head+="\n如果直接把投影交给 EXE 打开，从客户端写入启动日志算到确认首张高清图时，三次分别用了 "+"、".join(f"{s:.2f} 秒" for s in launch)+f"。中位数 **{median(launch):.2f} 秒**，已包含 WebView2 初始化和测试程序轮询时间。\n"
head+='\n[放大后的性能面板](TuffViewer-1.6.2-256倍实测.png) · [查看 4K 成图](TuffViewer-1.6.2-局部4K.png)\n'
head+='''
### 加速方法

- 若将全部方块按模型展开，会产生约 579 亿个面。新路径在统计时比较完整的 32 × 32 × 32 分块，32,768 块在各区域内去重后保留 543 份。显卡上的常驻方块索引和数据合计约 17.1 MiB，未计渲染目标、贴图和其他进程开销。
- 在高清绘制中，显卡按视线查找原始方块及其可见纹理。侧视时，只有上一整块查找完且相邻数据完全一致才会跳过重复计算。移动中的快速外观仅用于交互。
- 已抽查原文件 1,048,576 个方块位置。用原文件中的模型另做 24 组常规光栅化对照，检查前景轮廓和遮挡深度。另用 38,400 条视线核对侧视加速与逐格遍历结果。
- 已验证连续切换视角、取消过时的渲染、缩小后平移、定点旋转、恢复视角、红石增强、单区域和单层。CPU 兼容模式在较小的 1366 × 768 窗口使用了 7 个工作线程，成功导出 PNG。
- 另在同一 1366 × 768 窗口尺寸下，用 CPU 和 WebGPU 各导出一张 1024 × 585 的同视角局部图。只比较顶部 1024 × 516 的模型区域，按 0 至 255 统计 RGB 各通道的绝对差，平均为 0.076，99% 不超过 1。两种方式在 73 个像素上对是否为纯黑色给出了不同结果。

这项体素加速适用于能按整块划分、重复度高、填满方块且模型满足几何与透明度要求的投影。其他文件仍按结构选择分块绘制、漏斗盘重复层加速、像素画分层渲染或重叠玻璃合成。不同文件和硬件无法保证相同耗时。

## 其他实际投影

以下均为独立进程的单次实测，窗口为 1366 × 768。像素画默认正面打开，旋转测试为斜侧视角，其他项目旋转 90°。旋转时间取高清渲染器记录，未计入测试程序轮询时间。

| 文件 | 普通方块 | 方块展示实体 | 首张高清 | 旋转后绘制 | 导出尺寸 |
| --- | ---: | ---: | ---: | ---: | --- |
'''
rows = [
    ('over','Overdraw-262k',4096,262144),
    ('test','_test_overdraw_262k',4096,262144),
    ('sheet','小鸟游星野',0,5920340),
    ('art','HaTOOhTWUAA-detail',0,199447),
    ('block','blockscope-stress-max',260,120000),
    ('disk','10 MiB 漏斗盘',40604048800,0),
    ('disk50','50 MiB 漏斗盘',210537638080,0),
    ('gugong','故宫 (1)',476584022,0),
    ('000001','000001',9392707,0),
    ('dark','Dark 牌弱加载盾构机',269,0),
]
for key,name,blocks,entities in rows:
    r=loaded(key)
    assert (r['count'],r['ents'])==(blocks,entities), (key,r['count'],r['ents'])
    if key=='dark':
        for phrase in ['Cancelled and retained original model','Bad CRC rejected and retained original model','Limit rejected and retained original model']:
            assert phrase in r['text']
    head+=f"| {name} | {blocks:,} | {entities:,} | {human(r['load'])} | {r['rot']:.1f} 毫秒 | {r['size']} |\n"
stack=loaded('stack')
assert stack['ents']==524289

def logtext(tag):
    return (qa / (tag+'.log')).read_text(encoding='utf-8-sig')

assert 'NBT 列表无效或过长' in logtext('baseline') and logtext('baseline').count('实体超过 25 万读取上限')==2
assert 'PASS all requested checks' in logtext('boundary')
assert '256 GiB + 1 byte' in logtext('boundary')
assert logtext('check-guards162').count('seen: 524289')==2
assert logtext('check-reader162').count('PASS')==3
assert logtext('check-gridRef162').count('mask: 0, diff: 0, z: 0,')==24
assert 'wire top 38400' in logtext('check-axisGrid162')
assert logtext('check-over162').count('PASS exhaustive ray comparison 384')==2
assert 'PASS all rectangles' in logtext('check-sheet162')
assert 'PASS exact per-index counts' in logtext('check-census162')
assert counts['gugong']['skip']=={'minecraft:barrier':11256, 'minecraft:moving_piston':12}
assert counts['000001']['skip']=={'minecraft:barrier':389,'minecraft:light':12250,'minecraft:structure_void':412,'minecraft:moving_piston':4675}
repeat=(Path(logtext('repeat-000001').splitlines()[0])/'result.log').read_text(encoding='utf-8-sig')
assert 'Exit 0' in repeat and r'载入\n2.20 s\n' in repeat
head+="""
### 方块统计与展示实体

- 故宫的原始计数比可见数多 11,268，其中有 11,256 个屏障和 12 个移动中的活塞。000001 的差值为 17,726，其中有 12,250 个光源、4,675 个移动中的活塞、412 个结构空位和 389 个屏障。两份文件的差额都与默认隐藏的材质逐项相符。000001 用另一个新进程复测为 2.20 秒，表中保留第一次读数。
- 在 1.6.1 的读取器上复现了“实体超过 25 万读取上限”和“NBT 列表无效或过长”。1.6.2 在两份重叠玻璃和小鸟游星野文件中读取的数量、材质和坐标范围均与独立解析结果吻合。已在正式版验证选择材质、剖切和恢复整个投影。
- 两份玻璃投影合计用 768 条视线与逐个实体检测结果对照。另用 524,289 层互不相交的玻璃测试两个遍历方向，在客户端中成功导出 PNG。
- 全部区域的实体列表总上限为 16,777,216 条。未走紧凑存储的其他实体最多 100 万条。复杂变换、模型和实际内存仍有各自的限制。常规方块与展示实体分开计数。

### 文件边界与交付验证

- 用构造文件测试了恰好 256 GiB 的解压读取、超过 4 GiB 的单个数组、65,536 个子区域，以及超限 1 字节和超出 1 个区域时的拒绝行为。这些是读取边界，图形渲染能力取决于模型及可用资源。
- 在客户端打开盾构机后，分别取消载入、导入校验损坏文件、尝试导入展开超过 256 GiB 的文件。三次均保留原投影，随后成功导出 4096 × 2809 的 PNG。
- 可分发的 ZIP 只含 Windows x64 客户端和使用说明。已校验压缩包内容、独立解压并启动其中的程序，内置示例旋转和 1024 × 731 的 PNG 导出均通过。运行需要 Microsoft Edge WebView2。
"""
head+="\n### SHA-256 文件校验\n\n"
for line in (qa/'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
    digest,name=line.split('  ',1)
    assert sha256((out/name).read_bytes()).hexdigest()==digest
    head+=f"- {name}　{chr(96)}{digest}{chr(96)}\n"
head+=f"- TuffViewer-1.6.2-局部4K.png　{chr(96)}{t[0]['digest']}{chr(96)}\n"
path=out/'方映1.6.2-客户端实测.md'
path.write_text(head,encoding='utf-8')
print('PASS',path)
