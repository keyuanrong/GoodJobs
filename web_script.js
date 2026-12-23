// ==UserScript==
// @name         GoodJobs
// @namespace    http://tampermonkey.net/
// @version      2026-12-22.1
// @description  GoodJobs · BOSS 直聘岗位筛选
// @match        https://www.zhipin.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=zhipin.com
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// ==/UserScript==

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
