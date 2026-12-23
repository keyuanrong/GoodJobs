from datetime import datetime, timedelta
import asyncio
import html
import random
import json
import re
import uuid
import copy
from pathlib import Path
from typing import Any
from fastapi import FastAPI, Body, HTTPException, Request
from app_paths import RESOURCE_ROOT, USER_ROOT
from starlette.responses import HTMLResponse, Response
from core import replyMsg, isNeedResume, isNeedWorks, evaluateSingleRouteDelivery
from schema import Msg
from config import Config
from local_strategy_service import analyze_local_resume, build_scoring_from_strategy, generate_local_strategy
from platforms import list_platforms
from delivery_policy import (
    active_strategy, delivery_blocker, matching_rule, planned_action, split_terms as _split_terms,
    strategy_revision,
)
from product_store import get_product_config, list_resumes, save_product_config
from resume_service import delete_resume, get_resume_text_local, save_resume


app = FastAPI()
LOG_PATH = USER_ROOT / 'job_decisions.jsonl'
ACTION_LOG_PATH = USER_ROOT / 'job_actions.jsonl'
JOB_HISTORY_CONTROL_PATH = USER_ROOT / 'data' / 'job_history_control.json'
STATIC_PATH = RESOURCE_ROOT / 'static'
INVALID_COMPANY_NAMES = {'', '公司', '公司信息', '企业', '企业信息', '工商信息', '查看公司', '所属公司'}


def _clean_company(value: Any) -> str:
    company = re.sub(r'\s+', ' ', str(value or '')).strip()
    return '' if company in INVALID_COMPANY_NAMES else company


def _platform_name(row: dict) -> str:
    names = {item['id']: item['name'] for item in list_platforms()}
    return names.get(row.get('platform'), '校招' if row.get('platform') == 'job51_campus' else '未知')


def _report_company(record: dict) -> str:
    company = _clean_company(record.get('company'))
    company_type = str(record.get('companyType') or '').strip()
    if company:
        return f'招聘机构：{company}' if company_type == 'recruiter_agency' else company
    recruiter_company = _clean_company(record.get('recruiterCompany'))
    if recruiter_company:
        return f'招聘机构：{recruiter_company}'
    return '未记录'


def _contact_outcome(action: dict) -> str:
    action_name = action.get('action')
    if action_name in {
        'zhaopin_greeting_sent', 'zhaopin_application_sent', 'application_unconfirmed',
        'job51_application_sent', 'job51_already_applied',
        'job51_campus_application_sent', 'job51_campus_already_applied',
    }:
        return 'attempted'
    if action_name in {'zhaopin_contact_not_sent', 'job51_application_not_sent', 'job51_campus_redirect_skipped'}:
        return 'retry_safe'
    if action_name in {'zhaopin_greeting_failed', 'job51_application_failed'} and re.search(
        r'凭证失效|登录(?:已)?失效|登录过期|请重新登录',
        str(action.get('reason') or ''),
    ):
        return 'retry_safe'
    if action_name in {'zhaopin_contact_clicking', 'job51_application_clicking'}:
        return 'attempted'
    return 'none'


def _platform_contact_attempt_state(platform: str, company: str, title: str) -> str:
    normalized_company = re.sub(r'\s+', '', company).lower()
    normalized_title = re.sub(r'\s+', '', title).lower()
    if not normalized_company or not normalized_title:
        return 'none'
    cutoff = datetime.now() - timedelta(days=7)
    cleared_at_raw = str(_job_history_control().get('clearedAt') or '')
    try:
        cleared_at = datetime.fromisoformat(cleared_at_raw)
    except ValueError:
        cleared_at = datetime.min
    effective_cutoff = max(cutoff, cleared_at)
    for action in reversed(_read_jsonl(ACTION_LOG_PATH)):
        try:
            logged_at = datetime.fromisoformat(str(action.get('loggedAt') or ''))
        except ValueError:
            continue
        if logged_at <= effective_cutoff:
            continue
        action_platform = action.get('platform')
        if not (
            action_platform == platform
            or platform == 'job51' and action_platform == 'job51_campus'
            or platform == 'job51_campus' and action_platform == 'job51'
        ):
            continue
        action_company = re.sub(r'\s+', '', str(action.get('company') or '')).lower()
        action_title = re.sub(r'\s+', '', str(action.get('title') or '')).lower()
        if action_company != normalized_company or action_title != normalized_title:
            continue
        outcome = _contact_outcome(action)
        if outcome != 'none':
            return outcome
    return 'none'


def _json_line(record: dict) -> str:
    """避免职位描述中的 Unicode 行/段分隔符触发编辑器异常换行警告。"""
    return json.dumps(record, ensure_ascii=False).replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')


def _extract_raw_section(raw_job: str, heading: str) -> str:
    match = re.search(
        rf'^# {re.escape(heading)}[ \t]*\r?\n(.*?)(?=\r?\n\r?\n# |\Z)',
        raw_job or '',
        flags=re.MULTILINE | re.DOTALL,
    )
    return match.group(1).strip() if match else ''


REPORT_SALARY_PATTERN = re.compile(
    r'\d+(?:\.\d+)?\s*(?:元|[Kk]|千|万)?\s*(?:-|–|—|~|至)\s*'
    r'\d+(?:\.\d+)?\s*(?:元|[Kk]|千|万)'
    r'(?:\s*/\s*(?:天|月|年)|\s*[·x×]\s*\d+\s*薪)?'
)


def _report_salary(value: Any, fallback_text: Any = '') -> str:
    salary = str(value or '').strip()
    if (
        not salary
        or salary == '[object Object]'
        or len(salary) > 80
        or '\n' in salary
        or salary.startswith('#')
    ):
        salary = ''
    if salary:
        matched = REPORT_SALARY_PATTERN.search(salary)
        if matched:
            return matched.group(0)
        if salary in {'面议', '薪资面议', '薪资保密'}:
            return salary
    # 旧记录中某些新版 51job 卡片没有独立薪资节点，但卡片摘要含薪资。
    # 只对短摘要回退提取，避免把完整 JD 中的奖金或博士年薪误当岗位薪资。
    fallback = ' '.join(str(fallback_text or '').split())
    if 0 < len(fallback) <= 300:
        matched = REPORT_SALARY_PATTERN.search(fallback)
        if matched:
            return matched.group(0)
    return '未记录'


