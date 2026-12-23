"""Build the Finder app and an archive preserving bundle links and executable bits."""
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

from build_unified_userscript import build
from build_electron import electron_archive, write_shell

ROOT = Path(__file__).resolve().parent
WORK = ROOT / 'build' / 'macos'
OUTPUT = ROOT / 'dist'


def command(*args):
    subprocess.run([str(arg) for arg in args], cwd=ROOT, check=True)


def icon():
    icons = WORK / 'GoodJobs.iconset'
    icons.mkdir(parents=True, exist_ok=True)
    for size in [16, 32, 128, 256, 512]:
        for factor, suffix in [(1, ''), (2, '@2x')]:
            pixels = size * factor
            target = icons / f'icon_{size}x{size}{suffix}.png'
            command('sips', '-z', pixels, pixels, ROOT / 'packaging' / 'GoodJobs.png', '--out', target)
    command('iconutil', '-c', 'icns', icons)
    return WORK / 'GoodJobs.icns'


def package():
    if sys.platform != 'darwin':
        raise SystemExit('请在 macOS 上构建 Mac 应用。')
    WORK.mkdir(parents=True, exist_ok=True)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    script = WORK / 'unified_platform.user.js'
    source = build()
    script.write_text(source, encoding='utf-8')
    out = WORK / 'out'
    resources = [script, *(ROOT / 'static' / file for file in ('index.html', 'styles.css', 'app.js'))]
    data = [f'--add-data={path}:{"static" if path.parent.name == "static" else "."}' for path in resources]
    command(sys.executable, '-m', 'PyInstaller', '--noconfirm', '--onedir', '--console',
            '--name', 'GoodJobsService', '--specpath', WORK, '--workpath', WORK / 'cache', '--distpath', out,
            '--collect-data', 'docx', '--exclude-module', 'ollama', '--exclude-module', 'keyring',
            '--hidden-import', 'uvicorn.loops.asyncio', '--hidden-import', 'uvicorn.protocols.http.h11_impl',
            '--hidden-import', 'uvicorn.lifespan.on', *data, ROOT / 'desktop.py')
    arch = platform.machine()
    runtime = electron_archive('darwin-' + ('x64' if arch == 'x86_64' else arch))
    archive = OUTPUT / f'GoodJobs-macOS-{arch}.zip'
    with TemporaryDirectory(dir=WORK) as temp:
        stage = Path(temp)
        folder = stage / 'GoodJobs'
        folder.mkdir()
        command('ditto', '-x', '-k', runtime, stage)
        target = folder / 'GoodJobs.app'
        (stage / 'Electron.app').rename(target)
        contents = target / 'Contents'
        res = contents / 'Resources'
        (res / 'default_app.asar').unlink(missing_ok=True)
        (contents / 'MacOS' / 'Electron').rename(contents / 'MacOS' / 'GoodJobs')
        for filename in ('LICENSE', 'LICENSES.chromium.html'):
            shutil.copyfile(stage / filename, res / filename)
        shutil.copyfile(icon(), res / 'GoodJobs.icns')
        shutil.copytree(out / 'GoodJobsService', res / 'service', symlinks=True)
        write_shell(res / 'app')
        year, month, day, revision = re.search(r'@version\s+(\d{4})-(\d\d)-(\d\d)\.(\d+)', source).groups()
        plist = contents / 'Info.plist'
        info = plistlib.loads(plist.read_bytes())
        info.update(CFBundleExecutable='GoodJobs', CFBundleDisplayName='GoodJobs', CFBundleName='GoodJobs',
                    CFBundleIdentifier='local.goodjobs.desktop', CFBundleIconFile='GoodJobs.icns')
        info['CFBundleVersion'] = info['CFBundleShortVersionString'] = f'{year[-2:]}{month}.{day}.{revision}'
        plist.write_bytes(plistlib.dumps(info))
        # Local integrity signature. A Developer ID and notarization are separate distribution steps.
        command('codesign', '--force', '--deep', '--sign', '-', target)
        command('codesign', '--verify', '--strict', '--deep', target)
        for src in (ROOT / 'LICENSE', ROOT / 'packaging' / '快速开始.txt'):
            shutil.copy2(src, folder)
        command('ditto', '-c', '-k', '--norsrc', '--keepParent', folder, stage / 'mac.zip')
        (stage / 'mac.zip').replace(archive)
        destination = OUTPUT / 'GoodJobs.app'
        if destination.exists():
            shutil.rmtree(destination)
        shutil.move(target, destination)
    print(archive)


if __name__ == '__main__':
    package()
