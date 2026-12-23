import base64
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import main
import product_store
import resume_service


class LocalRulesRouteTests(unittest.TestCase):
    def test_text_resume_can_be_uploaded_analyzed_and_used_without_model_settings(self):
        text = '求职意向：VLA算法工程师\n参与机械臂项目，使用 LeRobot、π0.5 和 MuJoCo 训练机器人策略。'
        encoded = base64.b64encode(text.encode()).decode()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with patch.object(product_store, 'CONFIG_PATH', root / 'product_config.json'), \
                 patch.object(product_store, 'RESUME_INDEX_PATH', root / 'resumes.json'), \
                 patch.object(resume_service, 'RESUME_DIR', root / 'resumes'), \
                 patch.object(product_store, '_keyring_call', side_effect=AssertionError('keyring accessed')), \
                 patch('urllib.request.urlopen', side_effect=AssertionError('model requested')):
                client = TestClient(main.app)
                rejected = client.post('/api/resumes', json={'name': 'resume.png', 'dataBase64': encoded})
                self.assertEqual(rejected.status_code, 400)
                uploaded = client.post('/api/resumes', json={'name': 'resume.md', 'dataBase64': encoded})
                self.assertEqual(uploaded.status_code, 200)
                resume_id = uploaded.json()['id']
                analyzed = client.post('/api/local/analyze-resume', json={'resumeId': resume_id})
                self.assertEqual(analyzed.status_code, 200)
                self.assertEqual(analyzed.json()['recommendedDirectionId'], 'robot_vla')
                generated = client.post('/api/local/build-strategy', json={
                    'resumeId': resume_id, 'directionId': 'robot_vla',
                })
                self.assertEqual(generated.status_code, 200)
                draft = generated.json()['draftStrategy']
                self.assertFalse(draft['confirmed'])
                self.assertIn('π0.5', draft['preferredSkills'])
                saved = client.post('/api/strategy/manual', json=draft)
                self.assertEqual(saved.status_code, 200)
                self.assertTrue(saved.json()['strategy']['confirmed'])
                self.assertEqual(saved.json()['strategy']['scoring'], draft['scoring'])

    def test_legacy_active_agent_strategy_scores_locally_without_keyring(self):
        config = {
            'mode': 'agent',
            'agent': {'enabled': True, 'provider': 'deepseek'},
            'strategy': {
                'source': 'agent', 'confirmed': True, 'threshold': 75,
                'searchKeywords': ['VLA工程师'], 'resumeId': 'saved-resume',
                'scoring': {'title_strong_keywords': {'VLA工程师': 77}},
            },
        }
        with tempfile.TemporaryDirectory() as folder:
            config_path = Path(folder) / 'product_config.json'
            config_path.write_text(json.dumps(config), encoding='utf-8')
            with patch.object(product_store, 'CONFIG_PATH', config_path), \
                 patch.object(product_store, '_keyring_call', side_effect=AssertionError('keyring accessed')), \
                 patch('urllib.request.urlopen', side_effect=AssertionError('model requested')), \
                 patch.object(main, 'LOG_PATH', Path(folder) / 'decisions.jsonl'), \
                 patch.object(main.Config, 'job_score_delay_base_ms', 0), \
                 patch.object(main.Config, 'job_score_delay_jitter_ms', 0):
                client = TestClient(main.app)
                response = client.get('/api/product-config')
                self.assertEqual(response.status_code, 200)
                public = response.json()
                self.assertEqual(public['mode'], 'manual')
                self.assertNotIn('agent', public)
                self.assertEqual(public['strategy']['source'], 'manual')
                self.assertTrue(public['strategy']['confirmed'])
                self.assertEqual(public['strategy']['resumeId'], 'saved-resume')
                self.assertEqual(public['strategy']['scoring'], config['strategy']['scoring'])
                score = client.post('/get-job-score', json={
                    'title': 'VLA工程师', 'company': '示例公司', 'detail': '岗位描述',
                }).json()
                self.assertEqual(score['score'], 77)
                self.assertFalse(score['agentUsed'])

    def test_obsolete_agent_endpoints_are_unavailable(self):
        client = TestClient(main.app)
        for route in ('models', 'analyze-resume', 'build-strategy'):
            with self.subTest(route=route):
                self.assertEqual(client.post('/api/agent/' + route, json={}).status_code, 404)


if __name__ == '__main__':
    unittest.main()
