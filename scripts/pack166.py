"""Build and verify the local, client-only FangYing 1.6.6 ZIP."""
from pathlib import Path
from hashlib import sha256
from struct import unpack_from
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'outputs'
VERSION = '1.6.6'
EXE = OUT / f'方映投影渲染器-{VERSION}.exe'
MANUAL = OUT / f'方映{VERSION}-使用说明.txt'
ARCHIVE = OUT / f'方映{VERSION}-客户端.zip'
CHECKSUMS = OUT / f'方映{VERSION}-校验.txt'


def require(value, message):
    if not value:
        raise ValueError(message)


def main():
    payload = (ROOT / 'client' / 'Studio.html').read_bytes()
    binary = EXE.read_bytes()
    require(len(binary) > 64 and binary[:2] == b'MZ', 'Expected an executable')
    pe = unpack_from('<I', binary, 0x3c)[0]
    require(binary[pe:pe + 6] == b'PE\x00\x00\x64\x86', 'Expected Windows x64')
    require((VERSION + '.0').encode('utf-16le') in binary, 'Check file version')
    require(payload in binary, 'Rebuild the EXE with the current embedded renderer')
    for token in [f'方映 {VERSION}', '极速 · 大缓存', '256 GiB', '65,536', '26.4.1',
                  'fyRunReader', 'memoryManager', 'DisplayRecords', 'resolveOpaque',
                  'meshCatalogue', 'armorStand', '普通实体', 'layersPlan',
                  'makePieceEncoder', 'readPiece', 'gpuStripPlan', 'windowBuffer', 'readRunTile',
                  'makeTextCompiler', 'orientTextFace', 'minecraft:text_display', 'textDisplays', 'textBackground',
                  'FacingRecords', 'projectFacing', 'paintFacing', 'overlapCompact', 'viewPeakBytes', '实际普通方块']:
        require(token.encode() in payload, f'Missing embedded feature: {token}')
    for token in ['16 GiB 读取上限', '实体超过 25 万读取上限', '方映 1.6.5', 'FangYing-PerfTrial']:
        require(token.encode() not in payload, f'Stale release content: {token}')
    text = (ROOT / 'docs' / MANUAL.name).read_text(encoding='utf-8-sig')
    for token in [VERSION, EXE.name, '256 GiB', '65,536', '16,777,216', 'WebView2',
                  '体素追踪', '显示全部区域', '极速 · 大缓存', '普通实体', '模型驻留', '分块峰值', '文字展示实体', 'text_display',
                  '单视角数据', '带孔玻璃', '染色玻璃', '实际普通方块']:
        require(token in text, f'Missing in manual: {token}')
    MANUAL.write_bytes(text.replace('\n', '\r\n').encode('utf-8-sig'))
    files = [EXE, MANUAL]
    # Keep an existing package intact if validation or compression fails.
    tmp = ARCHIVE.with_suffix('.zip.part')
    with ZipFile(tmp, 'w', compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for file in files:
            archive.write(file, file.name)
    with ZipFile(tmp) as archive:
        require(archive.namelist() == [f.name for f in files], 'Unexpected ZIP entries')
        require(archive.testzip() is None, 'CRC failure in client archive')
        for file in files:
            require(archive.read(file.name) == file.read_bytes(), file.name)
    tmp.replace(ARCHIVE)
    lines = [f'{sha256(f.read_bytes()).hexdigest()}  {f.name}\n' for f in files + [ARCHIVE]]
    CHECKSUMS.write_bytes(''.join(lines).encode('utf-8'))
    print('PASS Windows x64, embedded client, manual, ZIP contents and SHA-256')


if __name__ == '__main__':
    main()
