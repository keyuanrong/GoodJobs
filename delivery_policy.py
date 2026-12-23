"""The same local rules govern scoring, previews and real actions on every platform."""

import hashlib
import json
import re

from platforms import PLATFORMS


def split_terms(value) -> list[str]:
    terms = value if isinstance(value, list) else re.split(r'[,，、\n]+', str(value or ''))
    return list(dict.fromkeys(str(item).strip() for item in terms if item and str(item).strip()))


def active_strategy(config: dict) -> dict:
    strategy = config.get('strategy') or {}
    if strategy.get('confirmed') is True and split_terms(strategy.get('searchKeywords')):
        return strategy
    return {}


def strategy_revision(strategy: dict) -> str:
    # A score may come back after a save or a change from screening to automatic mode.
    data = json.dumps(strategy, sort_keys=True, ensure_ascii=False).encode()
    return hashlib.sha256(data).hexdigest()[:16]


def matching_rule(strategy: dict, company: str, title: str, detail: str) -> tuple[str, str]:
    def match(terms, text):
        text = re.sub(r'\s+', '', text).casefold()
        return next((word for word in split_terms(terms)
                     if re.sub(r'\s+', '', word).casefold() in text), '')

    blocked = match(strategy.get('companyBlockKeywords'), company)
    if blocked:
        return 'company_block', blocked
    excluded = match(strategy.get('excludedKeywords'), title + '\0' + detail)
    if excluded:
        return 'strategy_negative', excluded
    return '', ''


def delivery_blocker(config: dict, platform: str, job: dict, decision: dict, *, attempted=False) -> str | None:
    strategy = active_strategy(config)
    if not PLATFORMS.get(platform, {}).get('implemented'):
        return 'adapter_not_live'
    if not strategy:
        return 'strategy_unconfirmed'
    if job.get('platform') and job['platform'] != platform:
        return 'platform_mismatch'
    if 'strategyRevision' in decision and decision['strategyRevision'] != strategy_revision(strategy):
        return 'strategy_changed'
    company = job['company']
    title = str(job.get('title') or '').strip()
    detail = str(job.get('detail') or '').strip()
    if not company:
        return 'company_missing'
    rule, _ = matching_rule(strategy, company, title, detail)
    if rule or decision.get('blocked'):
        return rule or 'job_blocked'
    try:
        score = int(decision['score'])
        threshold = int(strategy.get('threshold', 80))
    except (KeyError, TypeError, ValueError):
        return 'invalid_score'
    if not 0 <= threshold <= score <= 100:
        return 'below_threshold'
    if attempted:
        return 'duplicate_contact_attempt'
    if strategy.get('deliveryMode') != 'auto':
        return 'screen_only'
    if config.get('platforms', {}).get(platform, {}).get('enabled') is not True:
        return 'platform_disabled'
    if not title or not detail or job.get('detailIssue'):
        return 'detail_missing'
    if decision.get('autoSend') is False or decision.get('companyMissing') or decision.get('requires_review'):
        return 'job_blocked'
    return None


ACTIONS = {
    'boss': ('send_greeting', '发送招呼语'),
    'job51': ('apply_job', '点击投递（前程无忧平台简历）'),
    'zhaopin': ('apply_and_contact', '点击立即投递（默认招呼语 + 智联简历）'),
}
BLOCKED_ACTIONS = {
    'screen_only': ('record_only', '仅记录推荐结果'),
    'below_threshold': ('skip', '低于阈值，跳过'),
    'duplicate_contact_attempt': ('skip_duplicate', '七天内已尝试联系，跳过'),
    'platform_disabled': ('skip', '该平台未开启自动发送'),
    'strategy_unconfirmed': ('skip', '请先保存搜索条件'),
    'strategy_changed': ('skip', '规则已更新，请重新开始'),
    'company_missing': ('manual_review', '公司未知，需人工核对'),
    'detail_missing': ('skip', '职位信息不足'),
    'company_block': ('skip', '已屏蔽这家公司'),
    'strategy_negative': ('skip', '命中排除词'),
    'adapter_not_live': ('manual_review', '请在该平台手动处理'),
}


def planned_action(platform: str, blocked_by: str | None) -> dict:
    kind, label = (BLOCKED_ACTIONS.get(blocked_by, ('skip', '未通过发送检查'))
                   if blocked_by else ACTIONS[platform])
    return {'type': kind, 'label': label}