def _normalize_job_payload(job: Any) -> tuple[str, str, str, str]:
    if isinstance(job, dict):
        title = str(job.get('title') or '').strip()
        company = _clean_company(job.get('company'))
        salary = str(job.get('salary') or '').strip()
        detail = str(job.get('detail') or '').strip()
        platform = str(job.get('platform') or 'boss').strip().lower()
        raw_job = f'# 职位名称\n{title}\n\n# 薪资范围\n{salary}\n\n# 职位描述\n{detail}'
        return raw_job, company, salary, platform
    raw_job = str(job or '')
    return raw_job, '', _extract_raw_section(raw_job, '薪资范围'), 'boss'


def append_job_decision_log(result: dict, raw_job: str, delay_ms: int):
    log_record = {
        'loggedAt': datetime.now().isoformat(timespec='seconds'),
        'decisionId': result.get('decisionId'),
        'platform': result.get('platform'),
        'company': result.get('company'),
        'companyType': result.get('company_type'),
        'recruiterCompany': result.get('recruiter_company'),
        'title': result.get('title'),
        'salary': result.get('salary'),
        'detail': result.get('detail'),
        'matchedField': result.get('matched_field'),
        'recommended': result.get('recommended'),
        'threshold': result.get('threshold'),
        'keyword': result.get('keyword'),
        'score': result.get('score'),
        'introduce': result.get('introduce'),
        'resumeIndex': result.get('resumeIndex'),
        'titleScore': result.get('title_score'),
        'detailScore': result.get('detail_score'),
        'comboScore': result.get('combo_score'),
        'titlePenaltyScore': result.get('title_penalty_score'),
        'penaltyScore': result.get('penalty_score'),
        'titleCoreMatches': result.get('title_core_matches'),
        'explicitVlaMatches': result.get('explicit_vla_matches'),
        'policyModelMatches': result.get('policy_model_matches'),
        'robotContextMatches': result.get('robot_context_matches'),
        'modelWorkMatches': result.get('model_work_matches'),
        'dominantProfile': result.get('dominant_profile'),
        'highConfidenceMatch': result.get('high_confidence_match'),
        'reason': result.get('reason'),
        'agentUsed': result.get('agent_used', False),
        'agentDecision': result.get('agent_decision'),
        'agentConfidence': result.get('agent_confidence'),
        'agentReason': result.get('agent_reason'),
        'delayMs': delay_ms,
        'rawJob': raw_job,
    }
    with LOG_PATH.open('a', encoding='utf-8') as f:
        f.write(_json_line(log_record) + '\n')


def append_job_action_log(action: dict):
    action_record = {
        **action,
        'loggedAt': datetime.now().isoformat(timespec='microseconds'),
    }
    with ACTION_LOG_PATH.open('a', encoding='utf-8') as f:
        f.write(_json_line(action_record) + '\n')


def _read_jsonl(path: Path, *, day: str = '') -> list[dict]:
    if not path.exists():
        return []
    records = []
    with path.open('r', encoding='utf-8') as f:
        for line in f:
            if day and day not in line:
                continue
            try:
                record = json.loads(line)
            except (json.JSONDecodeError, TypeError):
                continue
            if isinstance(record, dict) and (not day or str(record.get('loggedAt', '')).startswith(day)):
                records.append(record)
    return records


def _job_history_control() -> dict:
    if not JOB_HISTORY_CONTROL_PATH.exists():
        return {'resetToken': '', 'clearedAt': ''}
    try:
        value = json.loads(JOB_HISTORY_CONTROL_PATH.read_text(encoding='utf-8'))
    except (OSError, json.JSONDecodeError):
        return {'resetToken': '', 'clearedAt': ''}
    return value if isinstance(value, dict) else {'resetToken': '', 'clearedAt': ''}


def _write_job_history_control(value: dict) -> None:
    JOB_HISTORY_CONTROL_PATH.parent.mkdir(parents=True, exist_ok=True)
    temporary = JOB_HISTORY_CONTROL_PATH.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temporary.replace(JOB_HISTORY_CONTROL_PATH)


def _report_action_name(action: dict) -> str:
    """按回执纠正旧脚本的成功误报，保留原始日志和七天去重记录。"""
    name = action.get('action', '')
    if name not in {'zhaopin_application_sent', 'job51_application_sent'}:
        return name
    detail = re.sub(r'\s+', '', str(action.get('detail') or ''))
    if name == 'zhaopin_application_sent' and detail == '继续沟通':
        return 'application_unconfirmed'
    if name == 'job51_application_sent' and re.search(
        r'失败|已取消|未成功|(?:未能?|没有|是否(?:已经?)?)(?:成功)?(?:投递|申请)'
        r'|(?:投递|申请)(?:未能成功|不成功|(?:成功)?了?[吗?？])',
        detail,
    ):
        return 'application_unconfirmed'
    return name


REPORT_ACTION_RESULTS = {
    'job_skip': '读取跳过',
    'job_company_blocked': '公司屏蔽',
    'job_company_unknown': '公司未识别',
    'job_already_talked': '已沟通过',
    'job_below_threshold': '已跳过',
    'job_screened_only': '仅筛选',
    'job_requires_review': '等待审核',
    'greet_queued': '准备沟通',
    'chat_open_requested': '已请求沟通',
    'greet_sent': '已沟通',
    'greet_api_succeeded': '已沟通',
    'zhaopin_greeting_sent': '已沟通',
    'zhaopin_application_sent': '已投递',
    'job51_application_sent': '已投递',
    'chat_greet_sent': '已沟通',
    'greet_message_sent': '已沟通',
    'greet_api_failed': '沟通失败',
    'greet_queue_failed': '沟通失败',
    'greet_failed': '沟通失败',
    'greet_timeout': '沟通超时',
    'zhaopin_greeting_failed': '沟通失败',
    'job51_application_failed': '投递失败',
    'job51_campus_redirect_skipped': '校招外链，未投递',
    'job51_campus_application_sent': '校招平台已投递',
    'job51_campus_already_applied': '校招平台此前已投递',
    'job51_campus_manual_required': '校招平台需人工完成',
    'job51_campus_application_failed': '校招平台投递失败',
    'job51_application_cancelled': '已取消',
    'job51_application_not_sent': '未投递',
    'job51_already_applied': '此前已投递',
    'job51_duplicate_attempt_blocked': '重复投递已拦截',
    'zhaopin_greeting_cancelled': '已取消',
    'chat_greet_failed': '沟通失败',
    'greet_message_failed': '沟通失败',
    'zhaopin_contact_not_sent': '未发送',
    'zhaopin_duplicate_attempt_blocked': '重复沟通已拦截',
    'greet_duplicate_blocked': '重复跳过',
    'job51_insufficient_detail': '信息不足（未评分）',
    'platform_job_detail_failed': '详情未核实（未评分）',
    'greet_blocked': '未获发送许可',
    'job51_application_clicking': '投递结果待核对',
    'zhaopin_contact_clicking': '投递结果待核对',
    'application_unconfirmed': '投递结果待核对',
    'platform_test_planned': '仅筛选',
    'platform_live_planned': '尚未确认发送',
    'platform_test_failed': '测试链路失败',
}

