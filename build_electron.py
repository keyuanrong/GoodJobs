"""Fetch a pinned Electron runtime for the builder and assemble our sandboxed shell."""
from hashlib import sha256
from pathlib import Path
import json
import re
import shutil
from urllib.request import urlopen

from build_unified_userscript import ROOT, build

VERSION = '45.7.0'
# Release digests from https://github.com/electron/electron/releases/download/v45.7.0/SHASUMS256.txt
DIGESTS = {
    'darwin-x64': '1c1610dd4f2176690ad8b89a4db62f1beef155c05db372bd5c5c4493f5bc3091',
    'darwin-arm64': '6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3',
    'win32-x64': '911cf1d9f6f0af55971f53a3e316b5c22706eaba6c54095f976446932c3cfd82',
}
CACHE = ROOT / 'build' / 'electron'


def electron_archive(platform: str) -> Path:
    expected = DIGESTS[platform]
    CACHE.mkdir(exist_ok=True, parents=True)
    archive = CACHE / f'electron-v{VERSION}-{platform}.zip'
    if not archive.exists():
        url = f'https://github.com/electron/electron/releases/download/v{VERSION}/{archive.name}'
        temp = archive.with_suffix('.download')
        with urlopen(url, timeout=120) as response, temp.open('wb') as output:
            shutil.copyfileobj(response, output)
        if sha256(temp.read_bytes()).hexdigest() != expected:
            raise ValueError('Invalid Electron download')
        temp.replace(archive)
    elif sha256(archive.read_bytes()).hexdigest() != expected:
        raise ValueError(f'Invalid Electron archive: {archive}')
    return archive


def write_shell(folder: Path):
    folder.mkdir(parents=True, exist_ok=True)
    source = build()
    ver = re.search(r'@version\s+(\d{4})-(\d\d)-(\d\d)\.(\d+)', source)
    metadata = {
        'name': 'goodjobs', 'productName': 'GoodJobs', 'main': 'main.cjs',
        'version': f'{ver[1]}.{int(ver[2] + ver[3])}.{ver[4]}',
    }
    (folder / 'package.json').write_text(json.dumps(metadata, indent=2), encoding='utf-8')
    for filename in ('main.cjs', 'bridge.cjs', 'sites.cjs'):
        shutil.copyfile(ROOT / 'shell' / filename, folder / filename)
    shutil.copyfile(ROOT / 'packaging' / 'GoodJobs-256.png', folder / 'GoodJobs.png')
    preload = (ROOT / 'shell' / 'preload.cjs').read_text(encoding='utf-8')
    marker = '/* GOODJOBS_USERSCRIPT */'
    if preload.count(marker) != 1:
        raise ValueError('Missing userscript marker')
    (folder / 'preload.cjs').write_text(preload.replace(marker, source), encoding='utf-8')
