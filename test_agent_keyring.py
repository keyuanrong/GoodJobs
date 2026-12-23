import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import product_store


class FakeKeyring:
    def __init__(self):
        self.values = {}

    def get_password(self, service, username):
        return self.values.get((service, username))

    def set_password(self, service, username, value):
        self.values[(service, username)] = value

    def delete_password(self, service, username):
        self.values.pop((service, username), None)


class KeyringTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / 'secrets.json'
        self.keyring = FakeKeyring()
        self.patches = [
            patch.object(product_store, 'SECRETS_PATH', self.path),
            patch.object(product_store, 'keyring', self.keyring),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        self.directory.cleanup()

    def test_keys_are_separate_and_never_written_to_file(self):
        product_store.set_api_key('ali-secret', 'bailian')
        product_store.set_api_key('deep-secret', 'deepseek')
        self.assertEqual(product_store.get_api_key('bailian'), 'ali-secret')
        self.assertEqual(product_store.get_api_key('deepseek'), 'deep-secret')
        self.assertFalse(self.path.exists())

    def test_old_key_is_migrated_then_file_removed(self):
        self.path.write_text(json.dumps({'qwenApiKey': 'old-secret'}))
        self.assertEqual(product_store.get_api_key('bailian'), 'old-secret')
        self.assertFalse(self.path.exists())

    def test_failed_migration_retains_legacy_file(self):
        self.path.write_text(json.dumps({'qwenApiKey': 'old-secret'}))
        self.keyring.set_password = lambda *args: (_ for _ in ()).throw(RuntimeError('locked'))
        with self.assertRaises(product_store.KeyringUnavailableError):
            product_store.get_api_key('bailian')
        self.assertTrue(self.path.exists())

    def test_local_config_ignores_legacy_model_updates_without_accessing_keyring(self):
        config_path = Path(self.directory.name) / 'product_config.json'
        self.path.write_text(json.dumps({'qwenApiKey': 'legacy-key'}))
        with patch.object(product_store, 'CONFIG_PATH', config_path), \
             patch.object(product_store, '_keyring_call', side_effect=AssertionError('unexpected keyring access')):
            public = product_store.save_product_config({
                'mode': 'agent',
                'agent': {'enabled': True, 'provider': 'deepseek', 'apiKey': 'ignored-key'},
            })
            internal = product_store.get_product_config(public=False)
        self.assertEqual(public['mode'], 'manual')
        self.assertNotIn('agent', public)
        self.assertFalse(internal['agent']['enabled'])
        self.assertNotIn('ignored-key', config_path.read_text())
        self.assertTrue(self.path.exists())


if __name__ == '__main__':
    unittest.main()