REPORT_GREETING_RESULTS = {
    'job_already_talked': '此前已沟通',
    'job_below_threshold': '未打招呼（低于阈值）',
    'job_screened_only': '未打招呼（仅筛选）',
    'job_requires_review': '未打招呼（待审核）',
    'job_skip': '未打招呼',
    'job_company_blocked': '未打招呼（公司屏蔽）',
    'job_company_unknown': '未打招呼（公司未知）',
    'greet_queued': '准备打招呼',
    'chat_open_requested': '正在打开沟通',
    'greet_sent': '已打招呼',
    'greet_api_succeeded': '已打招呼',
    'zhaopin_greeting_sent': '已打招呼',
    'zhaopin_application_sent': '已投递智联平台简历',
    'job51_application_sent': '已投递前程无忧平台简历',
    'chat_greet_sent': '已打招呼',
    'greet_message_sent': '已打招呼',
    'greet_api_failed': '打招呼失败',
    'greet_queue_failed': '打招呼失败',
    'greet_failed': '打招呼失败',
    'greet_timeout': '打招呼超时',
    'zhaopin_greeting_failed': '打招呼失败',
    'job51_application_failed': '投递失败',
    'job51_campus_redirect_skipped': '未投递（需前往应届生平台）',
    'job51_campus_application_sent': '已投递校招平台简历',
    'job51_campus_already_applied': '此前已投递校招职位',
    'job51_campus_manual_required': '未投递（校招需人工完成）',
    'job51_campus_application_failed': '校招投递失败',
    'job51_application_cancelled': '未投递（已取消）',
    'job51_application_not_sent': '未投递',
    'job51_already_applied': '此前已投递',
    'job51_duplicate_attempt_blocked': '未投递（重复拦截）',
    'zhaopin_greeting_cancelled': '已取消',
    'chat_greet_failed': '打招呼失败',
    'greet_message_failed': '打招呼失败',
    'zhaopin_contact_not_sent': '未打招呼',
    'zhaopin_duplicate_attempt_blocked': '未打招呼（重复拦截）',
    'greet_duplicate_blocked': '未打招呼（重复拦截）',
    'platform_test_planned': '未打招呼（测试模式）',
    'platform_live_planned': '未确认发送',
    'job51_application_clicking': '结果待核对',
    'zhaopin_contact_clicking': '结果待核对',
    'application_unconfirmed': '投递结果待核对',
    'platform_test_failed': '未打招呼（链路失败）',
}


DETAIL_FAILURES = {'job51_insufficient_detail', 'platform_job_detail_failed'}
UNSCORED_ACTIONS = DETAIL_FAILURES | {'job_already_talked', 'job_skip', 'job_company_blocked', 'job_company_unknown'}
DETAIL_REASONS = {
    'external_campus_summary': '校招外链，请手动登录应届生网站申请',
    'detail_access_blocked': '请登录或完成验证',
    'detail_identity_mismatch': '卡片与职位详情不一致',
    'inline_detail_timeout': '右侧详情加载超时',
    'detail_no_response': '详情页未返回',
    'detail_body_missing': '没有读到职位描述',
    'detail_url_invalid': '无效的职位链接',
    'missing': '没有找到对应的职位详情',
    'job_card': '仅有卡片摘要，缺少职位详情',
}


def _report_identity(record: dict) -> tuple:
    return (record.get('platform') or 'boss', _report_company(record),
            record.get('title') or '', record.get('salary') or '')


def build_job_report_rows() -> list[dict]:
    decisions = [
        decision for decision in _read_jsonl(LOG_PATH)
        if decision.get('introduce') != '测试用打招呼语'
    ]
    actions = _read_jsonl(ACTION_LOG_PATH)
    result_by_decision_id = {}
    greeting_by_decision_id = {}
    planned_by_decision_id = {}
    actions_by_job = {}
    for action in actions:
        name = _report_action_name(action)
        result = REPORT_ACTION_RESULTS.get(name)
        if not result or name in UNSCORED_ACTIONS:
            continue
        greeting = REPORT_GREETING_RESULTS.get(name, '未打招呼')
        if name in {'greet_blocked', 'zhaopin_greeting_failed', 'job51_application_failed',
                    'zhaopin_contact_not_sent', 'job51_application_not_sent', 'application_unconfirmed'} and action.get('reason'):
            result += ' · ' + str(action['reason'])[:200]
        decision_id = action.get('decisionId')
        if decision_id:
            if name == 'platform_live_planned' and action.get('blockedBy'):
                result, greeting = '已跳过', '未发送'
            result_by_decision_id[decision_id] = result
            greeting_by_decision_id[decision_id] = greeting
            planned = action.get('plannedActions')
            if isinstance(planned, list):
                planned_by_decision_id[decision_id] = '、'.join(
                    str(item.get('label') or item.get('type') or '') if isinstance(item, dict) else str(item)
                    for item in planned
                    if item
                )
            continue
        # Very old logs lack decision IDs. Never borrow a result from another company or site.
        key = _report_identity(action)
        actions_by_job.setdefault(key, []).append((
            action.get('loggedAt') or '',
            result,
            greeting,
        ))

    rows = []
    for decision in decisions:
        raw_job = decision.get('rawJob') or ''
        title = decision.get('title') or _extract_raw_section(raw_job, '职位名称') or '未识别岗位'
        salary = _report_salary(
            decision.get('salary') or _extract_raw_section(raw_job, '薪资范围'),
            decision.get('detail') or _extract_raw_section(raw_job, '职位描述'),
        )
        company = _report_company(decision)
        logged_at = decision.get('loggedAt') or ''
        result = result_by_decision_id.get(decision.get('decisionId'))
        greeting_status = greeting_by_decision_id.get(decision.get('decisionId'))
        if not result and not decision.get('decisionId'):
            candidates = actions_by_job.get(_report_identity(decision), [])
            nearby = []
            for item in candidates:
                try:
                    seconds = (datetime.fromisoformat(item[0]) - datetime.fromisoformat(logged_at)).total_seconds()
                except (TypeError, ValueError):
                    continue
                if 0 <= seconds <= 120:
                    nearby.append(item)
            if nearby:
                result = nearby[-1][1]
                greeting_status = nearby[-1][2]
        if not result:
            result = '已评分'
        if not greeting_status:
            greeting_status = '未打招呼'
        rows.append({
            'loggedAt': logged_at,
            'platform': decision.get('platform') or 'boss',
            'company': company,
            'title': title,
            'salary': salary,
            'score': decision.get('score'),
            'greetingStatus': greeting_status,
            'plannedActions': planned_by_decision_id.get(decision.get('decisionId')) or '无',
            'result': result,
        })

    # 已聊过和详情读取失败的岗位不会进入评分接口，单独补入报告。
    for action in actions:
        name = action.get('action')
        if name not in UNSCORED_ACTIONS and name != 'platform_test_failed':
            continue
        reason = str(action.get('reason') or '')
        if name in DETAIL_FAILURES:
            reason = DETAIL_REASONS.get(reason, '未能核实职位详情')
        rows.append({
            'loggedAt': action.get('loggedAt') or '',
            'platform': action.get('platform') or 'boss',
            'company': _report_company(action),
            'title': action.get('title') or '未识别岗位',
            'salary': _report_salary(action.get('salary')),
            'score': action.get('score'),
            'greetingStatus': REPORT_GREETING_RESULTS.get(action.get('action'), '未打招呼'),
            'plannedActions': '无',
            'result': REPORT_ACTION_RESULTS[name] + (f' · {reason}' if reason else ''),
        })
    rows.sort(key=lambda row: row['loggedAt'], reverse=True)
    return rows


