"""Create a portable Windows x64 release. Run with Python 3.10+ on the build host."""

from hashlib import sha256
from pathlib import Path
from shutil import copyfile, rmtree
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED

from build_electron import electron_archive, write_shell
from build_release import FILES, ROOT
from build_unified_userscript import build


BUILD = ROOT / 'build' / 'windows'
PACKAGING = ROOT / 'packaging' / 'windows'
TARGET = ROOT / 'dist' / 'GoodJobs-Windows-x64.zip'
# https://www.python.org/downloads/release/python-31317/ (Windows embeddable, 64-bit)
CPYTHON = 'python-3.13.17-embed-amd64.zip'
CPYTHON_HASH = '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38'
LOCK = PACKAGING / 'requirements.lock'
SOURCE_ONLY = {'使用说明.txt', 'start_backend.bat', 'start_backend.command', 'launch.py', 'requirements.txt', 'LICENSE'}


def pip(*args):
    subprocess.run([sys.executable, '-m', 'pip', '--disable-pip-version-check', *args], check=True)


def embed_runtime(runtime: Path):
    bundle = BUILD / CPYTHON
    if not bundle.exists():
        with urlopen('https://www.python.org/ftp/python/3.13.17/' + CPYTHON, timeout=90) as response:
            payload = response.read()
        if sha256(payload).hexdigest() != CPYTHON_HASH:
            raise ValueError('Unexpected Python download checksum')
        bundle.write_bytes(payload)
    if sha256(bundle.read_bytes()).hexdigest() != CPYTHON_HASH:
        raise ValueError(f'Invalid Python archive: {bundle}')
    with ZipFile(bundle) as archive:
        archive.extractall(runtime)
    # The embedded interpreter ignores PYTHONPATH and a user's other Python installations.
    (runtime / 'python313._pth').write_text('python313.zip\n.\n../app\nsite-packages\n', encoding='ascii')
    site = runtime / 'site-packages'
    # Wheel hashes include the CPython 3.13 Windows ABI. Colorama is explicitly locked
    # because pip evaluates platform-dependent requirements on the builder.
    wheels = BUILD / 'wheels'
    wheel_args = ['--only-binary=:all:', '--python-version', '3.13', '--implementation', 'cp',
                  '--abi', 'cp313', '--platform', 'win_amd64', '--no-deps', '--require-hashes', '-r', LOCK]
    hashes = {s.split('sha256:')[1] for s in LOCK.read_text('utf-8').splitlines() if 'sha256:' in s}
    if not hashes.issubset({sha256(f.read_bytes()).hexdigest() for f in wheels.glob('*.whl')}):
        pip('download', '--dest', wheels, *wheel_args)
    pip('install', '--no-index', '--find-links', wheels, '--no-compile', '--target', site, *wheel_args)
    # pip's generated command line tools refer to the build machine's interpreter.
    for folder in ('bin', 'Scripts'):
        directory = site / folder
        if directory.exists():
            rmtree(directory)


def write_service(service: Path):
    app = service / 'app'
    app.mkdir(parents=True)
    embed_runtime(service / 'runtime')
    for name in FILES:
        if name not in SOURCE_ONLY:
            dest = app / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            copyfile(ROOT / name, dest)
    (app / 'unified_platform.user.js').write_text(build(), encoding='utf-8', newline='\n')


def package(destination: Path = TARGET):
    BUILD.mkdir(exist_ok=True, parents=True)
    destination.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=BUILD) as temp:
        stage = Path(temp)
        product = stage / 'GoodJobs'
        with ZipFile(electron_archive('win32-x64')) as archive:
            archive.extractall(product)
        # Preserve the upstream executable and licenses, removing its demo app only.
        (product / 'electron.exe').rename(product / 'GoodJobs.exe')
        resources = product / 'resources'
        (resources / 'default_app.asar').unlink(missing_ok=True)
        write_shell(resources / 'app')
        write_service(resources / 'service')
        copyfile(PACKAGING.parent / '快速开始.txt', product / '快速开始.txt')
        copyfile(ROOT / 'LICENSE', product / 'LICENSE-GoodJobs.txt')

        output = stage / 'release.zip'
        with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
            for path in sorted(product.rglob('*')):
                if path.is_file():
                    archive.write(path, path.relative_to(stage).as_posix())
        with ZipFile(output) as archive:
            bad = archive.testzip()
            if bad:
                raise ValueError('Corrupt file in release: ' + bad)
        output.replace(destination)


if __name__ == '__main__':
    package()
    print(TARGET)
