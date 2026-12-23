"""Package only the files needed by a fresh local installation."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from build_unified_userscript import build

ROOT = Path(__file__).resolve().parent
FILES = (
    'LICENSE', '使用说明.txt', 'start_backend.bat', 'start_backend.command', 'launch.py',
    'requirements.txt', 'main.py', 'core.py', 'config.py', 'schema.py', 'tools.py',
    'app_paths.py', 'desktop.py',
    'delivery_policy.py', 'local_strategy_service.py', 'resume_service.py',
    'platforms.py', 'product_store.py', 'prompts.py', 'model_providers.py',
    'static/index.html', 'static/styles.css', 'static/app.js',
)


def package(destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(destination, 'w', compression=ZIP_DEFLATED) as archive:
        for name in FILES:
            archive.write(ROOT / name, 'GoodJobs/' + name)
        archive.writestr('GoodJobs/unified_platform.user.js', build().encode('utf-8'))


if __name__ == '__main__':
    target = ROOT / 'dist' / 'GoodJobs.zip'
    package(target)
    print(target)