def build_job_history_rows(expire_days: int = 7) -> list[dict]:
    """用服务端处理日志展示浏览器七天去重记录的可读信息。"""
    now = datetime.now()
    cutoff = now - timedelta(days=max(0, expire_days))
    cleared_at_raw = str(_job_history_control().get('clearedAt') or '')
    try:
        cleared_at = datetime.fromisoformat(cleared_at_raw)
    except ValueError:
        cleared_at = datetime.min
    effective_cutoff = max(cutoff, cleared_at)
    rows = []
    seen = set()
    # 从联系动作本身计算保护时间。仅评分不计入，明确未投出的记录允许重试。
    for action in reversed(_read_jsonl(ACTION_LOG_PATH)):
        name = _report_action_name(action)
        platform = action.get('platform') or 'boss'
        outcome = _contact_outcome(action)
        if platform == 'boss' and name in {'greet_api_succeeded', 'greet_api_failed', 'job_already_talked',
                                           'greet_sent', 'greet_failed', 'greet_timeout', 'chat_greet_sent'}:
            outcome = 'attempted'
        if outcome == 'none':
            continue
        try:
            checked_at = datetime.fromisoformat(str(action.get('loggedAt') or ''))
        except ValueError:
            continue
        if checked_at <= effective_cutoff:
            continue
        company = _report_company(action)
        title = str(action.get('title') or '未识别岗位')
        if company == '未记录' and title == '未识别岗位':
            continue
        key = (platform, company, title, action.get('salary') if platform == 'boss' else None)
        if key in seen:
            continue
        seen.add(key)
        if outcome == 'retry_safe':
            continue
        row = {
            'platform': platform, 'company': company, 'title': title,
            'loggedAt': action['loggedAt'], 'score': action.get('score'),
            'greetingStatus': REPORT_GREETING_RESULTS.get(name, '结果待核对'),
        }
        expires_at = checked_at + timedelta(days=expire_days)
        remaining_seconds = max(0, int((expires_at - now).total_seconds()))
        remaining_days, remainder = divmod(remaining_seconds, 24 * 60 * 60)
        remaining_hours = remainder // (60 * 60)
        rows.append({
            **row,
            'expiresAt': expires_at.isoformat(timespec='seconds'),
            'remaining': f'{remaining_days}天{remaining_hours}小时',
        })
    return sorted(rows, key=lambda row: row['loggedAt'], reverse=True)


@app.get('/api/job-history/control', summary='获取七天去重控制状态')
async def api_job_history_control():
    control = _job_history_control()
    return {
        'resetToken': str(control.get('resetToken') or ''),
        'clearedAt': str(control.get('clearedAt') or ''),
    }


@app.post('/api/job-history/clear', summary='一键清空七天去重记录')
async def api_clear_job_history():
    cleared_at = datetime.now().isoformat(timespec='microseconds')
    control = {'resetToken': uuid.uuid4().hex, 'clearedAt': cleared_at}
    _write_job_history_control(control)
    append_job_action_log({'action': 'job_history_cleared', 'scene': 'product_console'})
    return {'success': True, **control}


@app.get('/job-report', response_class=HTMLResponse, summary='查看岗位处理报告')
async def get_job_report():
    rows = build_job_report_rows()
    table_rows = ''.join(
        '<tr>'
        f'<td>{html.escape((row["loggedAt"] or "未记录").replace("T", " ")[:19])}</td>'
        f'<td>{html.escape(_platform_name(row))}</td>'
        f'<td>{html.escape(str(row["company"]))}</td>'
        f'<td>{html.escape(str(row["title"]))}</td>'
        f'<td class="score">{html.escape(str(row["score"] if row["score"] is not None else "-"))}</td>'
        f'<td>{html.escape(str(row.get("greetingStatus") or "未打招呼"))}</td>'
        f'<td>{html.escape(str(row["salary"]))}</td>'
        f'<td>{html.escape(str(row.get("plannedActions") or "无"))}</td>'
        f'<td>{html.escape(str(row["result"]))}</td>'
        '</tr>'
        for row in rows
    )
    page = f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>岗位处理记录</title><style>
