"""Verify the Windows executable and create the client-only release archive."""
from pathlib import Path
import hashlib, struct, zipfile

root = Path(__file__).resolve().parents[1]
out = root / 'outputs'
qa = out / 'tests' / 'v162'
version = '1.6.2'
exe = out / f'方映投影渲染器-{version}.exe'
manual = out / f'方映{version}-使用说明.txt'
archive = out / f'方映{version}-客户端.zip'
payload = (root / 'client' / 'Studio.html').read_bytes()
binary = exe.read_bytes()
assert binary[:2] == b'MZ'
pe = struct.unpack_from('<I', binary, 0x3c)[0]
assert binary[pe:pe+6] == b'PE\x00\x00\x64\x86', 'expected Windows x64'
assert payload in binary
for token in ['256 GiB', '65,536', '方映 1.6.2', 'fyRunReader', 'regionLookup', 'makeGridScene', 'gridCPULane', 'gridSample', 'compileSheet', 'compileOverlap', 'DisplayRecords', 'filterRegions',
              'window.__fyCanOpen', 'memoryManager', '全景导航', '26.4.1']:
    assert token.encode() in payload, token
for token in ['16 GiB 读取上限', '实体超过 25 万读取上限', '方映 1.6.1','4096 个区域','1.6.0 · 投影渲染器']:
    assert token.encode() not in payload, token
for token in ['256 GiB', '65,536', 'WebView2', '1.6.2', '显示全部区域', '16,777,216', '体素追踪']:
    assert token in manual.read_text(encoding='utf-8-sig')
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
frozen = out / '方映投影渲染器.html'
if frozen.exists():
    assert sha(frozen)=='18ca0c9640dbcc4fae6671f4c38d9944432d0f143ae4e2ae486a66e704cc29d8'
    print('PASS archived standalone release unchanged')
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for path in [exe,manual]: z.write(path,path.name)
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    assert z.namelist()==[exe.name,manual.name]
    for path in [exe,manual]: assert z.read(path.name)==path.read_bytes()
qa.mkdir(parents=True, exist_ok=True)
text=''.join(sha(p)+'  '+p.name+'\n' for p in [exe,manual,archive])
(qa/'SHA256SUMS.txt').write_text(text,encoding='utf-8')
print(text,end='')
print('PASS Windows x64, embedded resources, client-only ZIP, verified extracted files')
