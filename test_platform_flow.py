import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from fastapi.testclient import TestClient

import build_release
import build_unified_userscript
import main
import product_store


class PlatformFlowTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        for obj, name, value in (
            (main, 'LOG_PATH', self.root / 'jobs.jsonl'),
            (main, 'ACTION_LOG_PATH', self.root / 'actions.jsonl'),
            (main, 'JOB_HISTORY_CONTROL_PATH', self.root / 'history.json'),
            (main.Config, 'job_score_delay_base_ms', 0),
            (main.Config, 'job_score_delay_jitter_ms', 0),
            (product_store, 'CONFIG_PATH', self.root / 'product.json'),
        ):
            mocked = patch.object(obj, name, value)
            mocked.start()
            self.addCleanup(mocked.stop)
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)
        self.sites = ('boss', 'job51', 'zhaopin')
        self.job = {'company': '示例公司', 'title': 'VLA算法工程师', 'detail': '负责多模态模型开发。' * 6}

    def save(self, **override):
        response = self.client.post('/api/strategy/manual', json={
            'searchKeywords': ['VLA 算法工程师'], 'deliveryMode': 'auto',
            'platforms': {site: {'enabled': True} for site in self.sites},
            'excludedKeywords': ['兼职'], 'companyBlockKeywords': ['外包公司'],
            **override,
        })
        self.assertEqual(response.status_code, 200)
        return response.json()

    def plan(self, job, result):
        return self.client.post('/api/execution/plan', json={'job': job, 'decision': result}).json()

    def score(self, site, **overrides):
        job = {**self.job, 'platform': site, **overrides}
        result = self.client.post('/get-job-score', json=job).json()
        return result, self.plan(job, result)

    def test_no_default_tags_or_live_mode_on_new_or_unconfirmed_install(self):
        for config in ({}, {'executionMode': 'live', 'strategy': {'deliveryMode': 'auto', 'confirmed': True}}):
            product_store.save_product_config(config)
            state = self.client.get('/client-config').json()
            self.assertFalse(state['strategyConfirmed'])
            self.assertEqual(state['tags'], [])
            self.assertEqual(state['executionMode'], 'test')
        self.save()
        response = self.client.post('/api/strategy/manual', json={'searchKeywords': '，、  '})
        self.assertEqual(response.status_code, 400)
        self.assertTrue(self.client.get('/client-config').json()['strategyConfirmed'])

    def test_score_and_plan_agree_on_each_platform(self):
        self.save()
        for site in self.sites:
            with self.subTest(site=site):
                score, plan = self.score(site)
                self.assertGreaterEqual(score['score'], 80)
                self.assertTrue(score['autoSend'])
                self.assertTrue(plan['allowExecute'])
                self.assertEqual(score['strategyRevision'], self.client.get('/client-config').json()['strategyRevision'])
                self.client.put('/api/product-config', json={'platforms': {site: {'enabled': False}}})
                self.assertFalse(self.plan(dict(self.job, platform=site), score)['allowExecute'])
                disabled, plan = self.score(site)
                self.assertFalse(disabled['autoSend'])
                self.assertEqual(plan['blockedBy'], 'platform_disabled')
        self.save(deliveryMode='screen_only')
        for site in self.sites:
            score, plan = self.score(site)
            self.assertFalse(score['autoSend'])
            self.assertFalse(plan['allowExecute'])
            self.assertEqual(plan['plannedActions'][0]['type'], 'record_only')

    def test_zero_threshold_does_not_bypass_exclusions_or_missing_information(self):
        self.save(threshold=0)
        for site in self.sites:
            for fields, reason in (
                ({'detail': '第一段职责\n\n第二段职位要求：兼职'}, 'strategy_negative'),
                ({'company': '外包 公司'}, 'company_block'),
                ({'company': '企业信息'}, 'company_missing'),
                ({'title': ''}, 'detail_missing'), ({'detail': ''}, 'detail_missing'),
                ({'detailIssue': 'detail_identity_mismatch'}, 'detail_missing'),
            ):
                with self.subTest(site=site, fields=fields):
                    result, plan = self.score(site, **fields)
                    self.assertFalse(result['autoSend'])
                    self.assertFalse(plan['allowExecute'])
                    self.assertEqual(plan['blockedBy'], reason)
                    if reason == 'strategy_negative':
                        self.assertEqual(result['score'], 0)
                        self.assertTrue(result['blocked'])
        self.assertEqual(self.client.get('/api/dashboard').json()['recommended'], 0)

    def test_invalid_platform_switches_do_not_commit_any_part_of_the_save(self):
        old = self.save(deliveryMode='screen_only')
        response = self.client.post('/api/strategy/manual', json={
            'searchKeywords': '其他', 'deliveryMode': 'auto', 'platforms': {'boss': {'enabled': 'false'}},
        })
        self.assertEqual(response.status_code, 400)
        self.assertEqual(old, self.client.get('/api/product-config').json())

    def test_changed_strategy_and_campus_cannot_execute(self):
        self.save(threshold=0)
        decision, _ = self.score('job51')
        self.save(threshold=1)
        stale = self.plan(dict(self.job, platform='job51'), decision)
        self.assertEqual(stale['blockedBy'], 'strategy_changed')
        score, plan = self.score('job51_campus')
        self.assertFalse(score['autoSend'])
        self.assertFalse(plan['allowExecute'])
        self.assertEqual(plan['blockedBy'], 'adapter_not_live')

    def test_viewed_scored_skipped_and_report_do_not_confuse_two_platforms(self):
        self.save(deliveryMode='screen_only')
        self.score('boss')
        second, _ = self.score('job51')
        for event in [
            {'action':'job51_application_sent', 'decisionId':second['decisionId'], 'platform':'job51'},
            {'action':'job51_insufficient_detail', 'reason':'external_campus_summary', 'platform':'job51'},
            {'action':'platform_job_detail_failed', 'reason':'inline_detail_timeout', 'platform':'zhaopin'},
        ]:
            main.append_job_action_log({**self.job, **event})
        dashboard = self.client.get('/api/dashboard').json()
        self.assertEqual([dashboard[k] for k in ['scanned', 'scored', 'greeted', 'incomplete']], [4, 2, 1, 2])
        report = main.build_job_report_rows()
        self.assertEqual(len(report), 4)
        self.assertEqual(next(row for row in report if row['platform'] == 'boss')['result'], '已评分')
        self.assertTrue(any('校招' in row['result'] for row in report))
        self.assertTrue(any('超时' in row['result'] for row in report))
        self.assertEqual(len(main.build_job_history_rows()), 1)

    def test_history_tracks_uncertain_clicks_and_respects_immediate_retry_after_clear(self):
        attempt = {**self.job, 'platform': 'job51', 'action': 'job51_application_clicking'}
        main.append_job_action_log(attempt)
        self.assertEqual(len(main.build_job_history_rows()), 1)
        main.append_job_action_log({**attempt, 'action': 'job51_application_not_sent'})
        self.assertEqual(main.build_job_history_rows(), [])
        self.client.post('/api/job-history/clear')
        main.append_job_action_log(attempt)
        self.assertEqual(len(main.build_job_history_rows()), 1)
        self.assertEqual(main._platform_contact_attempt_state('job51', self.job['company'], self.job['title']), 'attempted')

    def test_unconfirmed_applications_show_reason_and_block_retries_on_both_sites(self):
        self.save()
        for site in ('job51', 'zhaopin'):
            decision, _ = self.score(site)
            job = dict(self.job, platform=site)
            event = dict(job, decisionId=decision['decisionId'])
            main.append_job_action_log(dict(event, action='application_unconfirmed', reason='尚未收到平台回执'))
            self.assertEqual(self.plan(job, decision)['blockedBy'], 'duplicate_contact_attempt')
        rows = main.build_job_report_rows()
        self.assertEqual([row['result'] for row in rows], ['投递结果待核对 · 尚未收到平台回执'] * 2)
        self.assertEqual([row['greetingStatus'] for row in main.build_job_history_rows()], ['投递结果待核对'] * 2)
        dashboard = self.client.get('/api/dashboard').json()
        self.assertEqual([dashboard[k] for k in ('unconfirmed', 'review', 'applied', 'greeted', 'failed')], [2, 2, 0, 0, 0])

    def test_legacy_receipts_are_corrected_in_reports_without_rewriting_logs(self):
        self.save()
        receipts = [
            ('zhaopin', '继续沟通', False),
            ('job51', '未投递成功', False),
            ('job51', '是否已成功申请？', False),
            ('job51', '投递成功了吗？', False),
            ('job51', '已申请', True),
            ('zhaopin', '简历已投递', True),
        ]
        for i, (site, detail, confirmed) in enumerate(receipts):
            company = f'公司{i}'
            decision, _ = self.score(site, company=company)
            job = dict(self.job, platform=site, company=company)
            event = dict(job, decisionId=decision['decisionId'])
            click = 'zhaopin_contact_clicking' if site == 'zhaopin' else 'job51_application_clicking'
            main.append_job_action_log(dict(event, action=click))
            main.append_job_action_log(dict(event, action=f'{site}_application_sent', detail=detail))
            self.assertEqual(self.plan(job, decision)['blockedBy'], 'duplicate_contact_attempt')
        main.append_job_action_log({'platform': 'boss', 'action': 'greet_api_succeeded'})
        original = main.ACTION_LOG_PATH.read_bytes()
        rows = {row['company']: row for row in main.build_job_report_rows()}
        history = {row['company']: row for row in main.build_job_history_rows()}
        for i, (_, detail, confirmed) in enumerate(receipts):
            company = f'公司{i}'
            self.assertEqual(rows[company]['result'], '已投递' if confirmed else '投递结果待核对', detail)
            self.assertEqual(history[company]['greetingStatus'], rows[company]['greetingStatus'])
            self.assertNotIn('建立沟通', rows[company]['greetingStatus'])
        dashboard = self.client.get('/api/dashboard').json()
        self.assertEqual([dashboard[k] for k in ('unconfirmed', 'review', 'applied', 'greetings', 'greeted')], [4, 4, 2, 1, 3])
        self.assertEqual(original, main.ACTION_LOG_PATH.read_bytes())

    def test_archive_excludes_user_data_and_matches_install_route(self):
        target = self.root / 'app.zip'
        build_release.package(target)
        with ZipFile(target) as package:
            self.assertIsNone(package.testzip())
            files = package.namelist()
            self.assertFalse(any(name.endswith(('.json', '.jsonl', '.pdf', '.docx', '.log'))
                                 or '/data/' in name or '/.git' in name for name in files))
            scripts = [name for name in files if name.endswith('.user.js')]
            self.assertEqual(scripts, ['GoodJobs/unified_platform.user.js'])
            js = package.read(scripts[0]).decode()
        self.assertEqual(js, build_unified_userscript.build())
        self.assertEqual(js, self.client.get('/goodjobs.user.js').text)
        self.assertNotIn('eval(source)', js)
        self.assertEqual(self.client.get('/assets/user_config.json').status_code, 404)
