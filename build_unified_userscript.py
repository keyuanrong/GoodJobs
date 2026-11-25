"""Build the self-contained Tampermonkey entry point for all supported platforms."""

from pathlib import Path
import json


ROOT = Path(__file__).resolve().parent
boss_source = json.dumps((ROOT / 'web_script.js').read_text(encoding='utf-8'), ensure_ascii=False)
multi_source = json.dumps((ROOT / 'multi_platform_test.user.js').read_text(encoding='utf-8'), ensure_ascii=False)

output = f'''// ==UserScript==
// @name         goodJobs · 三平台统一脚本
// @namespace    https://github.com/keyuanrong/resume-agent
// @version      2026-11-25.1
// @description  一个脚本内置 Boss、智联招聘、前程无忧和校招平台适配器
// @match        https://www.zhipin.com/*
// @match        https://www.zhaopin.com/*
// @match        https://sou.zhaopin.com/*
// @match        https://jobs.zhaopin.com/*
// @match        https://www.51job.com/*
// @match        https://we.51job.com/*
// @match        https://jobs.51job.com/*
// @match        https://51job.com/*
// @match        https://*.51job.com/*
// @match        https://yingjiesheng.com/*
// @match        https://*.yingjiesheng.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @grant        unsafeWindow
// @connect      127.0.0.1
// @noframes
// ==/UserScript==

(function () {{
    'use strict';
    if (window.top !== window.self) return;
    const host = location.hostname.toLowerCase();
    const isBoss = host.includes('zhipin.com');
    const isMulti = host.includes('zhaopin.com') || host.includes('51job.com') || host.endsWith('yingjiesheng.com');
    const run = source => {{
        try {{
            // Direct eval keeps the Tampermonkey GM_* APIs available to the embedded adapter.
            eval(source);
        }} catch (error) {{
            const panel = document.createElement('div');
            panel.textContent = `goodJobs 统一脚本执行失败：${{error?.message || error}}`;
            panel.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:12px 16px;border-radius:8px;background:#7f1d1d;color:#fff;font:14px sans-serif';
            (document.body || document.documentElement).appendChild(panel);
        }}
    }};
    if (isBoss) run({boss_source});
    else if (isMulti) run({multi_source});
}})();
'''

(ROOT / 'unified_platform.user.js').write_text(output, encoding='utf-8')
