import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import main
import agent_service
import resume_service
from core import evaluateJobMatch
from local_strategy_service import generate_local_strategy


RESUME = (
    '求职意向：VLA算法工程师\n'
    'VLA算法实习生：基于π0.5与LeRobot开发机械臂真机在线强化学习系统，'
    '训练残差策略并通过人工干预改进机器人操作。\n'
    '项目：用ACT、SmolVLA与π0训练机器人策略，在MuJoCo中做仿真验证并部署到真机。'
)


async def _in_process(function, *args, **kwargs):
    return function(*args, **kwargs)


class EvidenceStrategyTests(unittest.TestCase):
    def test_vla_resume_keeps_model_versions_without_inventing_other_skills(self):
        generated = generate_local_strategy(RESUME, direction_id='robot_vla')
        strategy = generated['draftStrategy']
        self.assertIn('π0.5', strategy['preferredSkills'])
        self.assertIn('π0', strategy['preferredSkills'])
        self.assertNotIn('Sim2Real', strategy['preferredSkills'])
        self.assertTrue(all('强化学习算法' not in term for term in strategy['searchKeywords']))
        self.assertNotIn('强化学习', strategy['scoring']['title_medium_keywords'])
        self.assertTrue(any('π0.5' in item for item in generated['profile']['experienceHighlights']))

    def test_pure_rl_job_ranks_below_vla_with_rl_job(self):
        scoring = generate_local_strategy(RESUME, direction_id='robot_vla')['draftStrategy']['scoring']
        vla = evaluateJobMatch('# 职位名称\nVLA算法工程师\n\n# 职位描述\nπ0.5机械臂策略训练与在线强化学习', scoring)
        pure_rl = evaluateJobMatch('# 职位名称\n强化学习算法工程师\n\n# 职位描述\nPPO奖励建模与策略训练', scoring)
        self.assertGreater(vla['score'], pure_rl['score'])
        self.assertGreaterEqual(vla['score'], 80)
        self.assertLess(pure_rl['score'], 60)

    def test_pi_zero_keyword_does_not_match_pi_zero_point_five(self):
        scoring = {
            'title_strong_keywords': {'VLA': 80},
            'detail_infra_keywords': {'π0': 15},
            'explicit_vla_keywords': ['π0'],
        }
        result = evaluateJobMatch('# 职位名称\nVLA工程师\n\n# 职位描述\n使用π0.5训练', scoring)
        self.assertEqual(result['detail_infra_matches'], [])
        self.assertEqual(result['explicit_vla_matches'], [])

    def test_local_resume_analysis_and_strategy_respect_the_selected_direction(self):
        resume = {'kind': 'text', 'text': RESUME, 'record': {'name': 'resume.pdf'}}
        with patch.object(main, 'get_resume_text_local', return_value=resume), \
             patch.object(main.asyncio, 'to_thread', side_effect=_in_process), \
             patch.object(main, 'save_product_config', return_value={}) as save:
            analyzed = asyncio.run(main.api_local_analyze_resume({'resumeId': 'sample'}))
            save.assert_not_called()
            vla = asyncio.run(main.api_local_build_strategy({
                'resumeId': 'sample', 'directionId': 'robot_vla',
            }))['draftStrategy']
            backend = asyncio.run(main.api_local_build_strategy({
                'resumeId': 'sample', 'directionId': 'backend',
            }))['draftStrategy']
        self.assertEqual(analyzed['recommendedDirectionId'], 'robot_vla')
        self.assertIn('π0.5', vla['preferredSkills'])
        self.assertNotIn('Sim2Real', vla['preferredSkills'])
        self.assertIn('后端开发工程师', backend['searchKeywords'])
        self.assertNotIn('π0.5', backend['preferredSkills'])
        self.assertFalse(backend['confirmed'])
        self.assertEqual(save.call_args.args[0]['strategy']['source'], 'local_resume')

    def test_image_transcription_preserves_model_version_before_local_generation(self):
        image = {'kind': 'image', 'dataUrl': 'data:image/png;base64,AAAA'}
        with patch.object(agent_service.QwenAgent, '__init__', return_value=None), \
             patch.object(agent_service.QwenAgent, '_request', return_value={'text': RESUME}):
            text = agent_service.QwenAgent().extract_resume_text(image)
        self.assertIn('π0.5', text)
        strategy = generate_local_strategy(text, direction_id='robot_vla')['draftStrategy']
        self.assertIn('π0.5', strategy['preferredSkills'])

    def test_confirming_legacy_strategy_preserves_the_local_weights(self):
        draft = generate_local_strategy(RESUME, direction_id='robot_vla')['draftStrategy']
        draft.update({'source': 'agent', 'confirmed': False})
        config = {'mode': 'agent', 'strategy': draft}
        with patch.object(main, 'get_product_config', return_value=config), \
             patch.object(main, 'save_product_config', side_effect=lambda value, **_: value):
            final = asyncio.run(main.api_confirm_strategy({}))['strategy']
        self.assertEqual(final['source'], 'manual')
        self.assertNotIn('在线强化学习', final['scoring']['title_medium_keywords'])
        self.assertIn('在线强化学习', final['scoring']['detail_infra_keywords'])

    def test_deleting_image_resume_also_deletes_local_ocr_cache(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'resumes'
            root.mkdir()
            image = root / 'sample.png'
            cache = root / 'sample.ocr.txt'
            image.write_bytes(b'image')
            cache.write_text('private resume text', encoding='utf-8')
            record = {'id': 'sample', 'path': 'resumes/sample.png', 'extension': '.png'}
            with patch.object(resume_service, 'RESUME_DIR', root), \
                 patch.object(resume_service, 'get_resume_record', return_value=record), \
                 patch.object(resume_service, 'delete_resume_record'):
                self.assertEqual(resume_service.get_resume_text_local('sample')['text'], 'private resume text')
                resume_service.delete_resume('sample')
            self.assertFalse(image.exists())
            self.assertFalse(cache.exists())


if __name__ == '__main__':
    unittest.main()
