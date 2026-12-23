from hashlib import sha256
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import build_windows as windows


class WindowsBundleTests(unittest.TestCase):
    def test_lock_includes_every_application_dependency_and_windows_extras(self):
        lines = windows.LOCK.read_text(encoding='utf-8').splitlines()
        pins = set()
        for line in lines:
            if not line or line.startswith('#'):
                continue
            self.assertRegex(line, r'^[\w-]+==[\d.]+ --hash=sha256:[0-9a-f]{64}$')
            pins.add(line.split()[0])
        required = (windows.ROOT / 'requirements.txt').read_text().splitlines()
        self.assertTrue(set(required) <= pins)
        for package in ('pydantic-core', 'lxml', 'colorama'):
            self.assertTrue(any(pin.startswith(package + '==') for pin in pins))

    def test_reject_broken_cached_runtime(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(windows, 'BUILD', Path(temp)):
            (Path(temp) / windows.CPYTHON).write_bytes(b'broken')
            with self.assertRaisesRegex(ValueError, 'Invalid Python archive'):
                windows.embed_runtime(Path(temp) / 'runtime')

    def test_runtime_imports_sibling_app_without_system_python(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(windows, 'BUILD', Path(temp)), \
                patch.object(windows, 'pip'):
            bundle = Path(temp) / windows.CPYTHON
            with ZipFile(bundle, 'w') as archive:
                archive.writestr('python.exe', b'example')
            runtime = Path(temp) / 'service' / 'runtime'
            with patch.object(windows, 'CPYTHON_HASH', sha256(bundle.read_bytes()).hexdigest()):
                windows.embed_runtime(runtime)
            self.assertEqual((runtime / 'python313._pth').read_text().splitlines(),
                             ['python313.zip', '.', '../app', 'site-packages'])

    def test_packaged_layout_separates_electron_shell_service_and_user_data(self):
        def fake_runtime(path):
            path.mkdir()
            (path / 'python.exe').write_bytes(b'python')

        def fake_shell(path):
            path.mkdir()
            (path / 'package.json').write_text('{"main":"main.cjs"}')
            (path / 'main.cjs').write_bytes(b'shell')

        with tempfile.TemporaryDirectory() as temp, patch.object(windows, 'BUILD', Path(temp)), \
                patch.object(windows, 'electron_archive') as get_electron, \
                patch.object(windows, 'write_shell', fake_shell), \
                patch.object(windows, 'embed_runtime', fake_runtime):
            electron = Path(temp) / 'electron.zip'
            with ZipFile(electron, 'w') as archive:
                archive.writestr('electron.exe', b'official')
                archive.writestr('LICENSE', b'electron')
                archive.writestr('LICENSES.chromium.html', b'chromium')
                archive.writestr('resources/default_app.asar', b'demo')
            get_electron.return_value = electron
            target = Path(temp) / 'windows.zip'
            windows.package(target)
            get_electron.assert_called_once_with('win32-x64')
            app = 'GoodJobs/resources/service/app/'
            with ZipFile(target) as archive:
                files = set(archive.namelist())
                self.assertEqual(archive.read('GoodJobs/GoodJobs.exe'), b'official')
                self.assertEqual(archive.read('GoodJobs/LICENSE'), b'electron')
                self.assertEqual(archive.read('GoodJobs/LICENSES.chromium.html'), b'chromium')
                self.assertEqual(archive.read('GoodJobs/LICENSE-GoodJobs.txt'), (windows.ROOT / 'LICENSE').read_bytes())
                self.assertTrue({'GoodJobs/快速开始.txt', 'GoodJobs/resources/app/main.cjs',
                                 'GoodJobs/resources/app/package.json', 'GoodJobs/resources/service/runtime/python.exe',
                                 app + 'desktop.py', app + 'app_paths.py', app + 'static/index.html'} <= files)
                self.assertFalse(any(name.endswith(('electron.exe', 'default_app.asar', '.jsonl', '.pdf',
                                                   '.bat', '.command', 'launch.py', 'user_config.json'))
                                     or '/data/' in name for name in files))
                self.assertEqual(archive.read(app + 'unified_platform.user.js').decode(), windows.build())
