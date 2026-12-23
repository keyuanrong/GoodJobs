"""Desktop metadata, application lifecycle and local profile isolation."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
import re

from fastapi.testclient import TestClient

import app_paths
import main
import product_store


class DesktopTests(TestCase):
    def setUp(self):
        self.client = TestClient(main.app, base_url='http://127.0.0.1:8000')
        self.addCleanup(self.client.close)

    def test_console_announces_the_script_it_serves(self):
        api = self.client.get('/api/app-info').json()
        self.assertFalse(api['desktop'])
        source = self.client.get('/goodjobs.user.js').text
        self.assertEqual(api['scriptVersion'], re.search(r'@version\s+(\S+)', source)[1])
        with TemporaryDirectory() as tmp, patch.object(main, 'STATIC_PATH', Path(tmp) / 'static'):
            self.assertEqual(self.client.get('/api/app-info').status_code, 404)

    def test_only_the_desktop_shell_controls_shutdown(self):
        with patch.object(main.app.state, 'embedded_host', '127.0.0.1:8000', create=True):
            self.assertTrue(self.client.get('/api/app-info').json()['desktop'])
            headers = {'Origin':'http://127.0.0.1:8000', 'X-GoodJobs-Quit':'1'}
            self.assertEqual(self.client.post('/api/quit', headers=headers).status_code, 404)

    def test_desktop_folder_and_first_run_do_not_import_the_project_profile(self):
        with TemporaryDirectory() as tmp, patch.object(app_paths.Path, 'home', return_value=Path(tmp)):
            with patch.object(app_paths.sys, 'platform', 'darwin'):
                self.assertEqual(app_paths.desktop_folder(), Path(tmp) / 'Library/Application Support/GoodJobs')
            with patch.object(app_paths.sys, 'platform', 'win32'), patch.dict(app_paths.os.environ, LOCALAPPDATA=tmp):
                self.assertEqual(app_paths.desktop_folder(), Path(tmp) / 'GoodJobs')
            with patch.object(product_store, 'CONFIG_PATH', Path(tmp) / 'product_config.json'):
                strategy = self.client.get('/api/product-config').json()['strategy']
                self.assertEqual(strategy['jobsPerKeyword'], 3)
                self.assertEqual(strategy['deliveryMode'], 'screen_only')
                self.assertFalse(strategy['confirmed'])
                product_store.save_product_config({'strategy':{'confirmed':True, 'jobsPerKeyword':17}})
                self.assertEqual(self.client.get('/api/product-config').json()['strategy']['jobsPerKeyword'], 17)
