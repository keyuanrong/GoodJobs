"""Build one readable, self-contained userscript from the two platform adapters."""

from pathlib import Path
import re
from textwrap import indent


ROOT = Path(__file__).resolve().parent


def build() -> str:
    scripts = [(ROOT / filename).read_text(encoding='utf-8')
               for filename in ('web_script.js', 'multi_platform_test.user.js')]
    boss, multi = [script.split('// ==/UserScript==', 1)[1].strip() for script in scripts]
    version = re.search(r"const SCRIPT_VERSION = '([^']+)'", multi)[1]
    metadata = []
    for script in scripts:
        for line in script.split('// ==/UserScript==', 1)[0].splitlines():
            if re.match(r'// @(match|grant|connect|noframes)\b', line) and line not in metadata:
                metadata.append(line)
    return f"""// ==UserScript==
// @name         goodJobs · 三平台统一脚本
// @namespace    https://github.com/keyuanrong/resume-agent
// @version      {version}
// @description  使用本地规则筛选 BOSS 直聘、智联招聘、前程无忧的岗位
// @match        http://127.0.0.1/*
{chr(10).join(metadata)}
// ==/UserScript==

(function () {{
    'use strict';
    if (window.top !== window.self) return;
    // The console can check this browser's script version, never its settings or jobs.
    if (location.origin === 'http://127.0.0.1:8000' && location.pathname === '/') {{
        const announce = () => window.dispatchEvent(new CustomEvent('goodjobs:ready', {{
            detail: JSON.stringify({{version: '{version}'}}),
        }}));
        window.addEventListener('goodjobs:check', announce);
        announce();
        return;
    }}
    const host = location.hostname.toLowerCase();
    try {{
        if (host === 'www.zhipin.com') {{
{indent(boss, '            ')}
        }} else if (['zhaopin.com', '51job.com', 'yingjiesheng.com'].some(
            domain => host === domain || host.endsWith('.' + domain)
        )) {{
{indent(multi, '            ')}
        }}
    }} catch (error) {{
        const panel = document.createElement('div');
        panel.textContent = `goodJobs 统一脚本执行失败：${{error?.message || error}}`;
        panel.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:12px 16px;border-radius:8px;background:#7f1d1d;color:#fff;font:14px sans-serif';
        (document.body || document.documentElement).appendChild(panel);
    }}
}})();
"""


if __name__ == '__main__':
    (ROOT / 'unified_platform.user.js').write_text(build(), encoding='utf-8')
