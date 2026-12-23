// ==UserScript==
// @name         goodJobs · 三平台统一脚本
// @namespace    https://github.com/keyuanrong/resume-agent
// @version      2026-12-22.1
// @description  使用本地规则筛选 BOSS 直聘、智联招聘、前程无忧的岗位
// @match        http://127.0.0.1/*
// @match        https://www.zhipin.com/*
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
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
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_openInTab
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

(function () {
    'use strict';
    if (window.top !== window.self) return;
    // The console can check this browser's script version, never its settings or jobs.
    if (location.origin === 'http://127.0.0.1:8000' && location.pathname === '/') {
        const announce = () => window.dispatchEvent(new CustomEvent('goodjobs:ready', {
            detail: JSON.stringify({version: '2026-12-22.1'}),
        }));
        window.addEventListener('goodjobs:check', announce);
        announce();
        return;
    }
    const host = location.hostname.toLowerCase();
    try {
        if (host === 'www.zhipin.com') {
            (function () {
                'use strict';
                function createKeywordBudget(limit) {
                    const counts = new Map();
                    const cap = Math.max(1, Number(limit) || 20);
                    return {
                        remaining: keyword => Math.max(0, cap - (counts.get(keyword) || 0)),
                        record(keyword) { counts.set(keyword, (counts.get(keyword) || 0) + 1); },
                        complete(keyword) { counts.set(keyword, cap); },
                        next(keywords, currentIndex) {
                            for (let step = 1; step <= keywords.length; step++) {
                                const index = (currentIndex + step) % keywords.length;
                                if (this.remaining(keywords[index]) > 0) return index;
                            }
                            return -1;
                        },
                    };
                }
                // 配置项
                const OPTIONS = {
                    serverHost: 'http://127.0.0.1:8000', // 本地服务的主机地址
                    thread: 50, // 分数阈值，低于这个就不发消息了
                    timestampTimeout: 3000, // 时间戳过期时间，单位毫秒，根据当前网络设定，建议不要太大。
                    manualFilterWaitMs: 10000, // 每轮搜索后留给用户手动筛选的时间
                    roundRestartDelayMs: 2000, // 本轮结束后，启动下一轮前的缓冲时间
                    maxEmptyRounds: 3, // 连续多少轮没有拿到新岗位后停止，避免空转
                    detailTimeout: 20000, // 获取职位详情超时时间
                    openChatViewAfterGreet: true, // Boss沟通接口成功后打开只读聊天窗口
                    preloadScrollPixels: 180, // 岗位预加载：每轮下滑像素
                    preloadScrollWaitMs: 450, // 岗位预加载：每轮等待毫秒数
                    preloadStableRoundsLimit: 24, // 岗位预加载：连续多少轮无增长后结束
                    preloadMaxRounds: 300, // 岗位预加载：最多滑动多少轮
                    maxJobsPerRound: 20, // 每轮最多实际评分多少个岗位，0 表示不限制
                    maxJobsPerKeyword: 20, // 每个搜索词在本次启动最多查看的岗位数
                    jobHistoryExpireDays: 7, // 已联系或发起过沟通的岗位在多少天内跳过
                    jobHistoryResetToken: '', // 修改为一个新值时，仅自动清空一次岗位历史
                    companyBlockKeywords: [], // 公司名称黑名单，命中后不评分、不打招呼
                    preloadActivateCardEvery: 0, // 预加载时每隔多少轮尝试轻点一次左侧岗位卡片，0 表示关闭
                    preloadActivateCardWaitMs: 250, // 轻点岗位卡片后的额外等待时间
                };

                // 元素选择器
                const SEARCH = {
                    SEARCHINPUT: '.search-form input:not([type="hidden"]), .search-box input:not([type="hidden"]), input.search-input, input[placeholder*="职位"], input[name="query"]', // 搜索框
                    SEARCHBTN: '.search-btn', // 搜索按钮
                    JOBLISTCTN: '.job-list-container', // 职位列表容器
                    JOBLIST: '.rec-job-list', // 职位列表
                    JOBCARD: '.job-card-box', // 左侧岗位卡片
                    JOBHREFS: '.job-card-box .job-name, .job-card-box a[href*="/job_detail/"]', // 职位链接
                    COMPANY: '.company-name, .company-info a[href*="/gongsi/"], .company-info a[href*="/company/"]', // 仅取明确的公司字段或公司链接
                };
                const DETAIL = {
                    STARTCHAT: '.btn-startchat', // 开始聊天按钮
                    NAMEBOX: '.name', // 职位名称盒子
                    JOBNAME: '.name h1', // 职位名称
                    SALARY: '.salary', // 职位薪资
                    DETAIL: '.job-sec-text', // 职位详情
                    COMPANY: '.job-detail-company .company-name, .job-detail-company a[href*="/gongsi/"], .job-detail-company a[href*="/company/"], .sider-company .company-name, .sider-company a[href*="/gongsi/"], .sider-company a[href*="/company/"]', // 招聘企业字段；招聘者所属机构单独从招聘者卡片提取
                    CHATURL: 'redirect-url', // 聊天链接
                };

                const cleanCompanyName = (value) => String(value || '')
                    .replace(/\s+/g, ' ')
                    .replace(/^(公司名称|所属公司)[：:]?\s*/, '')
                    .trim();

                const invalidCompanyNames = new Set([
                    '公司', '公司信息', '企业', '企业信息', '工商信息',
                    '查看公司', '查看全部职位', '所属公司',
                ]);

                const normalizeCompanyName = (value) => cleanCompanyName(value)
                    .toLowerCase().replace(/[\s·•（）()\[\]【】]/g, '');

                const isUsableCompanyName = (value) => {
                    const normalized = normalizeCompanyName(value);
                    return normalized.length >= 2 && !invalidCompanyNames.has(normalized);
                };

                const extractBossCardCompany = (card) => {
                    if (!card) return '';
                    for (const element of card.querySelectorAll(SEARCH.COMPANY)) {
                        const name = cleanCompanyName(element.innerText || element.textContent);
                        if (isUsableCompanyName(name)) return name;
                    }
                    return '';
                };

                const extractRecruiterCompany = (recruiter) => {
                    const roleLine = String(recruiter?.querySelector('.boss-info-attr')?.innerText || '').trim();
                    const parts = roleLine.match(/^(.+?)\s*[·•]\s*(.+)$/);
                    if (!parts) return '';
                    const company = cleanCompanyName(parts[1]);
                    const role = parts[2].trim();
                    const recruiterName = String(recruiter.innerText || '').split('\n')[0].trim();
                    if (!isUsableCompanyName(company) || company === recruiterName || company.length > 80) return '';
                    if (!/猎头|代招|招聘|人事|HR|工程师|算法|技术|创始人|合伙人|CEO|CTO|经理|主管|负责人|总监|运营|产品|销售/i.test(role)) return '';
                    return company;
                };

                // 日志记录
                class Logger {
                    constructor(startFn, pauseFn) {
                        // 校验函数
                        if (startFn && !Function.prototype.isPrototypeOf(startFn)) {
                            throw new Error('参数错误，startFn应为函数');
                        }
                        if (pauseFn && !Function.prototype.isPrototypeOf(pauseFn)) {
                            throw new Error('参数错误，pauseFn应为函数');
                        }
                        // 创建元素
                        const ctn = document.createElement('div');
                        const btnBox = document.createElement('div');
                        const clearBtn = document.createElement('div');
                        const runBtn = document.createElement('div');
                        const foldBtn = document.createElement('div');
                        const msgList = document.createElement('div');
                        ctn.style.cssText = `
                            position: fixed;
                            bottom: 16px;
                            left: 16px;
                            width: min(380px, calc(100vw - 32px));
                            box-sizing: border-box;
                            background-color: rgba(20, 30, 46, 0.92);
                            color: #fff;
                            z-index: 9999;
                            font-size: 14px;
                            border-radius: 10px;
                        `;
                        btnBox.style.cssText = `
                            width: 100%;
                            box-sizing: border-box;
                            height: 32px;
                            display: flex;
                            align-items: center;
                            justify-content: flex-end;
                        `;
                        clearBtn.style.cssText = runBtn.style.cssText = foldBtn.style.cssText = `
                            width: 60px;
                            height: 32px;
                            line-height: 32px;
                            text-align: center;
                            cursor: pointer;
                        `;
                        msgList.style.cssText = `
                            width: 100%;
                            box-sizing: border-box;
                            height: 240px;
                            padding: 2px 12px 8px;
                            overflow-y: auto;
                            display: flex;
                            flex-direction: column;
                            gap: 4px;
                        `;
                        clearBtn.innerText = "清空";
                        runBtn.innerText = "开始";
                        foldBtn.innerText = "收起";
                        document.body.appendChild(ctn);
                        ctn.appendChild(btnBox);
                        btnBox.appendChild(clearBtn);
                        btnBox.appendChild(runBtn);
                        btnBox.appendChild(foldBtn);
                        ctn.appendChild(msgList);
                        this.list = msgList;
                        this.runBtn = runBtn;
                        this.__pause = true;
                        clearBtn.addEventListener('click', () => this.clear());
                        runBtn.addEventListener('click', () => {
                            this.__pause = !this.__pause;
                            if (this.__pause) {
                                runBtn.innerText = "继续";
                                pauseFn?.();
                            } else {
                                runBtn.innerText = "暂停";
                                startFn?.();
                            }
                        });
                        foldBtn.addEventListener('click', () => {
                            if (foldBtn.innerText === "展开") {
                                msgList.style.height = "240px";
                                foldBtn.innerText = "收起";
                            } else {
                                msgList.style.height = "32px";
                                this.list.scrollTop = this.list.scrollHeight;
                                foldBtn.innerText = "展开";
                            }
                        });
                    }

                    add(message) {
                        const item = document.createElement('div');
                        item.textContent = message;
                        this.list.appendChild(item);
                        this.list.scrollTop = this.list.scrollHeight;
                    }

                    divider() {
                        const item = document.createElement('div');
                        item.style.cssText = `
                            width: 100%;
                            border-top: 1px dashed rgba(255, 255, 255, 0.6);
                        `;
                        this.list.appendChild(item);
                        this.list.scrollTop = this.list.scrollHeight;
                    }

                    clear() {
                        while (this.list.firstChild) {
                            this.list.removeChild(this.list.firstChild);
                        }
                    }

                    finish() {
                        this.__pause = true;
                        this.runBtn.innerText = '开始';
                    }
                }

                const SEARCH_PATH = '/web/geek/job';
                const SEARCH_KEY = '__zhipin_search';
                const DETAIL_PREFIX = '__zhipin_detail_';
                const LOGIN_HINT = '请先在 BOSS 直聘完成登录或验证，再回到职位列表重新开始';
                const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

                function isAccessPage() {
                    return /^\/web\/user\/?$/i.test(location.pathname)
                        || /\/(?:login|captcha|verify|security-check)(?:\/|$)/i.test(location.pathname);
                }

                function verifySearch(keyword) {
                    if (isAccessPage()) throw new Error(LOGIN_HINT);
                    const query = new URL(location.href).searchParams.get('query');
                    const normalize = value => value.trim().toLowerCase().replace(/\s+/g, '');
                    // 输入框由脚本填写，不能用输入框的值证明列表已完成切换。
                    if (!location.pathname.startsWith(SEARCH_PATH) || !query || normalize(query) !== normalize(keyword)) {
                        throw new Error(`未确认「${keyword}」的搜索结果，请先手动搜索该词后重新开始`);
                    }
                }

                // 等待所需字段真正有值，包括页面先渲染空容器、再填入文字的情况。
                function waitForDom(read, timeoutMs) {
                    const initial = read();
                    if (initial || timeoutMs <= 0) return Promise.resolve(initial);
                    return new Promise(resolve => {
                        const observer = new MutationObserver(() => {
                            const value = read();
                            if (value) finish(value);
                        });
                        function finish(value) {
                            observer.disconnect();
                            clearTimeout(timer);
                            resolve(value);
                        }
                        const timer = setTimeout(() => finish(null), timeoutMs);
                        observer.observe(document.documentElement, {
                            childList: true, subtree: true, characterData: true,
                            attributes: true, attributeFilter: ['href', 'data-url', 'redirect-url'],
                        });
                    });
                }

                // 统一使用脚本头声明的 GM_xmlhttpRequest，连接失败后可以直接再次点击开始。
                class Api {
                    request(path, payload) {
                        return new Promise((resolve, reject) => {
                            const failed = () => reject(new Error('连接本地控制台失败，请重新打开 GoodJobs 控制台'));
                            GM_xmlhttpRequest({
                                method: payload ? 'POST' : 'GET',
                                url: OPTIONS.serverHost + path,
                                headers: {'Content-Type': 'application/json'},
                                data: payload ? JSON.stringify(payload) : undefined,
                                timeout: 30000,
                                onerror: failed,
                                ontimeout: failed,
                                onabort: failed,
                                onload(response) {
                                    if (response.status !== 200) {
                                        reject(new Error(`本地控制台请求失败（${response.status}）`));
                                        return;
                                    }
                                    try {
                                        const data = response.responseText ?? response.response;
                                        resolve(typeof data === 'string' ? JSON.parse(data) : data);
                                    } catch {
                                        reject(new Error('本地控制台返回的数据格式异常'));
                                    }
                                },
                            });
                        });
                    }

                    getJobScore(job) {
                        return this.request('/get-job-score', job);
                    }

                    async logAction(payload) {
                        try {
                            await this.request('/log-action', {platform: 'boss', scene: 'search', ...payload});
                        } catch (error) {
                            console.warn('记录岗位处理结果失败', error);
                        }
                    }
                }

                function getCompanyName() {
                    for (const element of document.querySelectorAll(DETAIL.COMPANY)) {
                        const name = cleanCompanyName(element.innerText || element.textContent);
                        if (isUsableCompanyName(name)) return name;
                    }
                    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
                        try {
                            const parsed = JSON.parse(script.textContent);
                            const items = Array.isArray(parsed) ? parsed : (parsed?.['@graph'] || [parsed]);
                            for (const item of items) {
                                const name = cleanCompanyName(item?.hiringOrganization?.name);
                                if (isUsableCompanyName(name)) return name;
                            }
                        } catch {
                            // 不是有效的岗位结构化信息，继续读取其他来源。
                        }
                    }
                    return '';
                }

                const elementText = el => String(el?.innerText || el?.textContent || '').trim();

                function bossUrl(value) {
                    if (!value) return '';
                    try {
                        const url = new URL(value, location.origin);
                        return url.origin === location.origin ? url.href : '';
                    } catch {
                        return '';
                    }
                }

                function readDetailText() {
                    const titleEl = document.querySelector(DETAIL.JOBNAME);
                    const title = elementText(titleEl);
                    const detail = elementText(document.querySelector(DETAIL.DETAIL));
                    if (!title || !detail || /^(加载中|正在加载|loading)[.。…]*$/i.test(detail)) return null;
                    const nameBox = titleEl.closest(DETAIL.NAMEBOX);
                    return {title, detail, salary: elementText(nameBox?.querySelector(DETAIL.SALARY))};
                }

                async function readBossDetail(deadline, live) {
                    const fields = await waitForDom(() => {
                        const text = readDetailText();
                        if (!text || !live) return text;
                        const button = document.querySelector(DETAIL.STARTCHAT);
                        if (!button || !elementText(button)) return null;
                        if (elementText(button) !== '立即沟通') return text;
                        return button.dataset.url && button.getAttribute(DETAIL.CHATURL) ? text : null;
                    }, Math.max(0, Math.min(10000, deadline - Date.now() - 500))) || readDetailText();
                    if (!fields) return {skip: true, skipReason: '职位名称或职位描述尚未加载，未评分'};

                    const recruiter = document.querySelector('.job-boss-info');
                    const recruiterCompany = extractRecruiterCompany(recruiter);
                    const agencyRole = elementText(recruiter).match(/猎头顾问|猎头经理|猎头招聘|猎头服务|代理招聘|代招/)?.[0] || '';
                    const hiringCompany = getCompanyName();
                    const companyType = hiringCompany ? 'hiring_company'
                        : recruiterCompany ? (agencyRole ? 'recruiter_agency' : 'recruiter_company') : 'unknown';
                    const button = document.querySelector(DETAIL.STARTCHAT);
                    const actionText = elementText(button);
                    const chatUrl = bossUrl(button?.getAttribute(DETAIL.CHATURL));
                    const addUrl = bossUrl(button?.dataset.url);
                    return {
                        ...fields, company: hiringCompany || recruiterCompany, companyType, recruiterCompany, agencyRole,
                        skip: false, chatUrl, addUrl,
                        talked: button?.dataset.isfriend === 'true' || /继续沟通|已沟通/.test(actionText),
                        contactAvailable: actionText === '立即沟通' && Boolean(chatUrl && addUrl),
                    };
                }

                function withCardCompany(info, cardCompany) {
                    const cardHasDifferentCompany = isUsableCompanyName(cardCompany)
                        && normalizeCompanyName(cardCompany) !== normalizeCompanyName(info.recruiterCompany);
                    if ((info.companyType === 'recruiter_agency' && cardHasDifferentCompany)
                        || (!isUsableCompanyName(info.company) && isUsableCompanyName(cardCompany))) {
                        return {...info, company: cardCompany, companyType: 'list_card_company'};
                    }
                    return info;
                }

                // 每个搜索页只复用自己的详情标签页。以请求 ID 和岗位路径校验回执，
                // 慢页面、其他搜索窗口及手动打开的职位都不能给下一个岗位回传数据。
                const uniqueId = () => crypto.randomUUID();
                function requestBossDetail(href, target, live, timeoutMs) {
                    if (typeof embeddedBoss !== 'undefined') return embeddedBoss.request(href, live, timeoutMs);
                    const path = new URL(href).pathname;
                    const requestId = uniqueId();
                    const key = `goodJobs.boss.${requestId}`;
                    const request = {requestId, path, live, deadline: Date.now() + timeoutMs};
                    return new Promise((resolve, reject) => {
                        const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(key) : null;
                        const receive = message => {
                            if (message?.requestId === requestId && message.path === path && message.data) {
                                finish(message.data);
                            }
                        };
                        const storageListener = event => {
                            if (event.key === key && event.newValue) receive(JSON.parse(event.newValue));
                        };
                        const timer = setTimeout(() => finish({
                            skip: true, timedOut: true, skipReason: '获取职位详情超时，请检查登录状态',
                        }), timeoutMs);
                        function finish(data, error) {
                            clearTimeout(timer);
                            if (channel) channel.close();
                            else window.removeEventListener('storage', storageListener);
                            localStorage.removeItem(target);
                            if (error) reject(error);
                            else resolve(data);
                        }
                        try {
                            if (channel) channel.addEventListener('message', event => receive(event.data));
                            else window.addEventListener('storage', storageListener);
                            localStorage.setItem(target, JSON.stringify(request));
                            if (!window.open(href, target)) {
                                finish(null, new Error('浏览器拦截了职位详情窗口，请允许 BOSS 直聘弹窗后重新开始'));
                            }
                        } catch (error) {
                            finish(null, error);
                        }
                    });
                }

                async function respondToDetailRequest() {
                    if (!window.name.startsWith(DETAIL_PREFIX)) return;
                    const rawRequest = localStorage.getItem(window.name);
                    if (!rawRequest) return;
                    const request = JSON.parse(rawRequest);
                    const {requestId, path, deadline, live} = request;
                    if (!requestId || Date.now() >= deadline) return;
                    // 登录跳转仅回传停止信号。职位数据仍必须来自请求中的原始路径。
                    if (path !== location.pathname && !isAccessPage()) return;
                    let data = isAccessPage() ? null : await readBossDetail(deadline, live);
                    if (localStorage.getItem(window.name) !== rawRequest) return;
                    if (isAccessPage()) data = {skip: true, stop: true, skipReason: LOGIN_HINT};
                    else if (path !== location.pathname || !data) return;
                    const key = `goodJobs.boss.${requestId}`;
                    const message = {requestId, path, data};
                    if (typeof BroadcastChannel !== 'undefined') {
                        const channel = new BroadcastChannel(key);
                        channel.postMessage(message);
                        channel.close();
                    } else {
                        localStorage.setItem(key, JSON.stringify(message));
                        localStorage.removeItem(key);
                    }
                }

                const historyKey = 'goodJobs.jobHistory.v1';
                const resetKey = 'goodJobs.jobHistoryResetToken.v1';
                function jobKey(href) {
                    const url = new URL(href);
                    return url.origin + url.pathname.replace(/\/+$/, '');
                }

                class JobHistory {
                    constructor(days) {
                        this.ttl = Math.max(0, Number(days) || 0) * 86400000;
                    }

                    reset(token) {
                        if (!token || localStorage.getItem(resetKey) === String(token)) return false;
                        localStorage.removeItem(historyKey);
                        localStorage.setItem(resetKey, token);
                        return true;
                    }

                    entries() {
                        if (!this.ttl) return {};
                        const cutoff = Date.now() - this.ttl;
                        try {
                            const stored = JSON.parse(localStorage.getItem(historyKey) || '{}');
                            return Object.fromEntries(Object.entries(stored).filter(([, time]) => Number(time) > cutoff));
                        } catch {
                            return {};
                        }
                    }

                    has(href, entries = this.entries()) {
                        // 兼容旧脚本以 jobId 为键的去重记录。
                        const legacy = new URL(href).searchParams.get('jobId');
                        return Boolean(entries[jobKey(href)] || (legacy && entries[`jobId:${legacy}`]));
                    }

                    remember(href) {
                        if (!this.ttl) return;
                        const entries = this.entries();
                        entries[jobKey(href)] = Date.now();
                        localStorage.setItem(historyKey, JSON.stringify(entries));
                    }
                }

                function getBlockedCompanyKeyword(company) {
                    const name = normalizeCompanyName(company);
                    return (OPTIONS.companyBlockKeywords || []).find(keyword => {
                        const term = normalizeCompanyName(keyword);
                        return term && name.includes(term);
                    });
                }

                const liveMode = config => config.executionMode === 'live' && config.deliveryMode === 'auto';

                function canGreet(config, job, decision) {
                    return liveMode(config) && config.platforms?.boss?.enabled === true
                        && isUsableCompanyName(job.company) && Boolean(job.title && job.detail)
                        && decision.autoSend === true && decision.executionMode === 'live'
                        && decision.decisionMode === 'auto' && !decision.companyMissing && !decision.blocked && !decision.blockedBy
                        && Number.isFinite(decision.score) && decision.score >= OPTIONS.thread;
                }

                function greetingAuthorized(plan) {
                    return plan?.platform === 'boss' && liveMode(plan) && plan.allowExecute === true
                        && !plan.blockedBy && plan.plannedActions?.some(item => item.type === 'send_greeting');
                }

                class Zhipin {
                    constructor() {
                        this.targets = {chatView: '__zhipin_chat_view', detail: DETAIL_PREFIX + uniqueId()};
                        this.api = new Api();
                        this.running = false;
                        this.pausePromise = null;
                        this.pauseCount = 0;
                    }

                    run() {
                        if (typeof embeddedBoss !== 'undefined') {
                            const task = embeddedBoss.current();
                            if (task) {
                                if (isAccessPage()) return embeddedBoss.reply({skip: true, stop: true, skipReason: LOGIN_HINT});
                                if (task.path !== location.pathname) return embeddedBoss.reply({skip: true, stop: true,
                                    skipReason: '职位详情已跳转，请确认登录状态后重新开始'});
                                return readBossDetail(task.deadline, task.live).then(embeddedBoss.reply);
                            }
                        } else if (window.name.startsWith(DETAIL_PREFIX)) return respondToDetailRequest();
                        if (location.pathname.startsWith('/job_detail/') || location.pathname.startsWith('/web/geek/chat')) return;
                        if (isAccessPage()) {
                            sessionStorage.removeItem(SEARCH_KEY);
                            return;
                        }
                        if (!location.pathname.startsWith(SEARCH_PATH)) {
                            new Logger(() => {
                                sessionStorage.setItem(SEARCH_KEY, Date.now());
                                location.assign(SEARCH_PATH);
                            });
                            return;
                        }
                        this.logger = new Logger(() => this.startOrResume(), () => this.pause());
                        this.logger.add('BOSS 直聘 · 点击开始，使用本地控制台保存的规则');
                        document.clearGoodJobsHistory = () => {
                            localStorage.removeItem(historyKey);
                            this.logger.add('已清空岗位去重记录');
                            return true;
                        };
                        const openedAt = Number(sessionStorage.getItem(SEARCH_KEY));
                        sessionStorage.removeItem(SEARCH_KEY);
                        const age = Date.now() - openedAt;
                        if (age >= 0 && age < OPTIONS.timestampTimeout) this.logger.runBtn.click();
                    }

                    pause() {
                        if (!this.running || this.pausePromise) return;
                        this.pauseCount++;
                        this.pausePromise = new Promise(resolve => { this.resume = resolve; });
                        this.logger.add('已暂停，点击继续可接着处理当前岗位');
                    }

                    async waitIfPaused() {
                        while (this.pausePromise) await this.pausePromise;
                    }

                    async startOrResume() {
                        if (this.running) {
                            if (this.pausePromise) {
                                this.pausePromise = null;
                                this.resume();
                            }
                            return;
                        }
                        this.running = true;
                        try {
                            const config = await this.api.request('/client-config');
                            const tags = [...new Set((config.tags || []).map(tag => tag.trim()).filter(Boolean))];
                            if (!config.strategyRevision) throw new Error('请更新并重启本地控制台，再重新开始');
                            if (!config.strategyConfirmed || !tags.length) {
                                throw new Error('请先在本地控制台填写搜索词并保存规则');
                            }
                            if (liveMode(config) && config.platforms?.boss?.enabled !== true) {
                                throw new Error('BOSS 直聘未开启自动发送，请先在控制台开启，或切换到仅筛选');
                            }
                            this.config = config;
                            Object.assign(OPTIONS, config.frontend);
                            this.logger.add(liveMode(config) ? '自动发送，符合条件的岗位将首次打招呼' : '仅筛选，不会发消息');
                            this.history = new JobHistory(OPTIONS.jobHistoryExpireDays);
                            this.history.reset(OPTIONS.jobHistoryResetToken);
                            const history = this.history;
                            let syncing = false;
                            this.syncTimer = window.setInterval(async () => {
                                if (syncing) return;
                                syncing = true;
                                try {
                                    const {resetToken} = await this.api.request('/api/job-history/control');
                                    if (this.running && history === this.history && history.reset(resetToken)) {
                                        this.logger.add('已同步清空岗位去重记录');
                                    }
                                } catch { /* 暂时离线时保留去重记录。 */ }
                                finally { syncing = false; }
                            }, 3000);
                            await this.scan(tags);
                        } catch (error) {
                            this.logger.add(`任务已停止，${error.message || error}`);
                        } finally {
                            window.clearInterval(this.syncTimer);
                            this.running = false;
                            this.pausePromise = null;
                            this.logger.finish();
                        }
                    }

                    async search(keyword) {
                        const controls = await waitForDom(() => {
                            const button = document.querySelector(SEARCH.SEARCHBTN);
                            const input = document.querySelector(SEARCH.SEARCHINPUT)
                                || button?.closest('form')?.querySelector('input:not([type="hidden"])');
                            return input && button ? {input, button} : null;
                        }, 10000);
                        if (!controls) throw new Error('找不到职位搜索框，请确认已登录并进入职位搜索页');
                        await this.waitIfPaused();
                        window.scrollTo({top: 0, left: 0});
                        controls.input.value = keyword;
                        controls.input.dispatchEvent(new Event('input', {bubbles: true}));
                        controls.button.click();
                        this.logger.add(`搜索「${keyword}」，可在 ${Math.ceil(OPTIONS.manualFilterWaitMs / 1000)} 秒内设置地区、薪资`);
                        await sleep(OPTIONS.manualFilterWaitMs);
                        await this.waitIfPaused();
                        verifySearch(keyword);
                    }

                    async collectJobs(limit, processed) {
                        const cards = new Map();
                        const list = () => document.querySelector(SEARCH.JOBLIST) || document.querySelector(SEARCH.JOBLISTCTN);
                        const loaded = await waitForDom(() => list() || document.querySelector('.job-empty, .no-job'), 10000);
                        if (!loaded) throw new Error('职位列表未加载，请检查登录状态和搜索页面');
                        if (!list()) return [];
                        let stable = 0;
                        for (let round = 1; round <= OPTIONS.preloadMaxRounds; round++) {
                            await this.waitIfPaused();
                            const before = cards.size;
                            const history = this.history.entries();
                            const links = list()?.querySelectorAll(SEARCH.JOBHREFS) || [];
                            let lastCard;
                            for (const link of links) {
                                const href = bossUrl(link.href || link.closest('a[href]')?.href);
                                if (!href || !new URL(href).pathname.startsWith('/job_detail/')) continue;
                                lastCard = link.closest(SEARCH.JOBCARD);
                                const key = jobKey(href);
                                if (processed.has(key) || cards.has(key) || this.history.has(href, history)) continue;
                                cards.set(key, {href, company: extractBossCardCompany(lastCard)});
                                if (cards.size >= limit) return [...cards.values()];
                            }
                            stable = cards.size === before ? stable + 1 : 0;
                            if (stable >= OPTIONS.preloadStableRoundsLimit) break;
                            if (OPTIONS.preloadActivateCardEvery && round % OPTIONS.preloadActivateCardEvery === 0 && lastCard) {
                                lastCard.click();
                                await sleep(OPTIONS.preloadActivateCardWaitMs);
                            }
                            window.scrollBy({top: OPTIONS.preloadScrollPixels, left: 0, behavior: 'smooth'});
                            await sleep(OPTIONS.preloadScrollWaitMs);
                        }
                        return [...cards.values()];
                    }

                    async scan(tags) {
                        const budget = createKeywordBudget(OPTIONS.maxJobsPerKeyword);
                        const processed = new Set();
                        const emptyRounds = new Map();
                        let index = -1;
                        let consecutiveTimeouts = 0;
                        while ((index = budget.next(tags, index)) >= 0) {
                            await this.waitIfPaused();
                            const keyword = tags[index];
                            this.logger.divider();
                            await this.search(keyword);
                            const limit = Math.min(OPTIONS.maxJobsPerRound || Infinity, budget.remaining(keyword));
                            const cards = await this.collectJobs(limit, processed);
                            let count = 0;
                            for (const card of cards) {
                                await this.waitIfPaused();
                                verifySearch(keyword);
                                if (this.history.has(card.href)) continue;
                                processed.add(jobKey(card.href));
                                budget.record(keyword);
                                count++;
                                this.logger.add(`已查看 ${processed.size} 个岗位，「${keyword}」剩余 ${budget.remaining(keyword)} 个`);
                                const response = await requestBossDetail(card.href, this.targets.detail, liveMode(this.config), OPTIONS.detailTimeout);
                                await this.waitIfPaused();
                                consecutiveTimeouts = response.timedOut ? consecutiveTimeouts + 1 : 0;
                                await this.processJob(card.href, withCardCompany(response, card.company), keyword);
                                if (consecutiveTimeouts >= 2) throw new Error('详情页连续两次超时，请检查登录状态和弹窗权限后重新开始');
                            }
                            const empty = count ? 0 : (emptyRounds.get(keyword) || 0) + 1;
                            emptyRounds.set(keyword, empty);
                            if (empty >= OPTIONS.maxEmptyRounds) {
                                this.logger.add(`「${keyword}」没有更多新岗位`);
                                budget.complete(keyword);
                            }
                            if (budget.next(tags, index) >= 0) await sleep(OPTIONS.roundRestartDelayMs);
                        }
                        this.logger.add(`搜索完成，共查看 ${processed.size} 个岗位`);
                    }

                    async processJob(href, jobInfo, keyword) {
                        const api = this.api;
                        const {title, salary, company, companyType, recruiterCompany, detail} = jobInfo;
                        const metadata = {title, salary, company, companyType, recruiterCompany};
                        const log = event => api.logAction({...metadata, ...event});
                        if (jobInfo.skip || !title || !detail) {
                            const reason = jobInfo.skipReason || '岗位详情不完整，未评分';
                            await log({action: 'job_skip', reason});
                            if (jobInfo.stop) throw new Error(reason);
                            return this.logger.add(reason);
                        }
                        const companyBlacklistEnabled = OPTIONS.companyBlockKeywords?.length > 0;
                        if (companyBlacklistEnabled && !isUsableCompanyName(jobInfo.company)) {
                            this.logger.add(`「${title}」公司未知，无法核对屏蔽名单，已跳过`);
                            return log({action: 'job_company_unknown'});
                        }
                        const blocked = getBlockedCompanyKeyword(jobInfo.company);
                        if (blocked) {
                            this.logger.add(`「${company}」命中屏蔽名单，已跳过`);
                            return log({action: 'job_company_blocked', matchedKeyword: blocked});
                        }
                        if (jobInfo.talked) {
                            this.history.remember(href);
                            this.logger.add(`「${title}」已经沟通过，已跳过`);
                            return log({action: 'job_already_talked'});
                        }
                        const job = {platform: 'boss', ...metadata, detail};
                        const decision = await api.getJobScore(job);
                        if (!Number.isFinite(decision?.score)) throw new Error('岗位评分结果异常，请检查本地控制台');
                        if (!decision.strategyRevision) throw new Error('请更新并重启本地控制台，再重新开始');
                        if (this.config.strategyRevision !== decision.strategyRevision) {
                            throw new Error('规则已更新，请重新开始');
                        }
                        Object.assign(metadata, {
                            decisionId: decision.decisionId, score: decision.score, resumeIndex: decision.resumeIndex,
                        });
                        this.logger.add(`${company || '公司未知'} · ${title} · ${decision.score} 分`);
                        await log({action: 'job_decision_consumed'});
                        if (decision.blocked) {
                            this.logger.add('命中排除规则，已跳过');
                            return log({action: 'greet_blocked', reason: decision.reason});
                        }
                        if (decision.score < OPTIONS.thread) {
                            return log({action: 'job_below_threshold', threshold: OPTIONS.thread});
                        }
                        if (decision.companyMissing || !isUsableCompanyName(company)) {
                            this.logger.add('公司信息不完整，需人工核对');
                            return log({action: 'job_requires_review', reason: decision.reason});
                        }
                        if (!liveMode(this.config)) {
                            this.logger.add('已记录推荐结果，未发送');
                            return log({action: 'job_screened_only', threshold: OPTIONS.thread, reason: decision.reason});
                        }
                        const stopGreeting = reason => {
                            this.logger.add(`${reason}，未发送`);
                            return log({action: 'greet_blocked', reason});
                        };
                        if (!canGreet(this.config, job, decision)) return stopGreeting('岗位未获发送许可');
                        if (!jobInfo.contactAvailable) return stopGreeting('未识别到有效的立即沟通按钮');

                        const sendThroughBossApi = async () => {
                            await log({action: 'greet_queued'});
                            // 在跨标签页锁内、真正发起沟通前再向控制台确认。暂停后恢复须重新确认。
                            let plan, pauseCount;
                            do {
                                await this.waitIfPaused();
                                pauseCount = this.pauseCount;
                                plan = await api.request('/api/execution/plan', {platform: 'boss', job, decision});
                            } while (pauseCount !== this.pauseCount || this.pausePromise);
                            if (plan?.blockedBy === 'strategy_changed') throw new Error('规则已更新，请重新开始');
                            if (!greetingAuthorized(plan)) return stopGreeting('控制台已阻止本次沟通');
                            verifySearch(keyword);
                            if (this.history.has(href)) return log({action: 'greet_duplicate_blocked'});
                            // 与其他平台一致，仅在真实尝试前写入跨次去重，避免响应丢失后重复发送。
                            this.history.remember(href);
                            try {
                                const response = await fetch(jobInfo.addUrl);
                                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                                const result = await response.json();
                                if (result?.code !== 0) throw new Error(result?.message || '平台未确认沟通成功');
                            } catch (error) {
                                this.logger.add(`沟通未确认，请在 BOSS 直聘检查结果：${error.message}`);
                                return log({action: 'greet_api_failed', reason: error.message});
                            }
                            this.logger.add('平台已确认首次沟通成功');
                            await log({action: 'greet_api_succeeded'});
                            if (OPTIONS.openChatViewAfterGreet) {
                                const view = window.open(jobInfo.chatUrl, this.targets.chatView);
                                await log({action: view ? 'chat_view_opened' : 'chat_view_blocked'});
                            }
                        };

                        await this.waitIfPaused();
                        if (navigator.locks?.request) {
                            return navigator.locks.request(`goodJobs:greet:${jobKey(href)}`, {ifAvailable: true},
                                lock => lock ? sendThroughBossApi() : log({action: 'greet_duplicate_blocked'}));
                        }
                        return sendThroughBossApi();
                    }
                }

                if (typeof module !== 'undefined' && module.exports) {
                    module.exports = {
                        createKeywordBudget, extractBossCardCompany, readBossDetail, withCardCompany,
                        requestBossDetail, respondToDetailRequest, Zhipin, JobHistory,
                    };
                    return;
                }

                const goodjobs = new Zhipin().run();
            })();
        } else if (['zhaopin.com', '51job.com', 'yingjiesheng.com'].some(
            domain => host === domain || host.endsWith('.' + domain)
        )) {
            (function () {
                'use strict';
                function keywordRemaining(state, limit) {
                    const used = Number(state.keywordProcessed?.[state.keywordIndex] || 0);
                    return Math.max(0, Math.max(1, Number(limit) || 20) - used);
                }
                function recordKeywordView(state) {
                    const index = Number(state.keywordIndex || 0);
                    return {
                        ...state,
                        totalProcessed: Number(state.totalProcessed || 0) + 1,
                        keywordProcessed: {
                            ...(state.keywordProcessed || {}),
                            [index]: Number(state.keywordProcessed?.[index] || 0) + 1,
                        },
                    };
                }
                const normalizeIdentity = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[\s（）()【】\[\]·•…⋯，,。.!！?？/\\_-]/g, '');
                function match51Job(card, jobs) {
                    if (!/^\d+$/.test(card.externalId)) return;
                    const job = jobs.find(item => item.externalId === card.externalId);
                    if (!job || (card.title && job.title && normalizeIdentity(job.title) !== normalizeIdentity(card.title))) return;
                    if (card.company && job.company && normalizeIdentity(card.company) !== normalizeIdentity(job.company)) return;
                    if (card.salary && job.salary && card.salary !== job.salary) return;
                    return job;
                }
                function is51JobDescription(value) {
                    const text = String(value || '').trim();
                    return text.length >= 40 && text.length <= 30000
                        && !/热门城市[\s\S]*?(?:热门职位|推荐职位|友情链接)|职场文库[\s\S]*?简历模板|友情链接[\s\S]*?关于我们/.test(text);
                }
                function hasFull51JobDetail(job) {
                    return ['search_api', 'detail_page', 'detail_cache'].includes(job.detailSource) && is51JobDescription(job.detail);
                }
                if (typeof module !== 'undefined' && module.exports) {
                    module.exports = {keywordRemaining, recordKeywordView, match51Job, hasFull51JobDetail};
                    return;
                }
                if (window.top !== window.self) return;

                const SERVER = 'http://127.0.0.1:8000';
                const SCRIPT_VERSION = '2026-12-22.1';
                const APPLICATION_REQUEST_KEY = 'resumeAgent:platformTest:applicationRequest';
                const APPLICATION_RESPONSE_KEY = 'resumeAgent:platformTest:applicationResponse';
                const LOG_KEY_PREFIX = 'resumeAgent:platformTest:logs:';
                const DEFAULT_MAX_JOBS_PER_KEYWORD = 20;
                const MANUAL_FILTER_WAIT_MS = 10000;
                const MAX_LOG_LINES = 250;
                const INSTANCE_ID = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
                const isCampusHost = /^(xy|campus|young)\.51job\.com$/i.test(location.hostname)
                    || /(^|\.)yingjiesheng\.com$/i.test(location.hostname);
                const platform = location.hostname.includes('zhaopin.com') ? 'zhaopin' : isCampusHost ? 'job51_campus' : 'job51';
                // 同一个 Tampermonkey 脚本在所有域名共享存储。平台之间不得共用进度或详情请求。
                const RUN_STATE_KEY = `resumeAgent:platformTest:runState:${platform}`;
                const detailSuffix = platform === 'zhaopin' ? ':zhaopin' : '';
                const DETAIL_REQUEST_KEY = 'resumeAgent:platformTest:detailRequest' + detailSuffix;
                const DETAIL_RESPONSE_KEY = 'resumeAgent:platformTest:detailResponse' + detailSuffix;
                const LIVE_ATTEMPTS_KEY = `resumeAgent:liveAttempts:${platform}`;
                const LIVE_ATTEMPTS_CONTROL_KEY = `resumeAgent:liveAttemptsControl:${platform}`;
                const LIVE_ATTEMPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
                const invalidCompanies = new Set(['', '公司', '公司信息', '企业', '企业信息', '查看公司', '所属公司']);

                const definitions = {
                    zhaopin: {
                        name: '智联招聘',
                        cards: ['.job-card', '.joblist-box__item', '[class*="joblist-box__item"]', '[class*="job-list-item"]', '[class*="jobList"] [class*="item"]', '[class*="job-list"] [class*="item"]', '[role="listitem"]'],
                        title: ['.job-card__name', '.job-card__title-main', '.job-card__title-row', '.iteminfo__line1__jobname__name', '[class*="jobname"]', '[class*="job-name"]', '[ka^="search-list_job_"]', 'a[href*="jobdetail"]'],
                        company: ['.job-card__company-name', '.job-card__company-name--link', '.iteminfo__line1__compname__name', '[class*="compname"]', '[ka^="search-list_company_"]', '.company-name', '[class*="companyName"]', 'a[href*="company"]'],
                        salary: ['.job-card__salary', '[class*="salary"]', '.salary'],
                        link: ['a[href*="jobdetail"]', 'a[ka^="search-list_job_"]', 'a[href*="jobs.zhaopin.com"]', 'a[href*="/job/"]'],
                        loginMarkers: ['[class*="user-info"]', '[class*="avatar"]', 'a[href*="resume"]'],
                        loggedOutMarkers: ['a[href*="login"]', 'button[class*="login"]'],
                        detailTitle: ['.job-detail-summary__title-text', '.job-detail-summary__title', 'h1', '[class*="job-title"]', '[class*="jobName"]'],
                        detailCompany: ['.job-detail-summary__company-name', '.job-company-info__name', 'a[href*="company.zhaopin.com"]', '[class*="company-name"]', '[class*="companyName"]'],
                        detailSalary: ['.job-detail-summary__salary', '[class*="salary"]'],
                        detailBody: ['.job-detail-modules__detail .job-detail-card__body', '[class*="jobDescription"]', '.describtion'],
                    },
                    job51: {
                        name: '前程无忧',
                        cards: ['.joblist-item', '[class*="joblist-item"]', '[class*="job-list-item"]'],
                        title: ['.jname', '[class*="jobname"]', '[class*="job-name"]'],
                        company: ['.cname', 'a.comp', '[class*="company-name"]', '[class*="companyName"]'],
                        salary: ['.sal', '[class*="salary"]'],
                        link: ['a[href*="jobs.51job.com/"][href*=".html"]:not([href*="/all/co"])', '.jname a[href*=".html"]'],
                        searchInputs: ['input[placeholder*="职位"]', 'input[placeholder*="关键字"]', 'input[placeholder*="搜索"]', '#keywordInput'],
                        searchButtons: ['button[class*="search"]', '[class*="search-btn"]', '.search_button'],
                        loginMarkers: ['[class*="user-name"]', '[class*="avatar"]', 'a[href*="resume"]'],
                        loggedOutMarkers: ['a[href*="login"]', '[class*="login"]'],
                        detailTitle: ['.tHeader .cn h1', '.cn h1', '.job-detail-header .jname', '[class*="job-name"]', '[class*="jobName"]'],
                        detailCompany: ['.cname', '.com_name', '.cn p.cname', 'a[href*=".51job.com"][class*="company"]'],
                        detailSalary: ['.sal', '.cn strong', '[class*="salary"]'],
                        detailBody: ['.job_msg', '.bmsg.job_msg', '[class*="job-detail"]', '[class*="description"]'],
                    },
                };
                const definition = definitions[platform];
                const LOG_KEY = `${LOG_KEY_PREFIX}${platform}`;
                const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
                const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
                const visible = element => !!element && element.getClientRects().length > 0;
                const gmGet = (key, fallback = null) => Promise.resolve(GM_getValue(key, fallback));
                const gmSet = (key, value) => Promise.resolve(GM_setValue(key, value));
                const gmDelete = key => Promise.resolve(GM_deleteValue(key));

                const firstElement = (root, selectors, onlyVisible = false) => {
                    for (const selector of selectors) {
                        if (root instanceof Element && root.matches(selector) && (!onlyVisible || visible(root))) return root;
                        const elements = Array.from(root.querySelectorAll(selector));
                        const element = onlyVisible ? elements.find(visible) : elements[0];
                        if (element) return element;
                    }
                    return null;
                };
                const firstText = (root, selectors) => {
                    const element = firstElement(root, selectors);
                    return clean(element?.getAttribute('title') || element?.innerText || element?.textContent);
                };
                const firstHref = (root, selectors) => {
                    const element = firstElement(root, selectors);
                    return element?.href || element?.closest('a')?.href || '';
                };
                const structuredJob = () => {
                    const findJobPosting = value => {
                        if (!value || typeof value !== 'object') return null;
                        if (value['@type'] === 'JobPosting' || (Array.isArray(value['@type']) && value['@type'].includes('JobPosting'))) return value;
                        if (Array.isArray(value)) {
                            for (const item of value) {
                                const found = findJobPosting(item);
                                if (found) return found;
                            }
                            return null;
                        }
                        for (const key of ['@graph', 'mainEntity', 'itemListElement']) {
                            const found = findJobPosting(value[key]);
                            if (found) return found;
                        }
                        return null;
                    };
                    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
                        try {
                            const parsed = JSON.parse(script.textContent || '{}');
                            const job = findJobPosting(parsed);
                            if (job) return job;
                        } catch (error) {
                            // 非标准 JSON-LD 继续使用 DOM 兜底。
                        }
                    }
                    return {};
                };
                const htmlToText = value => {
                    const container = document.createElement('div');
                    container.innerHTML = String(value || '');
                    return clean(container.innerText || container.textContent);
                };
                const detailBodyText = () => {
                    if (platform === 'job51') {
                        const structuredDescription = htmlToText(structuredJob()?.description);
                        const candidates = [];
                        if (is51JobDescription(structuredDescription)) candidates.push({text: structuredDescription, priority: 6});
                        for (const [selectorIndex, selector] of definition.detailBody.entries()) {
                            for (const element of document.querySelectorAll(selector)) {
                                const text = clean(element.innerText || element.textContent);
                                if (!is51JobDescription(text)) continue;
                                candidates.push({text, priority: definition.detailBody.length - selectorIndex});
                            }
                        }
                        candidates.sort((left, right) => {
                            const leftPreferred = /职位描述|岗位职责|任职要求|工作内容|职位要求/.test(left.text);
                            const rightPreferred = /职位描述|岗位职责|任职要求|工作内容|职位要求/.test(right.text);
                            return Number(rightPreferred) - Number(leftPreferred)
                                || right.priority - left.priority
                                || right.text.length - left.text.length;
                        });
                        return candidates[0]?.text || '';
                    }
                    if (platform !== 'zhaopin') return firstText(document, definition.detailBody);
                    // 右栏还包含公司介绍、发布者和工作地址，不能把最长的一块当成 JD。
                    const candidates = [];
                    for (const card of document.querySelectorAll('.job-detail-card')) {
                        if (!visible(card) || card.matches('.job-company-info-card') || card.querySelector('.job-company-info,.job-detail-publisher')) continue;
                        const title = firstText(card, ['.job-detail-card__title', '.job-detail-card__header']);
                        if (!/职位描述|职位详情|岗位职责|任职要求|岗位要求|工作内容|职位要求|职位职责|岗位描述/.test(title)) continue;
                        const body = firstElement(card, ['.job-detail-card__body'], true);
                        if (body) candidates.push(clean(body.innerText || body.textContent));
                    }
                    if (candidates.length) return [...new Set(candidates)].join('\n');
                    const body = firstElement(document, definition.detailBody, true);
                    return clean(body?.innerText || body?.textContent);
                };
                const normalizeCompany = value => {
                    const company = clean(value).replace(/^(公司名称|所属公司)[：:]?\s*/, '');
                    return invalidCompanies.has(company) ? '' : company;
                };
                const validJobTitle = value => {
                    const title = clean(value);
                    if (!title || title.length > 160) return '';
                    if (/^(APP下载|下载APP|职位搜索|招聘信息|前程无忧|招聘网|找工作|找不到该页)$/i.test(title)) return '';
                    return title;
                };
                const validSalaryText = value => {
                    const salary = clean(value);
                    if (!salary) return '';
                    if (/^(面议|薪资面议|薪资保密)$/i.test(salary)) return salary;
                    const matched = salary.match(
                        /\d+(?:\.\d+)?\s*(?:元|[Kk]|千|万)?\s*(?:-|–|—|~|至)\s*\d+(?:\.\d+)?\s*(?:元|[Kk]|千|万)(?:\s*\/\s*(?:天|月|年)|\s*[·x×]\s*\d+\s*薪)?/,
                    );
                    return matched?.[0] || '';
                };
                const firstSalary = (root, selectors) => {
                    for (const selector of selectors) {
                        for (const element of root.querySelectorAll(selector)) {
                            const salary = validSalaryText(element.innerText || element.textContent);
                            if (salary) return salary;
                        }
                    }
                    return '';
                };

                const liveAttemptKey = job => `${normalizeIdentity(job?.company)}|${normalizeIdentity(job?.title)}`;
                const recentLiveAttempts = attempts => (Array.isArray(attempts) ? attempts : []).filter(item => {
                    const clickedAt = Date.parse(item?.clickedAt || '');
                    return Number.isFinite(clickedAt) && Date.now() - clickedAt < LIVE_ATTEMPT_TTL_MS;
                });
                const hasLiveAttempt = async job => {
                    const attempts = await gmGet(LIVE_ATTEMPTS_KEY, []);
                    const recent = recentLiveAttempts(attempts);
                    if (recent.length !== (Array.isArray(attempts) ? attempts.length : 0)) await gmSet(LIVE_ATTEMPTS_KEY, recent);
                    return recent.some(item => item?.key === liveAttemptKey(job));
                };
                const rememberLiveAttempt = async (job, decision, actionLabel) => {
                    const attempts = await gmGet(LIVE_ATTEMPTS_KEY, []);
                    const record = {
                        key: liveAttemptKey(job),
                        company: job.company,
                        title: job.title,
                        decisionId: decision.decisionId,
                        actionLabel,
                        clickedAt: new Date().toISOString(),
                    };
                    const next = [record, ...recentLiveAttempts(attempts).filter(item => item?.key !== record.key)].slice(0, 500);
                    await gmSet(LIVE_ATTEMPTS_KEY, next);
                };
                const forgetLiveAttempt = async job => {
                    const attempts = await gmGet(LIVE_ATTEMPTS_KEY, []);
                    const key = liveAttemptKey(job);
                    await gmSet(LIVE_ATTEMPTS_KEY, (Array.isArray(attempts) ? attempts : []).filter(item => item?.key !== key));
                };
                const requestLocal = (path, method = 'GET', data = null) => new Promise((resolve, reject) => {
                    GM_xmlhttpRequest({
                        method,
                        url: `${SERVER}${path}`,
                        headers: {'Content-Type': 'application/json'},
                        data: data === null ? undefined : JSON.stringify(data),
                        timeout: 30000,
                        onload: response => {
                            if (response.status < 200 || response.status >= 300) {
                                reject(new Error(`本机接口 ${path} 返回 ${response.status}`));
                                return;
                            }
                            try { resolve(JSON.parse(response.responseText)); }
                            catch (error) { reject(new Error(`本机接口 ${path} 返回无效 JSON`)); }
                        },
                        ontimeout: () => reject(new Error(`本机接口 ${path} 请求超时`)),
                        onerror: () => reject(new Error(`无法连接本机接口 ${path}`)),
                    });
                });
                const syncLiveAttemptReset = async () => {
                    const control = await requestLocal('/api/job-history/control');
                    const resetToken = clean(control?.resetToken);
                    const knownToken = clean(await gmGet(LIVE_ATTEMPTS_CONTROL_KEY, ''));
                    if (resetToken && resetToken !== knownToken) {
                        await gmSet(LIVE_ATTEMPTS_KEY, []);
                        await gmSet(LIVE_ATTEMPTS_CONTROL_KEY, resetToken);
                        await addLog('已从控制台同步清空七天去重记录');
                    }
                };
                const logAction = data => requestLocal('/log-action', 'POST', {platform, scene: 'platform_full_test', ...data}).catch(() => null);

                const detailMatchesRequest = request => {
                    if (!request || request.platform !== platform || !request.url) return false;
                    if (Date.now() - Number(request.createdAt || 0) > 60000) return false;
                    if (platform === 'job51') {
                        const expectedId = job51IdFromUrl(request.url);
                        return Boolean(expectedId && expectedId === job51IdFromUrl(location.href)
                            && expectedId === String(request.externalId));
                    }
                    return platform === 'zhaopin' && !!request.id && location.hash === '#goodjobs-detail=' + request.id
                        && !!zhaopinDetailUrl(request.url) && zhaopinDetailUrl(request.url) === zhaopinDetailUrl(location.href)
                        && zhaopinIdFromUrl(request.url) === request.externalId;
                };
                const waitForDetail = async () => {
                    const started = Date.now();
                    while (Date.now() - started < 15000) {
                        const detailText = detailBodyText();
                        // 智联会先渲染一行 SEO 摘要，再异步加载完整 JD，不能看到摘要就立刻回传。
                        if (detailText.length >= 120) return;
                        if (Date.now() - started >= 5000 && (detailText || structuredJob()?.description)) return;
                        await sleep(300);
                    }
                };
                const extractDetailPage = (request, body = detailBodyText()) => {
                    const structured = structuredJob();
                    const structuredCompany = structured?.hiringOrganization?.name || structured?.company?.name;
                    body ||= htmlToText(structured?.description);
                    const extractedTitle = validJobTitle(clean(structured?.title))
                        || validJobTitle(firstText(document, definition.detailTitle));
                    return {
                        requestId: request.id,
                        platform,
                        externalId: request.externalId,
                        url: location.href,
                        title: extractedTitle || request.title || '',
                        company: normalizeCompany(firstText(document, definition.detailCompany) || structuredCompany),
                        salary: firstSalary(document, definition.detailSalary) || validSalaryText(structured?.baseSalary?.value),
                        detail: body,
                        detailSource: body ? 'detail_page' : 'missing',
                        detailLength: body.length,
                        extractedAt: new Date().toISOString(),
                    };
                };
                const read51JobDetail = request => new Promise(resolve => {
                    let timeout;
                    const finish = (body, detailIssue) => {
                        observer.disconnect();
                        clearTimeout(timeout);
                        resolve({
                            ...extractDetailPage(request, body),
                            // 通用提取器会再次回退到 JSON-LD，避免把已被过滤的导航或摘要传回去。
                            detail: body,
                            detailLength: body.length,
                            detailSource: body ? 'detail_page' : 'missing',
                            detailIssue,
                            observedTitle: clean(document.title).slice(0, 180),
                            detailReadyState: document.readyState,
                        });
                    };
                    const inspect = (deadline = false) => {
                        const heading = `${document.title} ${firstText(document, ['h1', 'h2'])}`;
                        if (/安全验证|访问受限|访问过于频繁|请先登录|验证提示/.test(heading)) {
                            return finish('', 'detail_access_blocked');
                        }
                        const body = detailBodyText();
                        if (is51JobDescription(body)) return finish(body, '');
                        if (deadline) {
                            finish(body, document.readyState === 'complete' ? 'detail_body_missing' : 'detail_page_loading');
                        }
                    };
                    const observer = new MutationObserver(() => inspect());
                    observer.observe(document, {childList: true, subtree: true, characterData: true});
                    timeout = setTimeout(() => inspect(true), 15000);
                    inspect();
                });
                const runDetailWorker = async () => {
                    const request = await gmGet(DETAIL_REQUEST_KEY);
                    if (!detailMatchesRequest(request)) return false;
                    if (platform === 'job51' && location.hash !== `#goodjobs-detail=${request.id}`) return false;
                    if (platform === 'job51') {
                        const result = await read51JobDetail(request);
                        if ((await gmGet(DETAIL_REQUEST_KEY))?.id === request.id) await gmSet(DETAIL_RESPONSE_KEY, result);
                        return true;
                    }
                    await waitForDetail();
                    if (!detailMatchesRequest(request) || (await gmGet(DETAIL_REQUEST_KEY))?.id !== request.id) return true;
                    const result = {...extractDetailPage(request), url: zhaopinDetailUrl(location.href)};
                    if (/登录|安全验证|访问受限|访问过于频繁/.test(document.title)) result.detailIssue = 'detail_access_blocked';
                    else if (!zhaopinIdentityMatches(request, result)) result.detailIssue = 'detail_identity_mismatch';
                    else if (result.detailLength < 40) result.detailIssue = 'detail_body_missing';
                    await gmSet(DETAIL_RESPONSE_KEY, result);
                    return true;
                };

                const createPanel = () => {
                    const ctn = document.createElement('div');
                    const btnBox = document.createElement('div');
                    const clearBtn = document.createElement('div');
                    const runBtn = document.createElement('div');
                    const foldBtn = document.createElement('div');
                    const msgList = document.createElement('div');
                    ctn.id = 'resume-agent-platform-runner';
                    ctn.style.cssText = 'position:fixed;bottom:16px;left:16px;width:min(380px,calc(100vw - 32px));background-color:rgba(20,30,46,.92);color:#fff;z-index:2147483647;font-size:14px;border-radius:10px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
                    btnBox.style.cssText = 'width:100%;height:32px;display:flex;align-items:center;justify-content:flex-end';
                    clearBtn.style.cssText = runBtn.style.cssText = foldBtn.style.cssText = 'width:60px;height:32px;line-height:32px;text-align:center;cursor:pointer;user-select:none';
                    msgList.style.cssText = 'box-sizing:border-box;width:100%;height:240px;padding:2px 12px 8px;overflow-y:auto;display:flex;flex-direction:column;gap:4px';
                    clearBtn.textContent = '清空';
                    runBtn.textContent = '开始';
                    foldBtn.textContent = '收起';
                    ctn.append(btnBox, msgList);
                    btnBox.append(clearBtn, runBtn, foldBtn);
                    document.body.appendChild(ctn);
                    foldBtn.addEventListener('click', () => {
                        const expanded = foldBtn.textContent === '收起';
                        msgList.style.height = expanded ? '32px' : '240px';
                        foldBtn.textContent = expanded ? '展开' : '收起';
                        msgList.scrollTop = msgList.scrollHeight;
                    });
                    return {ctn, clearBtn, runBtn, foldBtn, list: msgList};
                };

                let ui = null;
                let running = false;
                const renderLogs = lines => {
                    ui.list.replaceChildren();
                    for (const message of lines) {
                        const item = document.createElement('div');
                        item.textContent = message;
                        ui.list.appendChild(item);
                    }
                    ui.list.scrollTop = ui.list.scrollHeight;
                };
                const addLog = async message => {
                    const lines = await gmGet(LOG_KEY, []);
                    const next = [...(Array.isArray(lines) ? lines : []), String(message)].slice(-MAX_LOG_LINES);
                    await gmSet(LOG_KEY, next);
                    if (ui) renderLogs(next);
                };
                const divider = () => addLog('----------------------------------------');
                const clearLogs = async () => {
                    await gmSet(LOG_KEY, []);
                    renderLogs([]);
                };
                const setRunButton = state => {
                    if (!ui) return;
                    ui.runBtn.textContent = state?.active ? (state.paused ? '继续' : '暂停') : '开始';
                };
                const navigationType = () => {
                    const entry = performance.getEntriesByType?.('navigation')?.[0];
                    return entry?.type || 'navigate';
                };

                const authState = () => {
                    if (/login|passport/i.test(location.pathname)) return '未登录';
                    if (getCards().length) return '已进入岗位列表';
                    if (firstElement(document, definition.loginMarkers, true)) return '已登录';
                    return '登录状态待页面确认';
                };
                const findTextButton = text => Array.from(document.querySelectorAll('button,a')).find(element => visible(element) && clean(element.innerText) === text);
                let pauseCount = 0;
                const readState = async () => {
                    const state = await gmGet(RUN_STATE_KEY, {});
                    if (state?.platform !== platform) return {};
                    // 开关单独保存，评分请求返回后的进度写入不能覆盖用户刚点的暂停。
                    const control = await gmGet(RUN_STATE_KEY + ':pause');
                    return control && control.startedAt === state.startedAt
                        ? {...state, paused: control.paused}
                        : state;
                };
                const saveState = async (state, {takeOver = false} = {}) => {
                    const previous = await gmGet(RUN_STATE_KEY, {});
                    if (!takeOver && previous.ownerId && previous.ownerId !== INSTANCE_ID) {
                        throw new Error('运行已由新页面接管');
                    }
                    await gmSet(RUN_STATE_KEY, {...state, platform, updatedAt: Date.now()});
                };
                const canContinueNavigation = state => {
                    if (!state.active || state.phase !== 'collect' || !state.pendingNavigation
                        || !state.currentKeyword || !(Date.now() - state.updatedAt < 60000)) return false;
                    const url = new URL(location.href);
                    if (state.navigationTarget) {
                        const target = new URL(state.navigationTarget);
                        if (target.origin !== url.origin) return false;
                        for (const key of ['jl', 'sl', 'jobArea', 'jobArea2', 'salary', 'workYear', 'degree', 'jobType']) {
                            if (target.searchParams.has(key) && target.searchParams.get(key) !== url.searchParams.get(key)) return false;
                        }
                    }
                    if (platform === 'zhaopin') return zhaopinSearchMatches(state.currentKeyword);
                    return platform === 'job51' && url.origin === 'https://we.51job.com' && url.pathname === '/pc/search'
                        && normalizeIdentity(url.searchParams.get('keyword')) === normalizeIdentity(state.currentKeyword);
                };
                const waitIfPaused = async () => {
                    while (true) {
                        const state = await readState();
                        if (!state.active) throw new Error('运行已停止');
                        if (state.ownerId && state.ownerId !== INSTANCE_ID) throw new Error('运行已由新页面接管');
                        if (!state.paused) return state;
                        await sleep(350);
                    }
                };
                const isZhaopinSearchUrl = url => url.origin === 'https://www.zhaopin.com' && /^\/jobs\/?$/.test(url.pathname);
                const zhaopinSearchMatches = keyword => {
                    const url = new URL(location.href);
                    const normalized = text => clean(text).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
                    return isZhaopinSearchUrl(url) && !!clean(keyword) && normalized(url.searchParams.get('kw')) === normalized(keyword);
                };
                const verifyZhaopinSearchPage = state => {
                    if (!zhaopinSearchMatches(state.currentKeyword)) throw new Error('智联当前页面与本轮搜索词不一致，已停止。请重新开始搜索');
                };
                const applySearch = async (keyword, state) => {
                    let next = {...state, phase: 'collect', currentKeyword: keyword, searchStartedAt: Date.now(), pendingNavigation: false};
                    await saveState(next);
                    await addLog(`本轮搜索关键词：${keyword}`);
                    if (platform === 'job51') {
                        // 前程无忧搜索按钮的站内跳转不会稳定地让用户脚本继续执行。
                        // 直接保留城市、薪资等现有查询参数，只替换关键词并进行完整页面导航；
                        // 新页面会从已保存的 collect 状态自动续跑。
                        const currentUrl = new URL(location.href);
                        const target = new URL('https://we.51job.com/pc/search');
                        // 只继承搜索页已有的城市、薪资等筛选参数，不能继承 www/裸域名，
                        // 否则 51job.com/pc/search 会被重定向到 /in/missing.php。
                        if (currentUrl.pathname === '/pc/search') {
                            for (const [name, value] of currentUrl.searchParams.entries()) {
                                target.searchParams.append(name, value);
                            }
                        }
                        for (const key of ['page', 'pageNo', 'pageIndex', 'pageNum', 'pageNumber']) target.searchParams.delete(key);
                        target.searchParams.set('keyword', keyword);
                        if (!target.searchParams.has('searchType')) target.searchParams.set('searchType', '2');
                        const currentKeyword = clean(currentUrl.searchParams.get('keyword'));
                        if (currentUrl.origin === target.origin && currentUrl.pathname === target.pathname
                            && normalizeIdentity(currentKeyword) === normalizeIdentity(keyword)) {
                            await addLog('当前页面已经是目标搜索词，直接扫描岗位列表');
                            await sleep(800);
                            return next;
                        }
                        next = {...next, pendingNavigation: true, navigationTarget: target.toString()};
                        await saveState(next);
                        await addLog('正在打开下一搜索结果页，页面加载后将自动继续');
                        await waitIfPaused();
                        location.assign(target.toString());
                        // 当前文档仍可能短暂保留旧页面 DOM，必须立刻交给新页面实例接管，
                        // 不能继续把首页推荐或上一关键词卡片当作新搜索结果。
                        throw new Error('运行已由新页面接管');
                    }
                    if (platform !== 'zhaopin') throw new Error('请从招聘主站开始搜索');
                    if (zhaopinSearchMatches(keyword)) return next;
                    // 智联站内换词时旧卡片仍可能留在页面，完整导航后再核验 kw。
                    const current = new URL(location.href);
                    const target = isZhaopinSearchUrl(current) ? current : new URL('https://www.zhaopin.com/jobs');
                    target.hash = '';
                    for (const key of ['p', 'page', 'pageNo', 'pageIndex', 'pageNum']) target.searchParams.delete(key);
                    target.searchParams.set('kw', keyword);
                    await saveState({...next, pendingNavigation: true, navigationTarget: target.href});
                    await addLog('正在打开智联搜索结果，页面加载后将自动继续');
                    await waitIfPaused();
                    location.assign(target.href);
                    throw new Error('运行已由新页面接管');
                };
                const canonicalJobUrl = value => {
                    if (!clean(value)) return '';
                    try {
                        const url = new URL(value, location.href);
                        return `${url.origin}${url.pathname}`.replace(/\/$/, '');
                    } catch (error) {
                        return clean(value).split(/[?#]/)[0].replace(/\/$/, '');
                    }
                };
                const zhaopinDetailUrl = value => {
                    try {
                        const url = new URL(value, location.href);
                        if (!value || url.username || url.password || !/^https:\/\/(?:www|jobs|sou)\.zhaopin\.com$/.test(url.origin)) return '';
                        if (!/^\/(?:jobdetail|job)\/[\w-]*\d[\w-]*(?:\.html?)?$/i.test(url.pathname)
                            && !(url.hostname === 'jobs.zhaopin.com' && /^\/[\w-]*\d[\w-]*\.html?$/i.test(url.pathname))) return '';
                        return url.origin + url.pathname;
                    } catch {
                        return '';
                    }
                };
                const zhaopinIdFromUrl = value => zhaopinDetailUrl(value).split('/').pop().replace(/\.html?$/i, '');
                const is51JobDetailUrl = value => {
                    if (!clean(value)) return '';
                    try {
                        const url = new URL(value, location.href);
                        if (url.origin !== 'https://jobs.51job.com' || url.username || url.password) return '';
                        if (!/^\/[^/]+\/\d+\.html$/i.test(url.pathname) || /^\/(?:all|x)\//i.test(url.pathname)) return '';
                        return `${url.origin}${url.pathname}`;
                    } catch {
                        return '';
                    }
                };
                const job51IdFromUrl = value => is51JobDetailUrl(value).match(/\/(\d+)\.html$/i)?.[1] || '';
                const is51JobCampusUrl = value => {
                    try {
                        const url = new URL(value, location.href);
                        if (url.protocol !== 'https:' || url.username || url.password) return false;
                        const hostname = url.hostname;
                        return hostname === 'xy.51job.com'
                            || hostname === 'campus.51job.com'
                            || hostname === 'young.51job.com'
                            || hostname === 'yingjiesheng.com'
                            || hostname.endsWith('.yingjiesheng.com');
                    } catch (error) {
                        return false;
                    }
                };
                const build51JobSearchApiUrl = (keyword, limit, pageNumber) => {
                    const resourceEntries = Array.from(performance.getEntriesByType?.('resource') || []).reverse();
                    const observed = resourceEntries.find(entry => {
                        try {
                            const url = new URL(entry.name);
                            return url.origin === 'https://we.51job.com' && url.pathname === '/api/job/search-pc'
                                && normalizeIdentity(url.searchParams.get('keyword')) === normalizeIdentity(keyword)
                                && Number(url.searchParams.get('pageNum') || 1) === pageNumber;
                        }
                        catch (error) { return false; }
                    });
                    const url = observed
                        ? new URL(observed.name)
                        : new URL('https://we.51job.com/api/job/search-pc');
                    if (observed) {
                        url.searchParams.set('timestamp', String(Date.now()));
                        return url.toString();
                    }
                    const pageUrl = new URL(location.href);
                    const filterNames = [
                        'jobArea', 'jobArea2', 'landmark', 'metro', 'salary', 'workYear',
                        'degree', 'companyType', 'companySize', 'jobType', 'issueDate',
                        'industry', 'function', 'sortType',
                    ];
                    for (const name of filterNames) {
                        if (pageUrl.searchParams.has(name)) url.searchParams.set(name, pageUrl.searchParams.get(name) || '');
                        else if (!url.searchParams.has(name)) url.searchParams.set(name, name === 'jobArea' ? '000000' : '');
                    }
                    url.searchParams.set('api_key', '51job');
                    url.searchParams.set('timestamp', String(Date.now()));
                    url.searchParams.set('keyword', keyword);
                    url.searchParams.set('searchType', pageUrl.searchParams.get('searchType') || '2');
                    url.searchParams.set('pageNum', String(pageNumber));
                    url.searchParams.set('pageSize', String(Math.max(1, Math.min(Math.max(Number(limit) || 20, 20), 50))));
                    url.searchParams.set('source', '1');
                    url.searchParams.set('scene', '7');
                    return url.toString();
                };
                const parse51JobItems = items => {
                    return items.map(item => {
                        const externalId = String(item?.jobId || '');
                        const detail = htmlToText(item?.jobDescribe);
                        const suppliedUrl = [item?.jobHref, item?.jobUrl, item?.jobDetailUrl, item?.detailUrl, item?.href]
                            .map(is51JobDetailUrl).find(url => url && job51IdFromUrl(url) === externalId);
                        return {
                            externalId,
                            title: clean(item?.jobName),
                            externalCampusUrl: [item?.jobHref, item?.jobUrl, item?.jobDetailUrl].find(is51JobCampusUrl) || '',
                            url: suppliedUrl || '',
                            company: normalizeCompany(item?.fullCompanyName || item?.companyName),
                            salary: validSalaryText(item?.provideSalaryString),
                            detail,
                            detailSource: is51JobDescription(detail) ? 'search_api' : 'search_api_summary',
                            detailLength: detail.length,
                        };
                    }).filter(job => /^\d+$/.test(job.externalId));
                };
                const fetch51JobSearchApi = async (keyword, limit, pageNumber) => {
                    if (platform !== 'job51') return [];
                    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
                    if (typeof readEmbeddedJob51Search === 'function') {
                        const read = () => readEmbeddedJob51Search(keyword, pageNumber);
                        let items = read();
                        // A filter change can still be loading when the countdown ends.
                        for (let attempt = 0; Array.isArray(items) && !items.length && attempt < 30; attempt++) {
                            await sleep(150);
                            items = read();
                        }
                        if (items?.length) return parse51JobItems(items);
                    }
                    const apiUrl = build51JobSearchApiUrl(keyword, limit, pageNumber);
                    const response = await pageWindow.fetch(apiUrl, {
                        method: 'GET',
                        credentials: 'include',
                        signal: pageWindow.AbortSignal?.timeout?.(8000),
                        headers: {Accept: 'application/json'},
                    });
                    const text = await response.text();
                    const accessBlocked = message => /安全验证|访问过于频繁|请先登录|登录已失效/.test(message);
                    const stopForAccess = () => {
                        const error = new Error('前程无忧限制访问，请检查登录和验证状态，稍后重试');
                        error.accessBlocked = true;
                        throw error;
                    };
                    if ([401, 403, 429].includes(response.status)
                        || (text.trim().startsWith('<') && accessBlocked(text))) stopForAccess();
                    if (!response.ok) throw new Error(`搜索接口返回 HTTP ${response.status}`);
                    if (text.trim().startsWith('<')) throw new Error('搜索接口未返回职位数据');
                    let data;
                    try { data = JSON.parse(text); }
                    catch (error) { throw new Error('搜索接口没有返回有效 JSON'); }
                    if (data?.status !== '1' && data?.status !== 1) {
                        if (accessBlocked(data?.message)) stopForAccess();
                        throw new Error(`搜索接口返回失败：${clean(data?.message) || 'unknown'}`);
                    }
                    const items = Array.isArray(data?.resultbody?.job?.items) ? data.resultbody.job.items : [];
                    return parse51JobItems(items);
                };
                const fallbackCardsFromJobLinks = () => {
                    const selectors = platform === 'zhaopin'
                        ? 'a[href*="jobdetail"],a[href*="jobs.zhaopin.com"],a[href*="/job/"]'
                        : 'a[href*="jobs.51job.com/"][href*=".html"]:not([href*="/all/co"])';
                    const links = Array.from(document.querySelectorAll(selectors)).filter(visible);
                    const cards = [];
                    const seenHrefs = new Set();
                    for (const link of links) {
                        const href = canonicalJobUrl(link.href || '');
                        if (!href || seenHrefs.has(href)) continue;
                        if (platform === 'zhaopin' && (!zhaopinDetailUrl(href) || link.closest('.job-detail-view-more,.job-detail-modules'))) continue;
                        if (platform === 'job51' && !/\/\d+\.html$/i.test(new URL(href).pathname)) continue;
                        seenHrefs.add(href);
                        if (platform === 'job51') {
                            const ancestors = [link, link.parentElement, link.parentElement?.parentElement,
                                link.parentElement?.parentElement?.parentElement, link.parentElement?.parentElement?.parentElement?.parentElement]
                                .filter(Boolean);
                            const completeCard = ancestors.find(element => (
                                firstText(element, definition.title) && firstText(element, definition.company)
                            ));
                            cards.push(completeCard || link);
                        } else {
                            // 链接本身就是可靠的最小岗位单元；公司等信息可由详情页补齐。
                            cards.push(link);
                        }
                    }
                    return cards;
                };
                const dedupeJobCards = cards => {
                    const selected = new Map();
                    for (const card of cards) {
                        const url = canonicalJobUrl(firstHref(card, definition.link));
                        const title = firstText(card, definition.title)
                            || (card.matches?.('a') ? clean(card.innerText || card.textContent) : '');
                        const company = normalizeCompany(firstText(card, definition.company));
                        const salaryKey = platform === 'zhaopin' ? '|' + firstSalary(card, definition.salary) : '';
                        const key = url || `${normalizeIdentity(title)}|${normalizeIdentity(company)}${salaryKey}`;
                        if (!key) continue;
                        const existing = selected.get(key);
                        const quality = (title ? 2 : 0) + (company ? 4 : 0) + Math.min(2, clean(card.innerText || card.textContent).length / 200);
                        if (!existing || quality > existing.quality) selected.set(key, {card, quality});
                    }
                    return Array.from(selected.values(), item => item.card);
                };
                function getCards() {
                    if (platform === 'job51') {
                        // 前程无忧新版主搜索结果是无链接的 .joblist-item；带 jobs.51job.com
                        // 链接的是右侧推荐区，不能作为主列表，否则会把公共区域误判为职位详情。
                        return Array.from(document.querySelectorAll('.joblist-item')).filter(card => (
                            visible(card) && firstText(card, definition.title)
                        ));
                    }
                    let best = [];
                    for (const selector of definition.cards) {
                        const cards = Array.from(document.querySelectorAll(selector)).filter(card => (
                            visible(card) && !(platform === 'zhaopin' && card.closest('.job-detail-modules'))
                            && (firstHref(card, definition.link) || firstText(card, definition.title))
                        ));
                        if (cards.length > best.length) best = cards;
                        if (platform === 'zhaopin' && selector === '.job-card' && cards.length) return dedupeJobCards(cards);
                    }
                    const linkCards = fallbackCardsFromJobLinks();
                    const candidates = best.length ? best : linkCards;
                    return dedupeJobCards(candidates);
                }
                const elementSignature = element => {
                    if (!element) return '';
                    const classes = String(element.className || '').split(/\s+/).filter(Boolean).slice(0, 4).join('.');
                    return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes ? `.${classes}` : ''}`;
                };
                const collectListDiagnostics = () => {
                    const linkSelector = platform === 'zhaopin'
                        ? 'a[href*="jobdetail"],a[href*="jobs.zhaopin.com"],a[href*="/job/"]'
                        : 'a[href*="jobs.51job.com/"][href*=".html"]:not([href*="/all/co"])';
                    const links = Array.from(document.querySelectorAll(linkSelector)).filter(visible);
                    return {
                        path: location.pathname,
                        title: clean(document.title),
                        selectorCounts: definition.cards.map(selector => ({selector, count: document.querySelectorAll(selector).length})),
                        visibleJobLinkCount: links.length,
                        linkSamples: links.slice(0, 8).map(link => ({
                            text: clean(link.innerText || link.textContent).slice(0, 100),
                            path: (() => { try { return new URL(link.href).pathname; } catch (error) { return ''; } })(),
                            ancestry: [link, link.parentElement, link.parentElement?.parentElement, link.parentElement?.parentElement?.parentElement]
                                .filter(Boolean).map(elementSignature),
                        })),
                    };
                };
                const collectStructureDiagnostics = () => {
                    const root = document.querySelector('main') || document.body;
                    const groups = new Map();
                    const jobLikePattern = /(\d+(?:\.\d+)?\s*[-~—至]\s*\d+(?:\.\d+)?\s*(?:k|K|千|万|元)|面议|经验不限|学历|招聘)/;
                    const sanitizeSample = value => clean(value)
                        .replace(/1[3-9]\d{9}/g, '[手机号已隐藏]')
                        .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[邮箱已隐藏]');
                    const elements = Array.from(root.querySelectorAll('*')).filter(visible).slice(0, 10000);
                    for (const element of elements) {
                        const text = clean(element.innerText || element.textContent);
                        if (text.length < 8 || text.length > 1200 || !jobLikePattern.test(text)) continue;
                        const signature = elementSignature(element);
                        if (!signature || signature === 'div' || signature === 'span') continue;
                        const item = groups.get(signature) || {signature, count: 0, samples: [], dataAttributes: new Set()};
                        item.count += 1;
                        if (item.samples.length < 3) item.samples.push(sanitizeSample(text).slice(0, 180));
                        for (const name of element.getAttributeNames?.() || []) {
                            if (name.startsWith('data-')) item.dataAttributes.add(name);
                        }
                        groups.set(signature, item);
                    }
                    const repeatedStructures = Array.from(groups.values())
                        .filter(item => item.count >= 2)
                        .sort((left, right) => right.count - left.count)
                        .slice(0, 30)
                        .map(item => ({...item, dataAttributes: Array.from(item.dataAttributes).slice(0, 12)}));
                    const resourcePaths = [];
                    const seenResources = new Set();
                    for (const entry of performance.getEntriesByType?.('resource') || []) {
                        try {
                            const url = new URL(entry.name);
                            const safePath = `${url.origin}${url.pathname}`;
                            if (!/(job|position|search|recommend|sou|api)/i.test(safePath) || seenResources.has(safePath)) continue;
                            seenResources.add(safePath);
                            resourcePaths.push({path: safePath, type: entry.initiatorType || ''});
                        } catch (error) {
                            // 忽略浏览器内部或无效资源地址。
                        }
                        if (resourcePaths.length >= 50) break;
                    }
                    const nextData = window.__NEXT_DATA__;
                    return {
                        path: location.pathname,
                        elementCount: elements.length,
                        repeatedStructures,
                        resourcePaths,
                        frameworkState: nextData ? {
                            nextDataPresent: true,
                            page: nextData.page || '',
                            topLevelKeys: Object.keys(nextData).slice(0, 20),
                            propsKeys: Object.keys(nextData.props || {}).slice(0, 20),
                        } : {nextDataPresent: false},
                    };
                };
                const pageDiagnostics = () => {
                    const jobLinkSelector = platform === 'zhaopin'
                        ? 'a[href*="jobdetail"],a[href*="jobs.zhaopin.com"],a[href*="/job/"]'
                        : 'a[href*="jobs.51job.com/"][href*=".html"]:not([href*="/all/co"])';
                    return `地址=${location.pathname}｜候选职位链接=${document.querySelectorAll(jobLinkSelector).length}｜页面标题=${clean(document.title)}`;
                };
                const loadCards = async targetCount => {
                    let cards = getCards();
                    let stableRounds = 0;
                    for (let round = 0; round < 24; round += 1) {
                        await waitIfPaused();
                        if (cards.length >= targetCount || stableRounds >= 3) break;
                        const previousCount = cards.length;
                        window.scrollBy({top: Math.max(500, window.innerHeight * 0.8), behavior: 'smooth'});
                        await sleep(650);
                        cards = getCards();
                        stableRounds = cards.length > previousCount ? 0 : stableRounds + 1;
                    }
                    return cards;
                };
                const advanceResultsPage = async state => {
                    if (Number(state.pageAdvanceCount || 0) >= 50) return false;
                    const candidate = firstElement(document, [
                        '.ant-pagination-next:not(.ant-pagination-disabled) button',
                        '.pagination .next:not(.disabled) a',
                        '.pager .next:not(.disabled) a',
                        'button[aria-label*="下一页"]',
                        'a[rel="next"]',
                    ], true);
                    const button = candidate || findTextButton('下一页');
                    if (!button || button.disabled || button.getAttribute?.('aria-disabled') === 'true'
                        || /disabled/.test(String(button.className || button.parentElement?.className || ''))) return false;
                    const signature = () => getCards().slice(0, 3).map(card =>
                        `${firstHref(card, definition.link)}|${firstText(card, definition.title)}`).join('\n');
                    const beforeCards = signature();
                    await waitIfPaused();
                    const next = {...state, pageAdvanceCount: Number(state.pageAdvanceCount || 0) + 1};
                    await saveState({...next, pendingNavigation: true});
                    button.click();
                    for (let attempt = 0; attempt < 12; attempt += 1) {
                        await sleep(300);
                        const afterCards = signature();
                        if (afterCards && afterCards !== beforeCards) {
                            await saveState({...next, pendingNavigation: false});
                            await addLog(`当前搜索词尚未达到查看额度，继续下一页`);
                            // 站内翻页先等卡片变化，避免地址已经改变时重复处理旧卡片。
                            setTimeout(() => runEngine(), 0);
                            return true;
                        }
                    }
                    await saveState({...state, pendingNavigation: false});
                    await addLog('点击下一页后未识别到页面变化，结束当前搜索词');
                    return false;
                };
                const capture51JobTitleNavigation = async titleTarget => {
                    if (!titleTarget) return '';
                    // 内置浏览器隔离了网页的 window.open，不能可靠截获无链接标题的跳转。
                    if (typeof readEmbeddedJob51Props === 'function') return '';
                    const anchor = titleTarget.closest?.('a[href]');
                    // 有些标题以空链接占位，真实地址由点击处理器异步设置。不要跟随其他站点链接。
                    const href = clean(anchor?.getAttribute('href'));
                    if (href && !/^(?:#|javascript:\s*(?:void\s*\(0\))?;?)$/i.test(href)) return '';
                    const preventNavigation = event => event.preventDefault();
                    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
                    const originalOpen = pageWindow.open;
                    let acceptUrl;
                    const destination = new Promise(resolve => { acceptUrl = resolve; });
                    let timer;
                    const capture = value => {
                        if (is51JobDetailUrl(value) || is51JobCampusUrl(value)) {
                            acceptUrl(new URL(value, location.href).href);
                        }
                    };
                    const popupLocation = {assign: capture, replace: capture};
                    Object.defineProperty(popupLocation, 'href', {get: () => '', set: capture});
                    const popup = {closed: false, focus() {}, close() { this.closed = true; }};
                    Object.defineProperty(popup, 'location', {get: () => popupLocation, set: capture});
                    const captureOpen = url => {
                        capture(url);
                        return popup;
                    };
                    const restoreOpen = () => {
                        if (pageWindow.open === captureOpen) pageWindow.open = originalOpen;
                    };
                    const releaseForUserClick = event => {
                        if (!event.isTrusted) return;
                        restoreOpen();
                        acceptUrl('');
                    };
                    try {
                        pageWindow.open = captureOpen;
                        if (pageWindow.open !== captureOpen) return '';
                        document.addEventListener('click', releaseForUserClick, true);
                        anchor?.addEventListener('click', preventNavigation);
                        timer = setTimeout(() => acceptUrl(''), 900);
                        titleTarget.click();
                        return await destination;
                    } catch {
                        return '';
                    } finally {
                        // 校招链接可能在点击回调异步完成后才打开。
                        restoreOpen();
                        document.removeEventListener('click', releaseForUserClick, true);
                        anchor?.removeEventListener('click', preventNavigation);
                        clearTimeout(timer);
                    }
                };

                const read51JobCardIdentity = (card, title, company, salary) => {
                    const wrapper = card.querySelector('.joblist-item-jobname');
                    const titleTarget = wrapper?.querySelector('.jname') || wrapper || card.querySelector('.jname');
                    const row = card.querySelector('.joblist-item-job');
                    const links = [titleTarget?.closest?.('a[href]')?.href, wrapper?.querySelector('a[href]')?.href,
                        titleTarget?.querySelector?.('a[href]')?.href];
                    const ids = new Set();
                    const collectId = value => {
                        if (/^\d+$/.test(value || '')) ids.add(String(value));
                    };
                    for (const node of card.querySelectorAll('[data-jobid],[data-job-id]')) {
                        collectId(node.getAttribute('data-jobid') || node.getAttribute('data-job-id'));
                    }
                    for (const element of [titleTarget, wrapper, row, card].filter(Boolean)) {
                        collectId(element.getAttribute('data-jobid'));
                        collectId(element.getAttribute('data-job-id'));
                        for (const attr of ['href', 'data-href', 'data-url', 'data-job-url', 'data-link']) {
                            links.push(element.getAttribute(attr));
                        }
                    }
                    // 当前站点把真实 ID 放在职位行的 sensorsdata 中，公司和广告也有同名属性。
                    const metadata = row?.getAttribute('sensorsdata');
                    if (metadata && metadata.length <= 32768) {
                        try {
                            const job = JSON.parse(metadata);
                            const offered = validSalaryText(job?.jobSalary);
                            if (title && normalizeIdentity(job?.jobTitle) === normalizeIdentity(title)
                                && (!salary || !offered || offered === salary)) collectId(job.jobId);
                        } catch { /* 旧页面仍可从标题链接或 Vue 获取 ID。 */ }
                    }
                    // 只看当前行绑定的单个岗位，不按搜索接口顺序或同名职位猜测 ID。
                    for (const element of [row, card].filter(Boolean)) {
                        const props = element.__vueParentComponent?.props || element.__vue__?.$props
                            || (typeof readEmbeddedJob51Props === 'function' ? readEmbeddedJob51Props(element) : null);
                        if (!props) continue;
                        for (const item of [props, props.job, props.jobInfo, props.jobData, props.item, props.data]) {
                            if (!item?.jobId || !title || normalizeIdentity(item.jobName) !== normalizeIdentity(title)) continue;
                            const companies = [item.companyName, item.fullCompanyName].filter(Boolean).map(normalizeIdentity);
                            if (company && companies.length && !companies.includes(normalizeIdentity(company))) continue;
                            const offered = validSalaryText(item.provideSalaryString);
                            if (salary && offered && salary !== offered) continue;
                            collectId(item.jobId);
                            links.push(item.jobHref, item.jobUrl, item.jobDetailUrl);
                        }
                    }
                    for (const link of card.querySelectorAll('a[href]')) {
                        if (title && normalizeIdentity(link.innerText || link.textContent) === normalizeIdentity(title)) links.push(link.href);
                    }
                    const target = links.find(value => value && (is51JobDetailUrl(value) || is51JobCampusUrl(value)));
                    for (const link of links) collectId(job51IdFromUrl(link));
                    return {titleTarget, target, id: [...ids][0], conflict: ids.size > 1};
                };
                const capture51JobDetailUrl = async identity => {
                    if (identity.conflict) return '';
                    return identity.target || await capture51JobTitleNavigation(identity.titleTarget);
                };

                const extractCard = async (card, index) => {
                    const title = firstText(card, definition.title)
                        || (card.matches?.('a') ? clean(card.innerText || card.textContent) : '');
                    const company = normalizeCompany(firstText(card, definition.company));
                    const salary = firstSalary(card, definition.salary)
                        || (platform === 'job51' ? validSalaryText(card.innerText || card.textContent) : '');
                    let url = '';
                    let externalId = `${platform}-${index}`;
                    let externalCampusUrl = '';
                    if (platform === 'job51') {
                        const identity = read51JobCardIdentity(card, title, company, salary);
                        const target = await capture51JobDetailUrl(identity);
                        url = is51JobDetailUrl(target);
                        const linkId = job51IdFromUrl(url);
                        if (identity.conflict || (linkId && identity.id && linkId !== identity.id)) {
                            url = '';
                        } else if (target && is51JobCampusUrl(target)) {
                            externalCampusUrl = canonicalJobUrl(target);
                        } else {
                            externalId = linkId || identity.id || externalId;
                        }
                    } else if (platform === 'zhaopin') {
                        url = zhaopinDetailUrl(firstHref(card, definition.link));
                        externalId = zhaopinIdFromUrl(url) || externalId;
                    } else {
                        url = canonicalJobUrl(firstHref(card, definition.link));
                        if (url) externalId = new URL(url, location.href).pathname.split('/').filter(Boolean).pop() || externalId;
                    }
                    return {
                        platform, externalId, url, title, company, salary,
                        detail: clean(card.innerText || card.textContent),
                        detailSource: externalCampusUrl ? 'external_campus_summary' : 'job_card',
                        externalCampusUrl,
                    };
                };
                const zhaopinNameMatches = (expected, observed) => {
                    const left = normalizeIdentity(expected);
                    const right = normalizeIdentity(observed);
                    if (!left || !right) return false;
                    // 只允许页面确实显示省略号时做前缀比较。“算法工程师”不能匹配“视觉算法工程师”。
                    const truncated = /(?:\.{3}|…|⋯)\s*$/;
                    return left === right || (truncated.test(expected) && right.startsWith(left))
                        || (truncated.test(observed) && left.startsWith(right));
                };
                const zhaopinIdentityMatches = (expected, observed) => {
                    if (!zhaopinNameMatches(expected.title, observed.title)) return false;
                    if (expected.url && expected.url !== observed.url) return false;
                    const companyMatched = !expected.company || zhaopinNameMatches(expected.company, observed.company)
                        || /^客户公司[：:]/.test(observed.company);
                    const salary = value => clean(value).replace(/\s+/g, '').replace(/[·x×]\d+薪$/i, '').toLowerCase();
                    return companyMatched && (!expected.salary || !observed.salary || salary(expected.salary) === salary(observed.salary));
                };
                const readZhaopinPanel = () => {
                    // 详情和左侧卡片有同名字段，优先读取右栏，排除隐藏的旧卡片。
                    const field = selectors => visibleElements(selectors).find(element => !element.closest('.job-card,.joblist-box__item'));
                    const text = selectors => {
                        const element = field(selectors);
                        return clean(element?.getAttribute('title') || element?.innerText || element?.textContent);
                    };
                    return {
                        title: text(definition.detailTitle),
                        company: normalizeCompany(text(definition.detailCompany)),
                        salary: validSalaryText(text(definition.detailSalary)),
                        url: zhaopinDetailUrl(field(['a.job-detail-view-more', '.job-detail-modules a[href*="/jobdetail/"]'])?.href),
                        detail: detailBodyText(),
                    };
                };
                const fetchInlineZhaopinDetail = async (cardJob, card) => {
                    const blocked = () => {
                        const dialog = zhaopinDialog();
                        return zhaopinAuthExpired(clean(dialog?.innerText || dialog?.textContent))
                            || /安全验证|访问受限|访问过于频繁/.test(document.title);
                    };
                    if (blocked()) return {...cardJob, detailIssue: 'detail_access_blocked'};
                    card.scrollIntoView({block: 'center'});
                    await sleep(180);
                    const before = readZhaopinPanel();
                    const switching = !zhaopinIdentityMatches(cardJob, before)
                        || (!cardJob.url && (!cardJob.company || /^客户公司[：:]/.test(before.company)));
                    const titleTarget = firstElement(card, ['.job-card__name', '.job-card__title-row']);
                    const clickTargets = [card, titleTarget].filter(element => element && !element.closest('a[href]'));
                    let observed = before;
                    for (const [attempt, clickTarget] of clickTargets.entries()) {
                        await waitIfPaused();
                        if (!visible(clickTarget)) break;
                        clickTarget.click();
                        const attemptStarted = Date.now();
                        let previous;
                        while (Date.now() - attemptStarted < 4500) {
                            await sleep(250);
                            await waitIfPaused();
                            if (blocked()) return {...cardJob, detailIssue: 'detail_access_blocked'};
                            observed = readZhaopinPanel();
                            // 标题、链接和正文分批刷新。切换岗位时排除仍属于上一岗位的链接或正文。
                            const changed = !switching || (observed.detail !== before.detail
                                && (!before.url || (observed.url && observed.url !== before.url)));
                            const matches = changed && observed.detail.length >= 40 && zhaopinIdentityMatches(cardJob, observed);
                            if (matches && previous?.detail === observed.detail && previous.url === observed.url
                                && previous.company === observed.company && previous.title === observed.title) {
                                const isOutsourcedClient = /^客户公司[：:]/.test(observed.company);
                                return {
                                    ...cardJob,
                                    ...observed,
                                    externalId: zhaopinIdFromUrl(observed.url) || cardJob.externalId,
                                    company: isOutsourcedClient && cardJob.company
                                        ? cardJob.company + '（' + observed.company + '）'
                                        : observed.company || cardJob.company,
                                    clientCompany: isOutsourcedClient ? observed.company.replace(/^客户公司[：:]\s*/, '') : '',
                                    salary: observed.salary || cardJob.salary,
                                    detailSource: 'inline_detail_panel',
                                    detailLength: observed.detail.length,
                                    detailAttempts: attempt + 1,
                                };
                            }
                            previous = matches ? observed : null;
                        }
                    }
                    return {
                        ...cardJob,
                        detailSource: 'job_card_inline_timeout',
                        detailIssue: zhaopinIdentityMatches(cardJob, observed) ? 'inline_detail_timeout' : 'detail_identity_mismatch',
                        observedTitle: observed.title,
                        observedCompany: observed.company,
                        observedDetailLength: observed.detail.length,
                        cardStructure: Array.from(card.children).slice(0, 12).map(elementSignature),
                    };
                };
                const waitFor51JobDetailResponse = async (request, open) => {
                    let listener;
                    let timeout;
                    let accept;
                    const reply = new Promise(resolve => { accept = resolve; });
                    try {
                        listener = GM_addValueChangeListener(DETAIL_RESPONSE_KEY, (_key, _oldValue, value) => {
                            if (value?.requestId === request.id && job51IdFromUrl(value.url) === request.externalId) {
                                accept(value);
                            }
                        });
                        timeout = setTimeout(() => accept(null), 22000);
                        open();
                        return await reply;
                    } finally {
                        clearTimeout(timeout);
                        if (listener != null) GM_removeValueChangeListener(listener);
                    }
                };
                const fetchDetail = async (cardJob, card) => {
                    if (platform === 'zhaopin') {
                        if (card?.matches?.('.job-card') && !card.closest('a[href]')) return fetchInlineZhaopinDetail(cardJob, card);
                        if (!cardJob.url || zhaopinIdFromUrl(cardJob.url) !== cardJob.externalId) {
                            return {...cardJob, detailIssue: 'detail_url_invalid'};
                        }
                    }
                    if (!cardJob.url || cardJob.externalCampusUrl) return cardJob;
                    if (platform === 'job51' && job51IdFromUrl(cardJob.url) !== cardJob.externalId) return cardJob;
                    const request = {
                        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                        platform,
                        externalId: cardJob.externalId,
                        url: cardJob.url,
                        title: cardJob.title,
                        company: cardJob.company,
                        createdAt: Date.now(),
                    };
                    await gmDelete(DETAIL_RESPONSE_KEY);
                    await gmSet(DETAIL_REQUEST_KEY, request);
                    const detailUrl = `${cardJob.url}#goodjobs-detail=${request.id}`;
                    let detailTab;
                    const open = () => { detailTab = GM_openInTab(detailUrl, {active: false, insert: true, setParent: true}); };
                    try {
                        let response;
                        if (platform === 'job51') {
                            response = await waitFor51JobDetailResponse(request, open);
                            await waitIfPaused();
                        } else {
                            open();
                            const started = Date.now();
                            while (true) {
                                await waitIfPaused();
                                const candidate = await gmGet(DETAIL_RESPONSE_KEY);
                                if (candidate?.requestId === request.id && candidate.platform === platform
                                    && candidate.externalId === request.externalId && zhaopinDetailUrl(candidate.url) === request.url) {
                                    response = candidate;
                                    break;
                                }
                                if (Date.now() - started >= 22000) break;
                                await sleep(400);
                            }
                        }
                        if (!response) {
                            return {...cardJob, detailSource: 'job_card_timeout', detailIssue: 'detail_no_response'};
                        }
                        if (platform === 'zhaopin') {
                            if (response.detailIssue) return {...cardJob, detailIssue: response.detailIssue};
                            if (!zhaopinIdentityMatches(cardJob, response)) return {...cardJob, detailIssue: 'detail_identity_mismatch'};
                            if (clean(response.detail).length < 40) return {...cardJob, detailIssue: 'detail_body_missing'};
                        }
                        return {
                            ...cardJob,
                            ...response,
                            url: platform === 'job51' ? cardJob.url : response.url,
                            externalId: cardJob.externalId,
                            // 前程无忧详情页顶部存在“APP下载”等通用标题，卡片岗位名更可靠。
                            title: platform === 'job51' ? cardJob.title : response.title || cardJob.title,
                            company: response.company || cardJob.company,
                            salary: response.salary || cardJob.salary,
                            detail: response.detail || cardJob.detail,
                        };
                    } finally {
                        if (detailTab?.close) detailTab.close();
                        if ((await gmGet(DETAIL_REQUEST_KEY))?.id === request.id) {
                            await gmDelete(DETAIL_REQUEST_KEY);
                            await gmDelete(DETAIL_RESPONSE_KEY);
                        }
                    }
                };
                const visibleElements = selectors => selectors.flatMap(selector => (
                    Array.from(document.querySelectorAll(selector)).filter(visible)
                ));
                const findActionByText = (pattern, root = document) => Array.from(root.querySelectorAll('button,a,[role="button"]'))
                    .find(element => visible(element) && pattern.test(clean(element.innerText || element.textContent)));
                // 结果不明时保留本次尝试的去重记录，避免下一轮再次点击。
                const unconfirmedApplication = reason => ({success: false, unconfirmed: true, reason});
                const uncertainReceipt = text => {
                    const compact = text.replace(/\s/g, '');
                    return /失败|已取消|未能?成功|不成功|已下线|已关闭|已过期/.test(compact)
                        || /(?:未能?|没有|是否)(?:已经?)?(?:成功)?(?:投递|申请)/.test(compact)
                        || /(?:投递|申请)(?:成功)?了?[吗么嘛?？]/.test(compact);
                };
                // 按回执开头匹配，避免把帮助文字或“没有投递成功”中的片段当作回执。
                const applicationReceipt = text => !uncertainReceipt(text)
                    && /^(?:恭喜[您你]?[，,！! ]*)?(?:[您你]的?)?(?:简历)?(?:已?(?:投递|申请)成功|已?成功(?:投递|申请)|已投递|已申请)(?:$|[，,。！!：:\s])/.test(text);
                const needsApplicationInput = text => /(?:选择|完善|补充|填写|上传|切换).{0,10}(?:简历|信息|资料|附件|地区)|验证码|邀请码/.test(text);
                const noticeSnapshot = nodes => new Map(nodes.map(node => [node, clean(node.innerText || node.textContent)]));
                const changedNotices = (nodes, previous) => Array.from(noticeSnapshot(nodes))
                    .filter(([node, text]) => text && previous.get(node) !== text)
                    .map(([, text]) => text);
                const zhaopinButtonReady = button => !!button && visible(button) && !button.disabled
                    && !button.closest('[disabled],[aria-disabled="true"],.disabled,.job-card,.joblist-box__item')
                    && !button.querySelector('button,[role="button"]');
                const findZhaopinContactAction = () => visibleElements([
                    '.job-detail-summary__prechat button', '.job-detail-summary__prechat',
                    '.job-detail-chat__btn', '.job-detail-summary button',
                ]).find(button => zhaopinButtonReady(button)
                    && /^(立即投递|投递职位|申请职位|立即申请)$/.test(clean(button.innerText || button.textContent)));
                const zhaopinJobStillSelected = job => {
                    if (job.detailSource !== 'inline_detail_panel' || !job.url || zhaopinIdFromUrl(job.url) !== job.externalId) return false;
                    const current = readZhaopinPanel();
                    const client = current.company.replace(/^客户公司[：:]\s*/, '');
                    const sameCompany = job.clientCompany ? job.clientCompany === client : zhaopinNameMatches(job.company, current.company);
                    return sameCompany && zhaopinIdentityMatches(job, current) && job.detail === current.detail;
                };
                const zhaopinDialog = () => visibleElements([
                    '.a-job-apply-error-message-panel', '.a-job-apply-block-panel', '.a-job-apply-workflow',
                    '.a-job-apply-resume-selection-panel', '.a-job-apply-invite-code-panel',
                    '.a-dialog', '.ivu-modal', '[role="dialog"]', '.deliver-greeting-modal',
                ]).find(element => clean(element.innerText || element.textContent)) || null;
                const zhaopinAuthExpired = text => /凭证失效|登录(?:已)?失效|登录过期|请(?:先|重新)登录/.test(text);
                const zhaopinLoginRequired = () => ({
                    success: false, authExpired: true, retrySafe: true, reason: '智联登录已失效，请重新登录后再开始',
                });
                const zhaopinNotifications = () => visibleElements([
                    '.a-toast__content', '.ivu-message-notice-content', '[role="alert"]', '.deliver-greeting-modal',
                ]);
                const zhaopinApplicationResult = async (job, button, priorNotices) => {
                    const deadline = Date.now() + 15000;
                    while (Date.now() < deadline) {
                        const dialog = zhaopinDialog();
                        const dialogText = clean(dialog?.innerText || dialog?.textContent);
                        if (zhaopinAuthExpired(dialogText)) return zhaopinLoginRequired();
                        // 只认本次投递后的新回执。出现聊天输入框、地区选择框均不能说明已投递。
                        const notices = changedNotices(zhaopinNotifications(), priorNotices);
                        if (notices.some(zhaopinAuthExpired)) return zhaopinLoginRequired();
                        const status = clean(button.innerText || button.textContent);
                        // 否定或询问优先于按钮变化，例如“未投递成功”也包含文字“投递成功”。
                        if ([dialogText, status, ...notices].some(uncertainReceipt)) {
                            return unconfirmedApplication('智联未确认投递成功，请在投递记录中核对，避免重复申请');
                        }
                        if ((dialog && !applicationReceipt(dialogText)) || [dialogText, ...notices].some(needsApplicationInput)) {
                            return unconfirmedApplication('智联需要确认或补充信息，请在当前页面手动核对投递状态');
                        }
                        if ((notices.some(applicationReceipt) || applicationReceipt(dialogText)) && zhaopinJobStillSelected(job)) {
                            return {success: true, mode: 'application_submitted', detail: '智联已显示投递成功'};
                        }
                        if (/^(已投递|投递成功|已申请|申请成功)$/.test(status) && button.isConnected !== false && zhaopinJobStillSelected(job)) {
                            return {success: true, detail: status, mode: 'application_submitted'};
                        }
                        await sleep(300);
                    }
                    return unconfirmedApplication('没有收到智联投递回执，请在投递记录中核对，避免重复申请');
                };
                const executeZhaopinApplication = async (job, decision, plan) => {
                    const skip = reason => ({success: false, safeSkip: true, retrySafe: true, reason});
                    if (decision.autoSend !== true || plan?.allowExecute !== true || plan.plannedActions?.[0]?.type !== 'apply_and_contact') {
                        return {success: false, reason: '本地控制台已禁止投递，请检查当前任务设置'};
                    }
                    if (!zhaopinJobStillSelected(job)) return skip('无法确认当前详情与评分岗位一致，本次未投递');
                    const actionButton = findZhaopinContactAction();
                    if (!actionButton) return skip('当前岗位没有可用的“立即投递”按钮，未发起额外沟通');
                    const actionLabel = clean(actionButton.innerText || actionButton.textContent);
                    const dialog = zhaopinDialog();
                    if (dialog) {
                        if (zhaopinAuthExpired(clean(dialog.innerText || dialog.textContent))) return zhaopinLoginRequired();
                        return {success: false, retrySafe: true, reason: '请先处理智联页面上的弹窗，本次未投递'};
                    }
                    // 智联在投递时自行发送平台简历和招呼。只点击一次投递，绝不在聊天框追发消息。
                    await rememberLiveAttempt(job, decision, actionLabel);
                    const state = await readState();
                    if (!state.active || (state.ownerId && state.ownerId !== INSTANCE_ID)) throw new Error('运行已由新页面接管');
                    if (state.paused) return skip('任务暂停，本次未投递');
                    if (!zhaopinSearchMatches(state.currentKeyword) || !zhaopinJobStillSelected(job) || findZhaopinContactAction() !== actionButton
                        || clean(actionButton.innerText || actionButton.textContent) !== actionLabel || zhaopinDialog()) {
                        return skip('页面已变化，本次未投递');
                    }
                    const priorNotices = noticeSnapshot(zhaopinNotifications());
                    const logged = logAction({action: 'zhaopin_contact_clicking', decisionId: decision.decisionId, company: job.company, title: job.title, actionLabel});
                    actionButton.click();
                    const result = await zhaopinApplicationResult(job, actionButton, priorNotices);
                    await logged;
                    return result;
                };

                const find51JobApplyButton = card => Array.from(card?.querySelectorAll?.('button,a,[role="button"]') || [])
                    .find(element => visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true'
                        && /^(投递|立即投递|投递简历|申请职位|立即申请)$/.test(clean(element.innerText || element.textContent))) || null;
                const find51JobAppliedText = card => Array.from(card?.querySelectorAll?.('button,a,[role="button"],span') || [])
                    .filter(visible)
                    .map(element => clean(element.innerText || element.textContent))
                    .find(text => /^(已投递|已申请|已投简历)$/.test(text)) || '';
                const job51Notices = () => visibleElements([
                    '.el-message', '.el-notification', '.el-message-box', '.el-dialog',
                    '[class*="toast"]', '[role="alert"]',
                ]);
                const find51JobDialog = () => visibleElements([
                    '.el-dialog', '.el-message-box', '[role="dialog"]', '[class*="dialog"]', '[class*="modal"]',
                ]).find(element => /投递|申请|简历|登录|凭证|验证码|安全验证|应届生|网申/.test(clean(element.innerText || element.textContent))) || null;
                const click51JobAction = async (button, card, ignoredDialog = null) => {
                    const previousNotices = noticeSnapshot(job51Notices());
                    button.click();
                    const deadline = Date.now() + 15000;
                    while (Date.now() < deadline) {
                        const dialog = find51JobDialog();
                        if (dialog && dialog !== ignoredDialog && !ignoredDialog?.contains?.(dialog)) {
                            return {type: 'dialog', element: dialog};
                        }
                        const notices = changedNotices(job51Notices(), previousNotices);
                        if (notices.some(text => uncertainReceipt(text) || needsApplicationInput(text))) {
                            return {type: 'unknown', detail: '前程无忧未确认投递成功，请在投递记录中核对'};
                        }
                        const successText = find51JobAppliedText(card) || notices.find(applicationReceipt);
                        if (successText) return {type: 'success', detail: successText};
                        await sleep(300);
                    }
                    return {type: 'unknown', detail: '点击投递后未识别到“已申请”、成功提示或确认弹窗'};
                };
                const matches51JobApplication = request => Boolean(request?.id && detailMatchesRequest(request)
                    && location.hash === `#goodjobs-apply=${request.id}`);
                const APPLICATION_CLAIM_KEY = APPLICATION_REQUEST_KEY + ':claimed';
                const pending51JobApplication = request => GM_getValue(APPLICATION_REQUEST_KEY, null)?.id === request.id
                    && GM_getValue(APPLICATION_RESPONSE_KEY, null)?.requestId !== request.id;
                const owns51JobApplication = request => {
                    const claim = GM_getValue(APPLICATION_CLAIM_KEY, null);
                    return claim?.requestId === request.id && claim.instanceId === INSTANCE_ID && pending51JobApplication(request);
                };
                const canApply51Job = async request => {
                    const config = await requestLocal('/client-config');
                    if (config.executionMode !== 'live' || config.deliveryMode !== 'auto' || config.platforms?.job51?.enabled !== true) return false;
                    const state = await readState();
                    if (!state.active || state.paused || state.ownerId !== (request?.ownerId || INSTANCE_ID)
                        || !state.strategyRevision || state.strategyRevision !== config.strategyRevision) return false;
                    if (!request) return true;
                    return owns51JobApplication(request) && matches51JobApplication(request);
                };
                const stopped51JobApplication = () => ({
                    success: false, retrySafe: true, reason: '任务、运行模式或岗位已变化，已停止投递，请重新开始。',
                });
                const complete51JobApplicationDialog = async (dialog, card, autoMode, request = null) => {
                    const dialogText = clean(dialog.innerText || dialog.textContent).slice(0, 800);
                    // 校招站可能要求独立登录，且主站没有提供能核对目标职位的回执。
                    if (/应届生|校园招聘|校招|网申/.test(dialogText)) {
                        return {
                            success: false,
                            retrySafe: true,
                            campusRedirect: true,
                            reason: '检测到应届生/校园网申流程，请手动登录校招平台、核对岗位并申请。主站未投递。',
                        };
                    }
                    if (/凭证失效|登录|验证码|安全验证|身份验证/.test(dialogText)) {
                        return {success: false, authExpired: true, retrySafe: true, reason: '请先在前程无忧完成登录或验证，再重新开始。'};
                    }
                    if (uncertainReceipt(dialogText) || needsApplicationInput(dialogText)) {
                        return unconfirmedApplication('网站未确认投递成功，请手动查看岗位状态');
                    }
                    if (applicationReceipt(dialogText)) {
                        return {success: true, detail: dialogText, mode: 'application_submitted'};
                    }
                    if (/成功|是否已|[吗么嘛][?？]/.test(dialogText)) {
                        return unconfirmedApplication('弹窗未明确确认本次投递，请手动核对');
                    }
                    if (/上传|添加附件|选择本地文件/.test(dialogText)) {
                        return {success: false, reason: `投递弹窗要求上传本地文件，脚本不会自动选择文件：${dialogText}`};
                    }
                    if (!/投递|申请|简历/.test(dialogText)) {
                        return {success: false, reason: `弹窗用途不明确，已停止：${dialogText}`};
                    }
                    const confirmButton = findActionByText(/^(确认|确定|立即投递|确认投递|投递|申请|立即申请|使用该简历投递|继续投递|继续)$/, dialog);
                    if (!confirmButton) return {success: false, reason: `出现投递弹窗但没有识别到确认按钮：${dialogText}`};
                    if (!autoMode && !window.confirm(`前程无忧即将确认投递：\n\n${dialogText}\n\n是否点击“${clean(confirmButton.innerText)}”？`)) {
                        return {success: false, cancelled: true, retrySafe: true, reason: '用户取消确认投递'};
                    }
                    if (!await canApply51Job(request) || !confirmButton.isConnected || !visible(confirmButton)
                        || clean(dialog.innerText || dialog.textContent).slice(0, 800) !== dialogText) return stopped51JobApplication();
                    const outcome = await click51JobAction(confirmButton, card, dialog);
                    return outcome.type === 'success'
                        ? {success: true, detail: outcome.detail, mode: 'application_submitted'}
                        : unconfirmedApplication(outcome.detail || '确认后未识别到投递成功状态');
                };
                const run51JobApplicationWorker = async () => {
                    if (platform !== 'job51') return false;
                    const request = await gmGet(APPLICATION_REQUEST_KEY);
                    if (!matches51JobApplication(request)) return false;
                    const consume = async () => {
                        // 先占用一次性请求，详情页刷新或回执尚在路上时都不允许再次点击。
                        if (!pending51JobApplication(request) || GM_getValue(APPLICATION_CLAIM_KEY, null)?.requestId === request.id) return true;
                        await gmSet(APPLICATION_CLAIM_KEY, {requestId: request.id, instanceId: INSTANCE_ID});
                        if (owns51JobApplication(request)) await apply51JobInWorker(request);
                        return true;
                    };
                    const locks = window.navigator?.locks;
                    return locks?.request
                        ? locks.request(`goodJobs:51job:${request.id}`, {ifAvailable: true}, lock => lock ? consume() : true)
                        : consume();
                };
                const apply51JobInWorker = async request => {
                    const detail = await read51JobDetail(request);
                    // 只允许在目标岗位标题区域查找按钮，排除推荐岗位和页脚。
                    const root = firstElement(document, ['.tHeader', '.job-detail-header', '.job-detail-summary', '.job-header'], true);
                    let result;
                    const alreadyApplied = find51JobAppliedText(root);
                    if (!hasFull51JobDetail(detail) || normalizeIdentity(detail.title) !== normalizeIdentity(request.title)) {
                        result = {success: false, retrySafe: true, authExpired: detail.detailIssue === 'detail_access_blocked',
                            reason: '无法核对详情页职位或需要登录验证，未投递'};
                    } else if (alreadyApplied) {
                        result = {
                            success: false,
                            safeSkip: true,
                            alreadyApplied: true,
                            reason: `详情页显示“${alreadyApplied}”，无需重复投递`,
                            mode: 'application_already_done',
                        };
                    } else {
                        const button = find51JobApplyButton(root);
                        if (!button) {
                            result = {success: false, safeSkip: true, retrySafe: true, reason: '详情页没有找到可用的“投递”按钮'};
                        } else if (!await canApply51Job(request) || !button.isConnected || find51JobDialog()
                            || find51JobApplyButton(root) !== button) {
                            result = stopped51JobApplication();
                        } else {
                            button.scrollIntoView({block: 'center'});
                            const outcome = await click51JobAction(button, root);
                            if (outcome.type === 'dialog') {
                                result = await complete51JobApplicationDialog(outcome.element, root, true, request);
                            } else if (outcome.type === 'success') {
                                result = {success: true, detail: outcome.detail, mode: 'application_submitted'};
                            } else {
                                result = unconfirmedApplication(outcome.detail || '详情页点击后未识别到投递结果');
                            }
                        }
                    }
                    if (!owns51JobApplication(request)) return;
                    await gmSet(APPLICATION_RESPONSE_KEY, {
                        requestId: request.id,
                        ...result,
                        completedAt: new Date().toISOString(),
                    });
                };
                const execute51JobApplicationInDetailTab = async job => {
                    const request = {
                        id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
                        ownerId: INSTANCE_ID,
                        platform,
                        externalId: job.externalId,
                        url: job.url,
                        title: job.title,
                        company: job.company,
                        createdAt: Date.now(),
                    };
                    await gmDelete(APPLICATION_RESPONSE_KEY);
                    await gmSet(APPLICATION_REQUEST_KEY, request);
                    let applicationTab;
                    const started = Date.now();
                    try {
                        applicationTab = GM_openInTab(`${job.url}#goodjobs-apply=${request.id}`, {active: false, insert: true, setParent: true});
                        while (Date.now() - started < 35000) {
                            await waitIfPaused();
                            const response = await gmGet(APPLICATION_RESPONSE_KEY);
                            if (response?.requestId === request.id) return response;
                            await sleep(400);
                        }
                        return unconfirmedApplication('岗位详情页投递执行超时，未确认是否成功');
                    } finally {
                        if (applicationTab?.close) applicationTab.close();
                        if ((await gmGet(APPLICATION_REQUEST_KEY))?.id === request.id) {
                            await gmDelete(APPLICATION_REQUEST_KEY);
                            await gmDelete(APPLICATION_RESPONSE_KEY);
                            if (GM_getValue(APPLICATION_CLAIM_KEY, null)?.requestId === request.id) await gmDelete(APPLICATION_CLAIM_KEY);
                        }
                    }
                };
                const matches51JobCard = (card, job) => {
                    if (!card?.isConnected) return false;
                    const title = firstText(card, definition.title);
                    const company = normalizeCompany(firstText(card, definition.company));
                    const salary = firstSalary(card, definition.salary) || validSalaryText(card.innerText || card.textContent);
                    const identity = read51JobCardIdentity(card, title, company, salary);
                    return !identity.conflict && !is51JobCampusUrl(identity.target)
                        && !!identity.id && identity.id === job.externalId
                        && normalizeIdentity(title) === normalizeIdentity(job.title)
                        && (!company || normalizeIdentity(company) === normalizeIdentity(job.company))
                        && (!salary || !job.salary || salary === job.salary);
                };
                const execute51JobApplication = async (job, decision, autoMode = false, sourceCard = null) => {
                    if (job.externalCampusUrl) {
                        return {
                            success: false,
                            safeSkip: true,
                            retrySafe: true,
                            reason: '该岗位详情属于校招/应届生子平台，请手动登录、核对岗位并申请',
                        };
                    }
                    if (!hasFull51JobDetail(job) || !/^\d+$/.test(job.externalId)
                        || (job.url && job51IdFromUrl(job.url) !== job.externalId)) return stopped51JobApplication();
                    // 无链接的卡片可能被列表复用于另一同名岗位。只有仍能核对 ID 的卡片可以直接投递。
                    const card = matches51JobCard(sourceCard, job) ? sourceCard : null;
                    if (card) {
                        card.scrollIntoView({block: 'center'});
                        await sleep(180);
                        const alreadyApplied = find51JobAppliedText(card);
                        if (alreadyApplied) {
                            return {success: false, safeSkip: true, alreadyApplied: true, reason: `页面显示“${alreadyApplied}”，无需重复投递`, mode: 'application_already_done'};
                        }
                    }
                    const button = card ? find51JobApplyButton(card) : null;
                    if (!button && !job.url) return {success: false, safeSkip: true, retrySafe: true, reason: '没有定位到岗位卡片，也没有可用的岗位详情地址'};
                    const actionLabel = button ? clean(button.innerText || button.textContent) : '详情页投递';
                    if (!autoMode && !window.confirm(
                        `即将进行一次前程无忧真实投递：\n\n岗位：${job.title}\n公司：${job.company}\n匹配度：${decision.score}\n按钮：${actionLabel}\n\n是否继续？`
                    )) return {success: false, cancelled: true, retrySafe: true, reason: '用户取消投递'};
                    if (find51JobDialog()) return {success: false, retrySafe: true, reason: '请先处理前程无忧页面上的弹窗，本次未投递'};
                    await logAction({
                        action: 'job51_application_clicking', decisionId: decision.decisionId,
                        company: job.company, title: job.title, externalId: job.externalId, actionLabel,
                    });
                    await rememberLiveAttempt(job, decision, actionLabel);
                    await waitIfPaused();
                    if (!button) {
                        await addLog(`从已核对岗位编号的详情页投递：[${job.company}] ${job.title}`);
                        return execute51JobApplicationInDetailTab(job);
                    }
                    if (!await canApply51Job() || !matches51JobCard(card, job) || find51JobDialog()
                        || find51JobApplyButton(card) !== button) return stopped51JobApplication();
                    const outcome = await click51JobAction(button, card);
                    if (outcome.type === 'dialog') return complete51JobApplicationDialog(outcome.element, card, autoMode);
                    if (outcome.type === 'success') {
                        return {success: true, detail: outcome.detail, mode: 'application_submitted'};
                    }
                    return unconfirmedApplication(outcome.detail);
                };
                const show51JobCampusNotice = () => {
                    // 不读取旧版留下的校招任务。任意应届生标签页都不能代替原岗位申请。
                    const notice = document.createElement('div');
                    notice.setAttribute('role', 'status');
                    notice.style.cssText = 'position:fixed;bottom:16px;left:16px;max-width:min(340px,85vw);padding:12px 16px;z-index:2147483647;background:#183345;color:white;border-radius:10px;font:14px/1.6 sans-serif';
                    notice.textContent = 'goodJobs · 校招岗位请在本站手动登录、核对岗位并申请。这里不会自动投递。';
                    const dismiss = document.createElement('button');
                    dismiss.type = 'button';
                    dismiss.textContent = '知道了';
                    dismiss.style.cssText = 'margin-left:8px;border:0;background:transparent;color:white;text-decoration:underline;cursor:pointer';
                    dismiss.addEventListener('click', () => notice.remove());
                    notice.append(dismiss);
                    (document.body || document.documentElement).appendChild(notice);
                };

                const finishRun = async (state, message, config) => {
                    const done = {...state, active: false, paused: false, phase: 'done', finishedAt: Date.now()};
                    await saveState(done);
                    setRunButton(done);
                    await addLog(message);
                    await addLog(config?.executionMode === 'test'
                        ? '发送安全锁：未发送任何消息或简历'
                        : Number(state.liveSent || 0) > 0
                            ? `本次已确认投递 ${state.liveSent} 个岗位`
                            : '本次正式扫描没有已确认的投递');
                };
                const recordLiveAttemptResult = async result => {
                    if (result.retrySafe) {
                        await forgetLiveAttempt({company: result.company, title: result.title});
                    }
                    const isJob51 = platform === 'job51';
                    const action = isJob51
                        ? result.campusRedirect ? 'job51_campus_redirect_skipped'
                            : result.alreadyApplied ? 'job51_already_applied'
                            : result.success ? 'job51_application_sent'
                            : result.retrySafe ? 'job51_application_not_sent'
                                : result.cancelled ? 'job51_application_cancelled' : 'job51_application_failed'
                        : result.success
                            ? /^application_/.test(result.mode || '') ? 'zhaopin_application_sent' : 'zhaopin_greeting_sent'
                            : result.retrySafe ? 'zhaopin_contact_not_sent'
                                : result.cancelled ? 'zhaopin_greeting_cancelled' : 'zhaopin_greeting_failed';
                    await logAction({
                        action: result.unconfirmed ? 'application_unconfirmed' : action,
                        decisionId: result.decisionId,
                        company: result.company,
                        title: result.title,
                        score: result.score,
                        detail: result.detail || null,
                        reason: result.reason || null,
                        mode: result.mode || null,
                    });
                };
                const finishLiveAttempt = async (state, result) => {
                    await recordLiveAttemptResult(result);
                    const stopped = {
                        ...state,
                        active: false,
                        paused: false,
                        phase: result.success ? 'live_action_done' : result.authExpired ? 'login_required' : 'live_action_stopped',
                        finishedAt: Date.now(),
                    };
                    await saveState(stopped);
                    setRunButton(stopped);
                    if (result.success) {
                        await addLog(`${/^application_/.test(result.mode || '') ? '在线简历已投递' : '真实沟通已执行'}：${result.detail || '页面已显示成功状态'}`);
                    } else if (result.unconfirmed) {
                        await addLog(`投递结果待核对：${result.reason}`);
                    } else if (result.authExpired) {
                        await addLog(`${definition.name}登录已失效：本次确认未发送，请重新登录后再开始`);
                    } else if (result.cancelled) {
                        await addLog(`本次真实操作已取消：${result.reason}`);
                    } else if (result.campusRedirect) {
                        await addLog(`检测到校招网申：主站未完成投递，请在应届生平台手动申请；本次未占用七天去重`);
                    } else {
                        await addLog(`本次真实操作未完成：${result.reason}`);
                    }
                    await addLog('单岗位安全限制：程序已自动停止，不会继续处理其他岗位');
                };
                const verify51JobSearchPage = state => {
                    if (platform !== 'job51') return;
                    const pageUrl = new URL(location.href);
                    const pageKeyword = clean(pageUrl.searchParams.get('keyword'));
                    const expectedKeyword = clean(state.currentKeyword);
                    const correctPath = pageUrl.hostname === 'we.51job.com' && pageUrl.pathname === '/pc/search';
                    const correctKeyword = normalizeIdentity(pageKeyword) === normalizeIdentity(expectedKeyword);
                    if (!correctPath || !correctKeyword) {
                        throw new Error(
                            `当前页面未进入目标搜索结果页（地址：${pageUrl.hostname}${pageUrl.pathname || '/'}，`
                            + `页面关键词：${pageKeyword || '无'}，目标关键词：${expectedKeyword || '无'}），`
                            + '已停止以避免扫描首页或上一轮推荐岗位',
                        );
                    }
                };
                const verifySearchPage = state => {
                    if (platform === 'zhaopin') verifyZhaopinSearchPage(state);
                    else verify51JobSearchPage(state);
                };
                const canScoreDetail = job => {
                    if (job.detailIssue) return false;
                    if (platform === 'job51') return /^\d+$/.test(job.externalId) && hasFull51JobDetail(job);
                    return platform === 'zhaopin' && ['detail_page', 'inline_detail_panel'].includes(job.detailSource)
                        && clean(job.detail).length >= 40;
                };
                const detailIssues = {
                    detail_access_blocked: '网站要求登录或验证', detail_body_missing: '没有读到职位描述',
                    detail_page_loading: '详情页未加载完成', detail_no_response: '详情页没有返回结果',
                    detail_identity_mismatch: '职位详情与卡片不一致', detail_url_invalid: '职位链接无效',
                    inline_detail_timeout: '右侧详情加载超时', external_campus_summary: '校招岗位请手动登录应届生网站申请',
                    job_card: '没有找到对应的职位详情', missing: '没有找到对应的职位详情',
                };
                const confirmCurrentPlan = async (job, decision) => {
                    while (true) {
                        const before = await waitIfPaused();
                        verifySearchPage(before);
                        const pauses = pauseCount;
                        const plan = await requestLocal('/api/execution/plan', 'POST', {platform, job, decision});
                        if (plan.allowExecute !== true) throw new Error(plan.plannedActions?.[0]?.label || '发送条件已改变');
                        const after = await readState();
                        // 暂停期间可能关闭了自动发送，恢复后重新确认，旧结果不能生效。
                        if (after.paused || pauseCount !== pauses) continue;
                        if (!after.active || (after.ownerId && after.ownerId !== INSTANCE_ID)) throw new Error('运行已由新页面接管');
                        verifySearchPage(after);
                        return plan;
                    }
                };
                const processCurrentKeyword = async (config, state, keywords, maxJobs) => {
                    // 搜索可能打开/切换页面；先检查任务所有权，避免旧页面和新页面各输出一次倒计时。
                    state = await waitIfPaused();
                    verifySearchPage(state);
                    const filterWait = Number(config.frontend?.manualFilterWaitMs ?? MANUAL_FILTER_WAIT_MS);
                    const waitLeft = Math.max(0, filterWait - (Date.now() - Number(state.searchStartedAt || 0)));
                    if (waitLeft > 0) {
                        await addLog(`请在 ${(waitLeft / 1000).toFixed(0)} 秒内手动选择地区、薪资等筛选条件`);
                        const deadline = Date.now() + waitLeft;
                        while (Date.now() < deadline) {
                            await waitIfPaused();
                            await sleep(Math.min(400, deadline - Date.now()));
                        }
                    }
                    await waitIfPaused();
                    verifySearchPage(state);
                    await addLog(`开始筛选「${state.currentKeyword}」`);
                    let apiJobs = [];
                    if (platform === 'job51') {
                        try {
                            apiJobs = await fetch51JobSearchApi(state.currentKeyword, maxJobs, Number(state.pageAdvanceCount || 0) + 1);
                            if (apiJobs.length) {
                                await addLog(`前程无忧搜索接口已返回 ${apiJobs.length} 个岗位，按真实岗位 ID 补充 JD`);
                                await logAction({
                                    action: 'job51_search_api_succeeded',
                                    keyword: state.currentKeyword,
                                    count: apiJobs.length,
                                    fullDetailCount: apiJobs.filter(job => job.detailSource === 'search_api').length,
                                });
                            }
                        } catch (error) {
                            await logAction({action: 'job51_search_api_failed', keyword: state.currentKeyword, reason: error.message});
                            if (error.accessBlocked) throw error;
                            await addLog('搜索接口暂不可用，改从岗位详情页读取');
                        }
                    }
                    // 前程无忧真实投递必须以当前页面的 DOM 卡片为准；搜索接口只补充完整 JD。
                    // 这样评分通过后可以直接点击同一张卡片的投递按钮，不依赖接口结果顺序。
                    const cards = await loadCards(Math.min(maxJobs, 100));
                    if (!cards.length) {
                        await logAction({action: 'platform_dom_diagnostics', diagnostics: collectListDiagnostics()});
                        await logAction({action: 'platform_structure_diagnostics', diagnostics: collectStructureDiagnostics()});
                        await addLog(`页面诊断：${pageDiagnostics()}`);
                        throw new Error('没有识别到岗位列表；请确认已经登录，且当前页面确实显示了岗位卡片');
                    }
                    await addLog(platform === 'zhaopin' && Number(state.keywordIndex || 0) > 0
                        ? `岗位列表已识别 ${cards.length} 条（可能包含前轮保留卡片，处理时自动去重）`
                        : `岗位列表已识别 ${cards.length} 条`);
                    let current = await readState();
                    const job51Details = new Map(Object.entries(current.job51Details || {}));
                    let job51CacheChanged = false;
                    const keywordSeenKey = String(Number(current.keywordIndex || 0));
                    const seenByKeyword = current.seenByKeyword && typeof current.seenByKeyword === 'object'
                        ? current.seenByKeyword
                        : {};
                    // 每个搜索词单独去重，保证“每词查看 10 个”确实能分别达到 10 个。
                    // 真正发送时仍由七天去重和真实点击记录阻止跨关键词重复联系。
                    const seen = new Set(Array.isArray(seenByKeyword[keywordSeenKey]) ? seenByKeyword[keywordSeenKey] : []);
                    const withCurrentKeywordSeen = value => ({
                        ...value,
                        seenByKeyword: {
                            ...(value.seenByKeyword || {}),
                            [keywordSeenKey]: Array.from(seen).slice(-1000),
                        },
                    });
                    let roundProcessed = 0;
                    let resolvedJob51Ids = 0;
                    let scoredJob51Count = 0;
                    for (const [index, card] of cards.entries()) {
                        current = await waitIfPaused();
                        if (keywordRemaining(current, maxJobs) <= 0) break;
                        verifySearchPage(current);
                        let cardJob = await extractCard(card, index);
                        if (platform === 'job51' && !cardJob.externalCampusUrl && apiJobs.length) {
                            const apiMatch = match51Job(cardJob, apiJobs);
                            if (apiMatch) {
                                cardJob = {
                                    ...cardJob,
                                    externalCampusUrl: apiMatch.externalCampusUrl || '',
                                    url: cardJob.url || apiMatch.url,
                                    company: cardJob.company || apiMatch.company,
                                    salary: cardJob.salary || apiMatch.salary,
                                    detail: apiMatch.detail || cardJob.detail,
                                    detailSource: apiMatch.detailSource || cardJob.detailSource,
                                    detailLength: apiMatch.detailLength || clean(cardJob.detail).length,
                                };
                            }
                        }
                        const hasJob51Id = platform === 'job51' && /^\d+$/.test(cardJob.externalId);
                        if (hasJob51Id && !hasFull51JobDetail(cardJob)) {
                            const cached = job51Details.get(cardJob.externalId);
                            if (cached) cardJob = {...cardJob, detail: cached, detailSource: 'detail_cache', detailLength: cached.length};
                        }
                        let key = cardJob.url || `${cardJob.title}|${cardJob.company}|${cardJob.salary}`;
                        if (platform === 'job51') {
                            key = hasJob51Id ? cardJob.externalId : `page:${state.pageAdvanceCount || 0}:card:${index}`;
                        }
                        if (!cardJob.title || seen.has(key)) continue;
                        seen.add(key);
                        if (hasJob51Id) resolvedJob51Ids += 1;
                        const progress = `${maxJobs - keywordRemaining(current, maxJobs) + 1}/${maxJobs}`;
                        const job = hasFull51JobDetail(cardJob)
                            ? cardJob
                            : await fetchDetail(cardJob, card);
                        if (hasJob51Id && hasFull51JobDetail(job) && job51Details.get(job.externalId) !== job.detail) {
                            job51Details.set(job.externalId, job.detail);
                            job51CacheChanged = true;
                        }
                        if (!canScoreDetail(job)) {
                            // 两个平台都不使用卡片摘要评分。
                            const issue = job.detailIssue || (job.detailSource === 'job_card_inline_timeout'
                                ? 'inline_detail_timeout' : job.detailSource);
                            await addLog(`${progress} ${job.title} · ${detailIssues[issue] || '信息不足'}，未评分、未投递`);
                            await logAction({
                                action: platform === 'job51' ? 'job51_insufficient_detail' : 'platform_job_detail_failed',
                                company: job.company || null,
                                title: job.title,
                                salary: job.salary,
                                externalId: job.externalId,
                                url: job.url || undefined,
                                reason: issue,
                                observedTitle: job.observedTitle || null,
                                observedCompany: job.observedCompany || null,
                                observedDetailLength: job.observedDetailLength ?? job.detailLength ?? 0,
                                detailReadyState: job.detailReadyState || null,
                                cardStructure: job.cardStructure || [],
                            });
                            roundProcessed += 1;
                            current = withCurrentKeywordSeen(recordKeywordView(current));
                            await saveState(current);
                            if (job.detailIssue === 'detail_access_blocked') {
                                await finishRun(current, `${definition.name}要求登录或验证，请完成后重新开始`, config);
                                return;
                            }
                            continue;
                        }
                        await waitIfPaused();
                        const decision = await requestLocal('/get-job-score', 'POST', job);
                        if (decision.strategyRevision !== config.strategyRevision) throw new Error('规则已更新，请重新开始');
                        if (platform === 'job51') scoredJob51Count += 1;
                        const plan = await requestLocal('/api/execution/plan', 'POST', {platform, job, decision});
                        if (config.executionMode === 'test' && plan.allowExecute) {
                            throw new Error('安全锁异常：测试执行器收到 allowExecute=true，已立即停止');
                        }
                        const planned = (plan.plannedActions || []).map(item => item.label || item.type).join('、') || '无';
                        await addLog(`${progress} ${job.title} · ${job.company || '公司未知'} · ${decision.score} 分 · ${planned}`);
                        await logAction({
                            action: config.executionMode === 'test' ? 'platform_test_planned' : 'platform_live_planned',
                            decisionId: decision.decisionId,
                            company: job.company || null,
                            clientCompany: job.clientCompany || null,
                            title: job.title,
                            salary: job.salary,
                            score: decision.score,
                            externalId: job.externalId,
                            url: job.url,
                            detailSource: job.detailSource,
                            detailLength: Number(job.detailLength || clean(job.detail).length),
                            plannedActions: plan.plannedActions,
                            blockedBy: plan.blockedBy,
                        });
                        roundProcessed += 1;
                        current = withCurrentKeywordSeen(recordKeywordView(current));
                        await saveState(current);
                        if (
                            config.executionMode === 'live'
                            && ['zhaopin', 'job51'].includes(platform)
                            && config.deliveryMode === 'auto' && decision.autoSend === true
                            && plan.allowExecute === true
                        ) {
                            const locallyAttempted = await hasLiveAttempt(job);
                            if (locallyAttempted && plan.contactRetrySafe) {
                                await forgetLiveAttempt(job);
                                await addLog(`岗位 [${job.title}] 上次因登录失效确认未发送，已允许重试`);
                            } else if (locallyAttempted) {
                                await addLog(platform === 'job51'
                                    ? `岗位 [${job.title}] 曾点击过真实投递按钮，为避免重复投递已跳过`
                                    : `岗位 [${job.title}] 曾点击过真实沟通按钮，为避免重复联系已跳过`);
                                await logAction({
                                    action: platform === 'job51' ? 'job51_duplicate_attempt_blocked' : 'zhaopin_duplicate_attempt_blocked',
                                    decisionId: decision.decisionId,
                                    company: job.company,
                                    title: job.title,
                                });
                                continue;
                            }
                            const latest = await confirmCurrentPlan(job, decision);
                            const autoMode = config.deliveryMode === 'auto';
                            const result = platform === 'job51'
                                ? await execute51JobApplication(job, decision, autoMode, card)
                                : await executeZhaopinApplication(job, decision, latest);
                            const completeResult = {
                                ...result,
                                decisionId: decision.decisionId,
                                company: job.company,
                                title: job.title,
                                score: decision.score,
                            };
                            if (autoMode && result.success) {
                                await recordLiveAttemptResult(completeResult);
                                current = {...current, liveSent: Number(current.liveSent || 0) + 1};
                                await saveState(current);
                                await addLog(`${/^application_/.test(result.mode || '') ? '自动投递成功' : '自动沟通成功'}：[${job.company}] ${job.title}｜${result.detail || '已完成真实操作'}`);
                                const nextDelay = 3500 + Math.floor(Math.random() * 3000);
                                await addLog(`将在 ${(nextDelay / 1000).toFixed(1)} 秒后继续，避免连续快速操作`);
                                await sleep(nextDelay);
                                continue;
                            }
                            if (autoMode && result.safeSkip) {
                                await recordLiveAttemptResult(completeResult);
                                await addLog(`已安全跳过：[${job.company}] ${job.title}｜${result.reason}`);
                                continue;
                            }
                            await finishLiveAttempt(current, completeResult);
                            return;
                        }
                    }
                    if (platform === 'job51') {
                        await addLog(`本页处理 ${roundProcessed} 个岗位，确认真实 ID ${resolvedJob51Ids} 个，完成评分 ${scoredJob51Count} 个，信息不足 ${roundProcessed - scoredJob51Count} 个`);
                    }
                    current = await waitIfPaused();
                    if (job51CacheChanged) {
                        current = {...current, job51Details: Object.fromEntries([...job51Details].slice(-100))};
                        await saveState(current);
                    }
                    if (keywordRemaining(current, maxJobs) > 0 && await advanceResultsPage(current)) return;
                    if (!roundProcessed && !Number(current.pageAdvanceCount || 0)) {
                        await logAction({action: 'platform_dom_diagnostics', diagnostics: collectListDiagnostics()});
                        await logAction({action: 'platform_structure_diagnostics', diagnostics: collectStructureDiagnostics()});
                        await addLog(`页面诊断：${pageDiagnostics()}`);
                        throw new Error('找到了疑似列表元素，但没有提取到有效岗位名称和链接');
                    }
                    const nextIndex = Number(current.keywordIndex || 0) + 1;
                    if (nextIndex >= keywords.length) {
                        await finishRun(current, `全部关键词${config.executionMode === 'test' ? '测试' : '正式扫描'}完成：已检查 ${current.totalProcessed || 0} 个岗位`, config);
                        return;
                    }
                    const next = {...current, phase: 'search', keywordIndex: nextIndex, pageAdvanceCount: 0};
                    await saveState(next);
                    await divider();
                    await addLog('当前关键词处理完成，准备切换下一个关键词');
                    await sleep(1200);
                    // 等当前一轮释放运行锁后，再进入下一关键词。
                    setTimeout(() => runEngine(), 0);
                };

                const runEngine = async () => {
                    if (running) return;
                    running = true;
                    try {
                        let state = await readState();
                        if (!state.active || state.paused) return;
                        if (state.ownerId && state.ownerId !== INSTANCE_ID) return;
                        const config = await requestLocal('/client-config');
                        if (config.strategyConfirmed === false) throw new Error('请先在本地控制台填写关键词并保存');
                        if (!config.strategyRevision) throw new Error('请更新并重启本地控制台');
                        if (state.strategyRevision && state.strategyRevision !== config.strategyRevision) {
                            throw new Error('规则已更新，请重新开始');
                        }
                        await syncLiveAttemptReset();
                        if (!['test', 'live'].includes(config.executionMode)) throw new Error('控制台运行模式无效');
                        if (config.executionMode === 'live' && !['zhaopin', 'job51'].includes(platform)) {
                            throw new Error('当前平台尚未开放真实操作，请切换回“测试模式”');
                        }
                        if (config.executionMode === 'live' && config.platforms?.[platform]?.enabled !== true) {
                            throw new Error(`${definition.name}未开启自动发送，请在控制台勾选该平台，或切换为只筛选`);
                        }
                        if (!state.modeAnnounced) {
                            await addLog(config.executionMode === 'test' ? '只筛选，不发送' : '自动发送，将投递符合条件的岗位');
                            state = {...state, modeAnnounced: true, strategyRevision: config.strategyRevision};
                            await saveState(state);
                        }
                        const configuredKeywords = Array.isArray(config.tags) ? config.tags.map(clean).filter(Boolean) : [];
                        const keywordMap = new Map();
                        for (const keyword of configuredKeywords) {
                            const identity = normalizeIdentity(keyword);
                            if (identity && !keywordMap.has(identity)) keywordMap.set(identity, keyword);
                        }
                        const keywords = Array.from(keywordMap.values());
                        if (!keywords.length) throw new Error('控制台没有配置搜索关键词');
                        if (!state.keywordsAnnounced) {
                            const mergedCount = configuredKeywords.length - keywords.length;
                            await addLog(`本次共 ${keywords.length} 轮有效搜索词${mergedCount ? `（已合并 ${mergedCount} 个仅空格或标点不同的重复词）` : ''}`);
                            state = {...state, keywordsAnnounced: true};
                            await saveState(state);
                        }
                        const configuredMax = Number(config.frontend?.maxJobsPerKeyword || 0);
                        const maxJobs = configuredMax > 0 ? configuredMax : DEFAULT_MAX_JOBS_PER_KEYWORD;
                        if (state.phase === 'search') {
                            const keyword = keywords[Math.min(Number(state.keywordIndex || 0), keywords.length - 1)];
                            await divider();
                            await addLog(`开始第 ${Number(state.keywordIndex || 0) + 1} 轮`);
                            state = await applySearch(keyword, state);
                        }
                        if (state.phase === 'collect') {
                            await processCurrentKeyword(config, state, keywords, maxJobs);
                        }
                    } catch (error) {
                        if (!['运行已停止', '运行已由新页面接管'].includes(error.message)) {
                            await addLog(`运行停止：${error.message}`);
                            await logAction({action: 'platform_test_failed', reason: error.message, url: location.href});
                        }
                        if (error.message === '运行已由新页面接管') return;
                        const state = await readState();
                        if (state.ownerId && state.ownerId !== INSTANCE_ID) return;
                        const stopped = {...state, active: false, paused: false, phase: 'failed', reason: error.message};
                        await saveState(stopped);
                        setRunButton(stopped);
                    } finally {
                        running = false;
                    }
                };

                const handleRunClick = async () => {
                    let state = await readState();
                    if (state.active && state.ownerId && state.ownerId !== INSTANCE_ID) {
                        if (!window.confirm('此平台已有任务。结束之前的任务，在当前页面重新开始？')) return;
                        state = {};
                    }
                    if (state.active && !state.paused) {
                        pauseCount += 1;
                        state = {...state, paused: true};
                        await gmSet(RUN_STATE_KEY + ':pause', {startedAt: state.startedAt, paused: true});
                        setRunButton(state);
                        await addLog('暂停中...');
                        return;
                    }
                    if (state.active && state.paused) {
                        state = {...state, paused: false};
                        await gmSet(RUN_STATE_KEY + ':pause', {startedAt: state.startedAt, paused: false});
                        setRunButton(state);
                        await addLog('继续运行');
                        await runEngine();
                        return;
                    }
                    state = {
                        active: true,
                        paused: false,
                        platform,
                        phase: 'search',
                        keywordIndex: 0,
                        totalProcessed: 0,
                        keywordProcessed: {},
                        pageAdvanceCount: 0,
                        liveSent: 0,
                        seenByKeyword: {},
                        ownerId: INSTANCE_ID,
                        startedAt: Date.now(),
                        modeAnnounced: false,
                        keywordsAnnounced: false,
                    };
                    await saveState(state, {takeOver: true});
                    setRunButton(state);
                    await addLog('--程序启动--');
                    await addLog(`平台：${definition.name}｜脚本版本：${SCRIPT_VERSION}｜${authState()}｜正在读取控制台运行模式`);
                    await runEngine();
                };

                (async () => {
                    if (platform === 'job51_campus') return show51JobCampusNotice();
                    if (await run51JobApplicationWorker()) return;
                    if (await runDetailWorker()) return;
                    if (location.hash.startsWith('#goodjobs-detail=')) return;
                    if (platform === 'job51' && location.hostname === 'jobs.51job.com') return;
                    ui = createPanel();
                    renderLogs(await gmGet(LOG_KEY, []));
                    ui.clearBtn.addEventListener('click', clearLogs);
                    ui.runBtn.addEventListener('click', handleRunClick);
                    let state = await readState();
                    // 只有脚本刚发起的同词结果页跳转可以续跑。手动打开主页或详情页不抢占任务。
                    let ownedState = {};
                    if (canContinueNavigation(state)) {
                        ownedState = {...state, pendingNavigation: false, navigationTarget: '', ownerId: INSTANCE_ID};
                        await saveState(ownedState, {takeOver: true});
                    } else if (state.active && navigationType() === 'reload') {
                        await addLog('检测到手动刷新，当前页面不会自动运行。点击“开始”可重新启动');
                    }
                    setRunButton(ownedState);
                    if (ownedState.active && !ownedState.paused) {
                        await addLog('页面已加载，继续当前任务');
                        await runEngine();
                    } else if (!ownedState.active && !(await gmGet(LOG_KEY, [])).length) {
                        await addLog(`${definition.name}：等待开始，运行模式以本地控制台设置为准`);
                    }
                })();
            })();
        }
    } catch (error) {
        const panel = document.createElement('div');
        panel.textContent = `goodJobs 统一脚本执行失败：${error?.message || error}`;
        panel.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:12px 16px;border-radius:8px;background:#7f1d1d;color:#fff;font:14px sans-serif';
        (document.body || document.documentElement).appendChild(panel);
    }
})();