body{{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:24px;color:#1f2937;background:#f6f7f9}}
.wrap{{max-width:1400px;margin:auto}}h1{{font-size:24px;margin:0 0 8px}}.meta{{color:#6b7280;margin-bottom:16px}}
input{{width:320px;max-width:100%;padding:9px 12px;border:1px solid #d1d5db;border-radius:8px;margin-bottom:14px}}
.table-wrap{{overflow-x:hidden;background:white;border:1px solid #e5e7eb;border-radius:10px}}
table{{width:100%;border-collapse:collapse;table-layout:fixed;font-size:14px}}
th,td{{padding:9px 8px;border-bottom:1px solid #eee;text-align:left;vertical-align:top;white-space:normal;overflow-wrap:anywhere;line-height:1.4}}
th{{position:sticky;top:0;background:#f9fafb}}tr:hover{{background:#f9fafb}}.score{{font-weight:700}}
.col-time{{width:12%}}.col-platform{{width:6%}}.col-company{{width:18%}}.col-title{{width:22%}}
.col-score{{width:5%}}.col-greeting{{width:11%}}.col-salary{{width:9%}}.col-plan{{width:8%}}.col-result{{width:9%}}
@media (max-width:900px){{body{{margin:10px}}table{{font-size:12px}}th,td{{padding:7px 4px}}.wrap{{min-width:0}}}}
</style></head><body><div class="wrap"><h1>岗位处理记录</h1>
<div class="meta">共 {len(rows)} 条记录 · 详情未核实的岗位不会评分或投递。 <a href="/">返回控制台</a></div>
<input id="filter" placeholder="搜索公司、岗位、结果……">
<div class="table-wrap"><table><colgroup><col class="col-time"><col class="col-platform"><col class="col-company"><col class="col-title"><col class="col-score"><col class="col-greeting"><col class="col-salary"><col class="col-plan"><col class="col-result"></colgroup><thead><tr><th>时间</th><th>平台</th><th>公司</th><th>岗位</th><th>分数</th><th>投递或沟通状态</th><th>薪资</th><th>预计动作</th><th>结果</th></tr></thead>
<tbody id="rows">{table_rows}</tbody></table></div></div>
<script>document.getElementById('filter').addEventListener('input',function(){{const q=this.value.toLowerCase();document.querySelectorAll('#rows tr').forEach(r=>r.hidden=!r.textContent.toLowerCase().includes(q));}});</script>
</body></html>'''
    return HTMLResponse(page)


@app.get('/job-history', response_class=HTMLResponse, summary='查看七天岗位去重记录')
async def get_job_history():
    rows = build_job_history_rows()
    table_rows = ''.join(
        '<tr>'
        f'<td>{html.escape((row["loggedAt"] or "未记录").replace("T", " ")[:19])}</td>'
        f'<td>{html.escape(_platform_name(row))} · {html.escape(str(row["company"]))}</td>'
        f'<td>{html.escape(str(row["title"]))}</td>'
        f'<td class="score">{html.escape(str(row["score"] if row["score"] is not None else "-"))}</td>'
        f'<td>{html.escape(str(row.get("greetingStatus") or "未打招呼"))}</td>'
        f'<td>{html.escape(str(row["remaining"]))}</td>'
        '</tr>'
        for row in rows
    ) or '<tr><td colspan="6" class="empty">当前没有七天去重记录</td></tr>'
    page = f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>七天去重记录</title><style>
body{{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:24px;color:#1f2937;background:#f6f7f9}}
.wrap{{max-width:1400px;margin:auto}}h1{{font-size:24px;margin:0 0 8px}}.meta{{color:#6b7280;margin-bottom:16px}}
.head{{display:flex;align-items:center;justify-content:space-between;gap:16px}}
button{{border:0;border-radius:8px;padding:10px 16px;background:#b42318;color:white;font-weight:700;cursor:pointer}}button:disabled{{opacity:.55;cursor:wait}}
.table-wrap{{overflow-x:hidden;background:white;border:1px solid #e5e7eb;border-radius:10px}}
table{{width:100%;border-collapse:collapse;table-layout:fixed;font-size:14px}}
th,td{{padding:10px 9px;border-bottom:1px solid #eee;text-align:left;vertical-align:top;white-space:normal;overflow-wrap:anywhere;line-height:1.4}}
th{{position:sticky;top:0;background:#f9fafb}}tr:hover{{background:#f9fafb}}.score{{font-weight:700}}.empty{{text-align:center;color:#6b7280;padding:24px}}
.time{{width:15%}}.company{{width:24%}}.title{{width:27%}}.score-col{{width:7%}}.greeting{{width:15%}}.remaining{{width:12%}}
@media (max-width:900px){{body{{margin:10px}}table{{font-size:12px}}th,td{{padding:7px 4px}}}}
</style></head><body><div class="wrap">
<div class="head"><div><h1>七天去重记录</h1><div class="meta">共 {len(rows)} 条联系或尝试记录，实际去重以平台脚本为准。仅筛选不占用名额。 <a href="/">返回控制台</a></div></div><button id="clear-history">一键清空</button></div>
<div class="table-wrap"><table><colgroup><col class="time"><col class="company"><col class="title"><col class="score-col"><col class="greeting"><col class="remaining"></colgroup><thead><tr><th>处理时间</th><th>平台与公司</th><th>岗位</th><th>分数</th><th>投递或沟通状态</th><th>剩余保护时间</th></tr></thead><tbody>{table_rows}</tbody></table></div>
</div><script>
document.getElementById('clear-history').addEventListener('click',async function(){{
  if(!confirm('确定清空全部七天去重记录吗？清空后已处理岗位可能会被再次检查或联系。'))return;
  this.disabled=true;this.textContent='正在清空…';
  try{{const response=await fetch('/api/job-history/clear',{{method:'POST'}});if(!response.ok)throw new Error('请求失败');location.reload();}}
  catch(error){{alert('清空失败，请确认后台仍在运行');this.disabled=false;this.textContent='一键清空';}}
}});
</script></body></html>'''
    return HTMLResponse(page)


def _execution_mode_for_strategy(strategy: dict | None) -> str:
    """界面取消独立运行环境后，由投递方式唯一决定是否允许真实操作。"""
    return 'live' if (strategy or {}).get('deliveryMode') == 'auto' else 'test'


def _effective_client_config() -> dict:
    client = copy.deepcopy(Config.get_client_config())
    frontend = client.setdefault('frontend', {})
    frontend['jobHistoryResetToken'] = str(_job_history_control().get('resetToken') or '')
    product_config = get_product_config(public=False)
    strategy = active_strategy(product_config)
    client['tags'] = _split_terms(strategy.get('searchKeywords'))
    client['strategyConfirmed'] = bool(strategy)
    client['strategyRevision'] = strategy_revision(strategy)
    frontend['thread'] = max(0, min(100, _int_or_default(strategy.get('threshold'), frontend.get('thread', 80))))
    frontend['companyBlockKeywords'] = _split_terms(strategy.get('companyBlockKeywords'))
    frontend['maxJobsPerRun'] = 0
    frontend['maxJobsPerKeyword'] = max(1, min(1000, _int_or_default(strategy.get('jobsPerKeyword'), 3)))
    # 保留旧版 BOSS 客户端的仅首次招呼开关。
    execution_mode = _execution_mode_for_strategy(strategy)
    frontend['onlyGreet'] = True
    client['productMode'] = product_config.get('mode', 'manual')
    client['deliveryMode'] = strategy.get('deliveryMode', 'screen_only')
    client['executionMode'] = execution_mode
    client['platforms'] = copy.deepcopy(product_config.get('platforms', {}))
    client['resumeId'] = strategy.get('resumeId')
    return client


def _int_or_default(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


SCORING_MAP_FIELDS = {
    'title_block_keywords', 'title_penalty_keywords', 'title_strong_keywords',
    'title_medium_keywords', 'detail_infra_keywords', 'detail_support_keywords',
    'detail_negative_keywords',
}
SCORING_LIST_FIELDS = {
    'title_core_keywords', 'explicit_vla_keywords', 'detail_policy_model_keywords',
    'detail_robot_context_keywords', 'detail_model_work_keywords',
    'detail_rl_dominant_keywords', 'detail_data_engineering_keywords',
    'detail_localization_keywords', 'title_data_engineering_keywords',
    'title_control_keywords', 'title_localization_keywords',
}


def _normalize_score_map(value: Any) -> dict[str, int]:
    if not isinstance(value, dict):
        return {}
    result = {}
    for raw_keyword, raw_score in value.items():
        keyword = str(raw_keyword or '').strip()
        if keyword:
            result[keyword] = max(0, min(100, _int_or_default(raw_score, 0)))
    return result


def _normalize_scoring(value: Any, strategy: dict) -> dict:
    scoring = value if isinstance(value, dict) else {}
    has_rules = any(
        bool(scoring.get(field))
        for field in SCORING_MAP_FIELDS | SCORING_LIST_FIELDS
    )
    if not has_rules:
        scoring = build_scoring_from_strategy(strategy)
    elif not scoring.get('title_strong_keywords') and not scoring.get('title_medium_keywords'):
        # 初次只填了描述权重或扣分词时，仍要为搜索词生成标题分。
        scoring = {**scoring, 'title_strong_keywords': build_scoring_from_strategy(strategy)['title_strong_keywords']}
    normalized = {field: _normalize_score_map(scoring.get(field)) for field in SCORING_MAP_FIELDS}
    normalized.update({field: _split_terms(scoring.get(field)) for field in SCORING_LIST_FIELDS})
    return normalized


def _normalize_strategy(strategy: dict, *, source: str, confirmed: bool) -> dict:
    normalized = dict(strategy or {})
    for key in ('searchKeywords', 'excludedKeywords', 'companyBlockKeywords', 'targetRoles', 'preferredSkills'):
        normalized[key] = _split_terms(normalized.get(key))
    if confirmed and not normalized['searchKeywords']:
        raise HTTPException(status_code=400, detail='请至少填写一个搜索关键词')
    normalized['threshold'] = max(0, min(100, _int_or_default(normalized.get('threshold'), 80)))
    normalized['jobsPerKeyword'] = max(1, min(1000, _int_or_default(normalized.get('jobsPerKeyword'), 3)))
    for obsolete in ('dailyLimit', 'cities', 'jobType', 'minimumSalary', 'greeting'):
        normalized.pop(obsolete, None)
    normalized['deliveryMode'] = 'auto' if normalized.get('deliveryMode') == 'auto' else 'screen_only'
    normalized.pop('resumeDelivery', None)
    normalized['scoring'] = _normalize_scoring(normalized.get('scoring'), normalized)
    normalized['source'] = source
    normalized['confirmed'] = confirmed
    return normalized


@app.get('/', response_class=HTMLResponse, summary='产品控制台')
async def product_home():
    index_path = STATIC_PATH / 'index.html'
    if not index_path.exists():
        return HTMLResponse('<h1>GoodJobs</h1><p>控制台资源缺失。</p>', status_code=500)
    return HTMLResponse(index_path.read_text(encoding='utf-8'))


@app.get('/assets/{asset_name}', summary='控制台静态资源')
async def product_asset(asset_name: str):
    allowed = {'app.js': 'application/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8'}
    if asset_name not in allowed:
        raise HTTPException(status_code=404, detail='资源不存在')
    path = STATIC_PATH / asset_name
    if not path.exists():
        raise HTTPException(status_code=404, detail='资源不存在')
    return Response(path.read_bytes(), media_type=allowed[asset_name])


@app.get('/goodjobs.user.js', summary='安装三平台统一脚本')
async def install_userscript():
    script = STATIC_PATH.parent / 'unified_platform.user.js'
    if not script.is_file():
        raise HTTPException(status_code=404, detail='缺少统一脚本，请重新解压完整安装包')
    return Response(script.read_bytes(), media_type='application/javascript; charset=utf-8',
                    headers={'Cache-Control': 'no-store'})


@app.get('/api/app-info', summary='读取本机版本')
async def app_info():
    path = STATIC_PATH.parent / 'unified_platform.user.js'
    if not path.is_file():
        raise HTTPException(status_code=404, detail='缺少统一脚本，请重新解压完整安装包')
    with path.open(encoding='utf-8') as script:
        version = re.search(r'^//\s+@version\s+(\S+)', script.read(2048), re.MULTILINE)
    if not version:
        raise HTTPException(status_code=500, detail='无法读取脚本版本')
    return {'name': 'GoodJobs', 'scriptVersion': version[1], 'desktop': hasattr(app.state, 'quit_desktop'),
            'embedded': hasattr(app.state, 'embedded_host')}


@app.post('/api/quit', summary='退出本机桌面应用')
async def quit_desktop(request: Request):
    if not hasattr(app.state, 'quit_desktop'):
        raise HTTPException(status_code=404, detail='当前不是桌面版')
    host = getattr(app.state, 'embedded_host', '127.0.0.1:8000')
    if (request.headers.get('origin') != 'http://' + host
            or request.headers.get('host') != host
            or request.headers.get('x-goodjobs-quit') != '1'):
        raise HTTPException(status_code=403, detail='请在本机控制台退出')
    app.state.quit_desktop()
    return {'ok': True}


@app.get('/api/product-config', summary='获取产品配置')
async def api_get_product_config():
    return get_product_config()


@app.put('/api/product-config', summary='更新产品配置')
async def api_update_product_config(payload: dict = Body(...)):
    return save_product_config({'platforms': _platform_switches(payload.get('platforms', {}))})


def _platform_switches(platforms: dict) -> dict:
    allowed = {item['id'] for item in list_platforms()}
    if not isinstance(platforms, dict) or any(
        key not in allowed or not isinstance(values, dict) or type(values.get('enabled')) is not bool
        for key, values in platforms.items()
    ):
        raise HTTPException(status_code=400, detail='平台开关无效')
    return {key: {'enabled': values['enabled']} for key, values in platforms.items()}


@app.get('/api/platforms', summary='获取招聘平台能力')
async def api_platforms():
    config = get_product_config(public=False)
    enabled = config.get('platforms', {})
    return [
        {**platform, 'enabled': bool(enabled.get(platform['id'], {}).get('enabled'))}
        for platform in list_platforms()
    ]


@app.get('/api/resumes', summary='获取简历列表')
async def api_resumes():
    return list_resumes()


@app.post('/api/resumes', summary='上传本地简历')
async def api_upload_resume(payload: dict = Body(...)):
    try:
        return save_resume(
            str(payload.get('name') or 'resume'),
            str(payload.get('mimeType') or ''),
            str(payload.get('dataBase64') or ''),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.delete('/api/resumes/{resume_id}', summary='移除上传错误的本地简历')
async def api_delete_resume(resume_id: str):
    try:
        deleted = delete_resume(resume_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    config = get_product_config(public=False)
    if config.get('strategy', {}).get('resumeId') == resume_id:
        updated = {**config['strategy'], 'resumeId': None, 'confirmed': False, 'deliveryMode': 'screen_only'}
        save_product_config({'strategy': updated, 'candidateProfile': {}}, replace_strategy=True)
    return {'success': True, 'id': resume_id, 'name': deleted.get('name')}


@app.post('/api/strategy/manual', summary='保存手动求职策略')
async def api_manual_strategy(payload: dict = Body(...)):
    fields = dict(payload)
    platforms = fields.pop('platforms', None)
    strategy = _normalize_strategy(fields, source='manual', confirmed=True)
    update = {'strategy': strategy, 'candidateProfile': {}}
    if platforms is not None:
        update['platforms'] = _platform_switches(platforms)
    return save_product_config(update, replace_strategy=True)


@app.post('/api/local/analyze-resume', summary='本地解析简历并生成本地评分词库')
async def api_local_analyze_resume(payload: dict = Body(...)):
    resume_id = str(payload.get('resumeId') or '')
    try:
        resume = get_resume_text_local(resume_id)
        analysis = await asyncio.to_thread(
            analyze_local_resume,
            str(resume.get('text') or ''),
            filename=str(resume.get('record', {}).get('name') or ''),
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    directions = analysis.get('candidateDirections', [])
    profile = {
        'summary': f"识别到 {len(directions)} 个可能方向，请选择你真正想投递的方向",
        'skills': [],
        'targetRoleHints': [],
        'templateIds': [],
    }
    return {
        'profile': profile,
        'draftStrategy': None,
        'warnings': ['分析结果只是候选方向，在你点击“按这个方向重建词库”之前不会修改当前策略。'],
        'candidateDirections': directions,
        'selectedDirectionId': None,
        'recommendedDirectionId': analysis.get('recommendedDirectionId'),
    }


@app.post('/api/local/build-strategy', summary='按用户选择的方向重建本地评分词库')
async def api_local_build_strategy(payload: dict = Body(...)):
    resume_id = str(payload.get('resumeId') or '')
    direction_id = str(payload.get('directionId') or '')
    if not direction_id:
        raise HTTPException(status_code=400, detail='请选择一个目标岗位方向')
    try:
        resume = get_resume_text_local(resume_id)
        generated = await asyncio.to_thread(
            generate_local_strategy,
            str(resume.get('text') or ''),
            resume_id=resume_id,
            filename=str(resume.get('record', {}).get('name') or ''),
            direction_id=direction_id,
            user_excluded=_split_terms(payload.get('excludedKeywords')),
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    draft = _normalize_strategy(
        generated.get('draftStrategy', {}),
        source='local_resume',
        confirmed=False,
    )
    profile = generated.get('profile') if isinstance(generated.get('profile'), dict) else {}
    if payload.get('previewOnly') is not True:
        save_product_config({
            'candidateProfile': profile,
            'strategy': draft,
        }, replace_strategy=True)
    return {
        'profile': profile,
        'draftStrategy': draft,
        'warnings': generated.get('warnings', []),
        'candidateDirections': generated.get('candidateDirections', []),
        'selectedDirectionId': generated.get('selectedDirectionId'),
    }


@app.post('/api/strategy/confirm', summary='修改并确认当前求职策略')
async def api_confirm_strategy(payload: dict | None = Body(default=None)):
    config = get_product_config(public=False)
    current = dict(config.get('strategy', {}))
    if isinstance(payload, dict):
        current.update(payload)
        if 'searchKeywords' in payload and 'targetRoles' not in payload:
            current['targetRoles'] = payload['searchKeywords']
    strategy = _normalize_strategy(
        current,
        source='local_resume' if current.get('source') == 'local_resume' else 'manual',
        confirmed=True,
    )
    return save_product_config({'strategy': strategy}, replace_strategy=True)


@app.get('/api/dashboard', summary='获取运行概览')
async def api_dashboard():
    today = datetime.now().date().isoformat()
    decisions = _read_jsonl(LOG_PATH, day=today)
    actions = [_report_action_name(item) for item in _read_jsonl(ACTION_LOG_PATH, day=today)]
    threshold = _int_or_default(active_strategy(get_product_config(public=False)).get('threshold'), 80)

    def count(names):
        return sum(name in names for name in actions)

    applied = count({'zhaopin_application_sent', 'job51_application_sent'})
    greetings = count({'greet_api_succeeded', 'zhaopin_greeting_sent'})
    unconfirmed = count({'application_unconfirmed'})
    return {
        'scanned': len(decisions) + count(UNSCORED_ACTIONS),
        'scored': len(decisions),
        'incomplete': count(DETAIL_FAILURES | {'job_skip'}),
        'recommended': sum(bool(item.get('recommended', _int_or_default(item.get('score'), 0) >= threshold))
                           for item in decisions),
        'applied': applied,
        'unconfirmed': unconfirmed,
        'greetings': greetings,
        'greeted': applied + greetings,  # 保留旧版控制台使用的成功总数
        'blocked': count({'job_company_blocked'}) + sum(item.get('matchedField') == 'company_block' for item in decisions),
        'review': unconfirmed + count({'job_requires_review', 'job_company_unknown'}),
        'failed': count({'greet_api_failed', 'greet_failed', 'greet_timeout', 'platform_test_failed',
                         'zhaopin_greeting_failed', 'job51_application_failed'} | DETAIL_FAILURES),
    }


@app.post('/api/execution/plan', summary='生成平台执行计划')
async def api_execution_plan(payload: dict = Body(...)):
    product_config = get_product_config(public=False)
    strategy = active_strategy(product_config)
    job = payload.get('job') if isinstance(payload.get('job'), dict) else {}
    decision = payload.get('decision') if isinstance(payload.get('decision'), dict) else {}
    platform = str(payload.get('platform') or job.get('platform') or '').lower()
    company = _clean_company(job.get('company'))
    title = str(job.get('title') or '').strip()
    contact_state = (_platform_contact_attempt_state(platform, company, title)
                     if platform in {'zhaopin', 'job51'} else 'none')
    blocked_by = delivery_blocker(
        product_config, platform, {**job, 'company': company}, decision,
        attempted=contact_state == 'attempted',
    )
    return {
        'platform': platform,
        'executionMode': _execution_mode_for_strategy(strategy),
        'deliveryMode': strategy.get('deliveryMode', 'screen_only'),
        'confirmedByUser': payload.get('confirmedByUser') is True,
        'manualConfirmationRequired': False,
        'contactAttempted': contact_state == 'attempted',
        'contactRetrySafe': contact_state == 'retry_safe',
        'allowExecute': blocked_by is None,
        'blockedBy': blocked_by,
        'plannedActions': [planned_action(platform, blocked_by)],
    }


@app.get("/tags", summary="获取职位标签")
async def get_tags():
    return {
        'tags': _effective_client_config()['tags']
    }


@app.get("/get-introduce", summary="获取自我介绍")
async def get_introduce():
    return {
        'introduce': _effective_client_config()['introduce']
    }


@app.get("/client-config", summary="获取前端运行配置")
async def get_client_config():
    return _effective_client_config()


@app.post("/get-job-score", summary="获取职位匹配度")
async def get_job_score(job: Any = Body(..., description="职位信息")):
    raw_job, company, salary, platform = _normalize_job_payload(job)
    company_type = str(job.get('companyType') or '').strip() if isinstance(job, dict) else ''
    recruiter_company = _clean_company(job.get('recruiterCompany')) if isinstance(job, dict) else ''
    product_config = get_product_config(public=False)
    strategy = active_strategy(product_config)
    scoring = (strategy.get('scoring') or build_scoring_from_strategy(strategy)) if strategy else None
    result = evaluateSingleRouteDelivery(raw_job, scoring=scoring)
    result['platform'] = platform
    rule, keyword = matching_rule(strategy, company, result['title'], result['detail'])
    if rule:
        result.update(
            blocked=True, score=0, final_score=0, matched_field=rule, keyword=keyword,
            reason='命中用户求职策略中的公司黑名单' if rule == 'company_block' else '命中用户求职策略中的排除条件',
        )

    # 所有平台统一要求公司名称；缺失时可以评分，但绝不允许自动联系。
    if not company:
        result['company_missing'] = True
        result['requires_review'] = True
        result['reason'] = f"{result.get('reason')}；未识别公司名称，已强制转人工审核"

    result['decisionId'] = uuid.uuid4().hex
    result['company'] = company
    result['company_type'] = company_type
    result['recruiter_company'] = recruiter_company
    result['salary'] = salary
    delivery_mode = strategy.get('deliveryMode', 'screen_only') if strategy else 'screen_only'
    execution_mode = _execution_mode_for_strategy(strategy)
    normalized_job = {**(job if isinstance(job, dict) else {}), 'platform': platform, 'company': company}
    blocker = delivery_blocker(product_config, platform, normalized_job, result)
    result['autoSend'] = blocker is None
    result['threshold'] = strategy.get('threshold', 80)
    result['recommended'] = blocker in {None, 'screen_only', 'platform_disabled'}
    delay_ms = max(0, Config.job_score_delay_base_ms + random.randint(
        -Config.job_score_delay_jitter_ms,
        Config.job_score_delay_jitter_ms,
    ))
    time_str = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    title = result['title'] or '未识别标题'
    keyword = result['keyword'] or '无'
    matched_field_map = {
        'title': '岗位名称',
        'detail': '职位描述',
        'none': '未命中',
        'title_negative': '标题负向拦截',
        'strategy_negative': '用户排除条件',
        'company_block': '公司黑名单',
    }
    print(
        f"[{time_str}] /get-job-score | "
        f"title={title} | "
        f"matched={matched_field_map.get(result['matched_field'], result['matched_field'])} | "
        f"keyword={keyword} | "
        f"title_score={result['title_score']} | "
        f"detail_score={result['detail_score']} | "
        f"combo_score={result['combo_score']} | "
        f"title_penalty_score={result.get('title_penalty_score', 0)} | "
        f"penalty_score={result['penalty_score']} | "
        f"delay_ms={delay_ms} | "
        f"score={result['score']} | "
        f"reason={result['reason']}",
        flush=True
    )
    append_job_decision_log(result, raw_job, delay_ms)
    await asyncio.sleep(delay_ms / 1000)
    return {
        'score': result['score'],
        'introduce': result['introduce'],
        'resumeIndex': result['resumeIndex'],
        'decisionId': result['decisionId'],
        'autoSend': result['autoSend'],
        'blocked': bool(result.get('blocked')),
        'blockedBy': blocker,
        'strategyRevision': strategy_revision(strategy),
        'decisionMode': delivery_mode,
        'executionMode': execution_mode,
        'agentUsed': result.get('agent_used', False),
        'agentDecision': result.get('agent_decision'),
        'reason': result.get('reason'),
        'company': company,
        'companyMissing': result.get('company_missing', False),
    }


@app.post("/log-action", summary="记录前端动作日志")
async def log_action(action: dict = Body(..., description="动作日志")):
    append_job_action_log(action)
    return {'success': True}


@app.post("/reply", summary="回复消息")
async def reply(msgs: list[Msg] = Body(..., description="消息列表")):
    try:
        return replyMsg(msgs, '', Config.character)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


@app.post("/is-need-resume", summary="是否需要简历")
async def is_need_resume(msgs: list[Msg] = Body(..., description="消息列表")):
    try:
        return {
            'need': isNeedResume(msgs)
        }
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


@app.post("/is-need-works", summary="是否需要作品集")
async def is_need_works(msgs: list[Msg] = Body(..., description="消息列表")):
    try:
        return {
            'need': isNeedWorks(msgs)
        }
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e)) from e


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000, reload=False)
