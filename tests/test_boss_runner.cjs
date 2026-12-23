const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../web_script.js'), 'utf8');
const origin = 'https://www.zhipin.com';
const href = origin + '/job_detail/first.html';
const config = {
  strategyConfirmed: true, strategyRevision: 'rev1', tags: ['机器人'],
  executionMode: 'live', deliveryMode: 'auto', platforms: {boss: {enabled: true}},
  frontend: {
    maxJobsPerKeyword: 1, maxEmptyRounds: 1, manualFilterWaitMs: 0,
    preloadMaxRounds: 1, preloadScrollWaitMs: 0, detailTimeout: 500,
    thread: 0, jobHistoryExpireDays: 7, openChatViewAfterGreet: false,
  },
};
const decision = {
  score: 99, autoSend: true, executionMode: 'live', decisionMode: 'auto',
  strategyRevision: 'rev1', decisionId: 'decision-1',
};
const plan = {
  platform: 'boss', allowExecute: true, executionMode: 'live', deliveryMode: 'auto',
  plannedActions: [{type: 'send_greeting'}],
};
const screen = {executionMode: 'test', deliveryMode: 'screen_only', platforms: {boss: {enabled: false}}};

// Two independent browser contexts. Both the local API and the site are simulated.
function fixture() {
  const storage = new Map();
  const listeners = new Map();
  const messages = [];
  const actions = [];
  const requests = [];
  const sends = [];
  const localStorage = {
    getItem(key) { return storage.get(key) ?? null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
  };
  class BroadcastChannel {
    constructor(name) { this.name = name; }
    addEventListener(_, callback) { listeners.set(this.name, callback); this.callback = callback; }
    postMessage(data) { listeners.get(this.name)?.({data}); }
    close() { if (this.callback) listeners.delete(this.name); }
  }
  const api = {config: structuredClone(config), decision: {...decision}, plan: {...plan}};
  function load(context) {
    const sandbox = {
      ...context, module: {exports: {}}, console, URL, Event: class {},
      crypto: {randomUUID}, setTimeout, clearTimeout, localStorage, BroadcastChannel,
    };
    vm.runInNewContext(source, sandbox);
    return sandbox.module.exports;
  }
  const button = {
    innerText: '立即沟通', dataset: {url: '/add'}, getAttribute: () => '/chat',
  };
  const detail = {
    location: new URL(href), window: {name: ''},
    document: {
      querySelector(selector) {
        if (selector === '.name h1') return {innerText: '机器人开发', closest: () => null};
        if (selector === '.job-sec-text') return {innerText: '负责开发机器人系统和软件'};
        if (selector === '.btn-startchat') return button;
        return null;
      },
      querySelectorAll() { return []; },
    },
  };
  const detailApi = load(detail);
  const card = {querySelectorAll: () => [{innerText: '样例科技'}]};
  const link = {href, closest: () => card};
  const input = {dispatchEvent() {}};
  const searchButton = {click() { search.location.searchParams.set('query', input.value); }};
  const search = {
    location: new URL(origin + '/web/geek/job'),
    navigator: {locks: {request: (_key, _options, callback) => callback({})}},
    document: {
      querySelector(selector) {
        if (selector.includes('input')) return input;
        if (selector === '.search-btn') return searchButton;
        if (selector === '.rec-job-list') return {
          querySelectorAll: () => [link, {...link, href: href + '?random=1'}],
        };
        return null;
      },
    },
    window: {
      setInterval: () => 42, clearInterval() {}, scrollBy() {}, scrollTo() {},
      open(url, target) {
        detail.window.name = target;
        detail.location.href = url;
        detailApi.respondToDetailRequest();
        return {};
      },
    },
    GM_xmlhttpRequest({url, data, onload}) {
      const path = new URL(url).pathname;
      const payload = data && JSON.parse(data);
      requests.push({path, payload});
      if (path === '/log-action') actions.push(payload);
      const result = {
        '/client-config': api.config,
        '/get-job-score': api.decision,
        '/api/execution/plan': api.plan,
        '/log-action': {success: true},
      }[path];
      onload({status: 200, responseText: JSON.stringify(result)});
    },
    async fetch(url) {
      sends.push(url);
      return {ok: true, json: async () => ({code: 0})};
    },
  };
  const searchApi = load(search);
  const runner = new searchApi.Zhipin();
  runner.logger = {add: line => messages.push(line), divider() {}, finish() {}};
  return {api, runner, messages, actions, requests, sends, storage, listeners, search, searchApi, detail, detailApi, button};
}

test('BOSS test mode scores the complete JD without a contact button or enabled automatic sending', async () => {
  const {api, runner, actions, requests, sends, button, storage} = fixture();
  Object.assign(api.config, screen);
  button.innerText = '去网申';
  await runner.startOrResume();
  assert.equal(actions.at(-1).action, 'job_screened_only');
  assert.equal(actions.every(action => action.platform === 'boss'), true);
  const job = requests.find(item => item.path === '/get-job-score').payload;
  assert.equal(job.platform, 'boss');
  assert.equal(job.company, '样例科技');
  assert.equal(job.title, '机器人开发');
  assert.equal(job.detail, '负责开发机器人系统和软件');
  assert.equal(requests.some(item => item.path === '/api/execution/plan'), false);
  assert.deepEqual(sends, []);
  assert.equal(storage.has('goodJobs.jobHistory.v1'), false);
});

test('BOSS test then automatic mode scores twice, checks the plan, and contacts only once', async () => {
  const {api, runner, requests, actions, sends} = fixture();
  Object.assign(api.config, screen);
  await runner.startOrResume();
  api.config = structuredClone(config);
  await runner.startOrResume();
  await runner.startOrResume();
  assert.equal(requests.filter(item => item.path === '/get-job-score').length, 2);
  const {job} = requests.find(item => item.path === '/api/execution/plan').payload;
  assert.equal(job.detail, '负责开发机器人系统和软件');
  assert.equal(job.title, '机器人开发');
  assert.equal(actions.at(-1)?.action, 'greet_api_succeeded');
  assert.deepEqual(sends, [origin + '/add']);
});

test('BOSS rejects missing settings, disabled platform, and legacy backend before search', async () => {
  for (const [settings, hint] of [
    [{strategyConfirmed: false, tags: []}, '填写搜索词'],
    [{platforms: {boss: {enabled: false}}}, '未开启自动发送'],
    [{strategyRevision: undefined}, '更新并重启'],
  ]) {
    const {api, runner, requests, messages, sends} = fixture();
    Object.assign(api.config, settings);
    await runner.startOrResume();
    assert.deepEqual(requests.map(item => item.path), ['/client-config']);
    assert.ok(messages.at(-1).includes(hint));
    assert.equal(runner.running, false);
    assert.deepEqual(sends, []);
  }
});

test('BOSS stops on stale score and refuses missing authorization or an invalid plan', async () => {
  for (const [scoreChange, planChange, hint] of [
    [{strategyRevision: undefined}, {}, '更新并重启'],
    [{strategyRevision: 'rev2'}, {}, '规则已更新'],
    [{autoSend: undefined}, {}, '未获发送许可'],
    [{}, {allowExecute: false}, '阻止本次沟通'],
    [{}, {blockedBy: 'strategy_changed'}, '规则已更新'],
    [{}, {platform: 'job51'}, '阻止本次沟通'],
    [{}, {plannedActions: [{type: 'apply_job'}]}, '阻止本次沟通'],
  ]) {
    const {api, runner, messages, sends} = fixture();
    Object.assign(api.decision, scoreChange);
    Object.assign(api.plan, planChange);
    await runner.startOrResume();
    assert.ok(messages.some(line => line.includes(hint)), messages.join('\n'));
    assert.deepEqual(sends, []);
  }
});

test('BOSS excludes blocked jobs even when the threshold is zero in either mode', async () => {
  for (const mode of [screen, {}]) {
    const {api, runner, actions, sends} = fixture();
    Object.assign(api.config, mode);
    Object.assign(api.decision, {blocked: true, score: 0});
    await runner.startOrResume();
    assert.equal(actions.at(-1).action, 'greet_blocked');
    assert.deepEqual(sends, []);
  }
});

test('BOSS pause during authorization waits for resume, rechecks, and never starts a second loop', async () => {
  const {runner, sends, requests} = fixture();
  const original = runner.api.request.bind(runner.api);
  let notify;
  const paused = new Promise(resolve => { notify = resolve; });
  let plans = 0;
  runner.api.request = async (path, data) => {
    if (path === '/api/execution/plan') {
      if (++plans === 1) {
        runner.pause();
        notify();
        return plan;
      }
      return {...plan, allowExecute: false};
    }
    return original(path, data);
  };
  const running = runner.startOrResume();
  await paused;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runner.running, true);
  assert.deepEqual(sends, []);
  await runner.startOrResume();
  await running;
  assert.equal(plans, 2);
  assert.deepEqual(sends, []);
  assert.equal(requests.filter(item => item.path === '/client-config').length, 1);
});

test('BOSS rejects a wrong path or stale request and cleans up blocked popups', async () => {
  const {searchApi, search, listeners, storage, runner} = fixture();
  const target = runner.targets.detail;
  search.window.open = () => {
    const {requestId, path} = JSON.parse(storage.get(target));
    const callback = [...listeners.values()][0];
    callback({data: {requestId, path: '/job_detail/other.html', data: {title: '不相关'}}});
    callback({data: {requestId: 'old', path, data: {title: '旧岗位'}}});
    callback({data: {requestId, path, data: {title: '当前岗位'}}});
    return {};
  };
  const info = await searchApi.requestBossDetail(href, target, false, 1000);
  assert.equal(info.title, '当前岗位');
  search.window.open = () => null;
  await assert.rejects(searchApi.requestBossDetail(href, target, false, 1000), /允许.*弹窗/);
  assert.equal(listeners.size, 0);
  assert.equal(storage.size, 0);
});

test('BOSS waits for asynchronous JD text and skips incomplete pages', async () => {
  const {detail} = fixture();
  let onMutation;
  const original = detail.document.querySelector;
  let jd = '';
  detail.document.querySelector = selector => selector === '.job-sec-text' ? {innerText: jd} : original(selector);
  const context = {
    ...detail, console, URL, setTimeout, clearTimeout, module: {exports: {}},
    MutationObserver: class {
      constructor(callback) { onMutation = callback; }
      observe() {}
      disconnect() {}
    },
  };
  vm.runInNewContext(source, context);
  const {readBossDetail} = context.module.exports;
  const pending = readBossDetail(Date.now() + 2000, false);
  jd = '正在加载...';
  onMutation();
  jd = '完整招聘要求';
  onMutation();
  assert.equal((await pending).detail, jd);
  jd = '';
  assert.equal((await readBossDetail(Date.now(), false)).skip, true);
});

test('BOSS canonicalizes tracking variants and retains legacy seven-day history', async () => {
  const {runner, api, storage} = fixture();
  Object.assign(api.config, screen);
  await runner.startOrResume();
  const cards = await runner.collectJobs(2, new Set());
  assert.equal(cards.length, 1);
  storage.set('goodJobs.jobHistory.v1', JSON.stringify({'jobId:legacy': Date.now()}));
  assert.equal(runner.history.has(href + '?jobId=legacy'), true);
  runner.history.remember(href);
  assert.equal(runner.history.has(href + '?other=1'), true);
  assert.equal(runner.history.reset('new-token'), true);
  assert.equal(runner.history.has(href), false);
  runner.history.remember(href);
  assert.equal(runner.history.reset('new-token'), false);
  assert.equal(runner.history.has(href), true);
});

test('BOSS does not score or send to blacklisted companies', async () => {
  const {runner, api, requests, actions, sends} = fixture();
  api.config.frontend.companyBlockKeywords = ['样 例'];
  await runner.startOrResume();
  assert.equal(actions.at(-1).action, 'job_company_blocked');
  assert.equal(requests.some(item => item.path === '/get-job-score'), false);
  assert.deepEqual(sends, []);
});

test('BOSS waits for popup timeout, cleans up, and ignores a stale reply', async () => {
  const {searchApi, search, listeners, storage, runner, detail, detailApi} = fixture();
  search.window.open = () => ({});
  detail.window.name = runner.targets.detail;
  const info = await searchApi.requestBossDetail(href, detail.window.name, false, 10);
  assert.equal(info.skip, true);
  assert.match(info.skipReason, /超时/);
  await detailApi.respondToDetailRequest();
  assert.equal(listeners.size, 0);
  assert.equal(storage.size, 0);
});

test('BOSS rejects stale results when search click is ignored or the prior query remains', async () => {
  for (const mode of [screen, {}]) {
    for (const path of ['/web/geek/job', '/web/geek/job?query=old']) {
      const {api, runner, search, requests, messages, sends} = fixture();
      Object.assign(api.config, mode);
      search.location.href = origin + path;
      search.document.querySelector('.search-btn').click = () => {};
      await runner.startOrResume();
      assert.match(messages.at(-1), /未确认.*搜索结果/);
      assert.deepEqual(requests.map(item => item.path), ['/client-config']);
      assert.deepEqual(sends, []);
    }
  }
});

test('BOSS does not contact anyone after the search changes during authorization', async () => {
  const {runner, search, sends, messages} = fixture();
  const request = runner.api.request.bind(runner.api);
  runner.api.request = async (path, data) => {
    if (path === '/api/execution/plan') search.location.searchParams.set('query', 'other');
    return request(path, data);
  };
  await runner.startOrResume();
  assert.deepEqual(sends, []);
  assert.match(messages.at(-1), /未确认.*搜索结果/);
});

test('BOSS detail redirected to login or verification stops the search before scoring', async () => {
  for (const path of ['/web/user/', '/web/user/login', '/web/common/security-check']) {
    const {runner, search, detail, detailApi, sends, messages, actions, requests, storage} = fixture();
    search.window.open = (_, target) => {
      detail.window.name = target;
      detail.location.href = origin + path;
      new detailApi.Zhipin().run();
      return {};
    };
    await runner.startOrResume();
    assert.match(messages.at(-1), /任务已停止.*完成登录或验证/);
    assert.equal(actions.at(-1).action, 'job_skip');
    assert.equal(requests.some(item => item.path === '/get-job-score'), false);
    assert.deepEqual(sends, []);
    assert.equal(storage.size, 0);
  }
});

test('BOSS stops after two consecutive timeouts instead of consuming the whole queue', async () => {
  const {api, runner, search, messages, actions, sends} = fixture();
  Object.assign(api.config.frontend, {maxJobsPerKeyword: 3, detailTimeout: 10});
  const query = search.document.querySelector;
  search.document.querySelector = selector => selector === '.rec-job-list'
    ? {querySelectorAll: () => [1, 2, 3].map(i => ({href: href + i, closest: () => null}))}
    : query(selector);
  search.window.open = () => ({});
  await runner.startOrResume();
  assert.equal(actions.length, 2);
  assert.equal(actions.every(action => action.action === 'job_skip'), true);
  assert.match(messages.at(-1), /连续两次超时/);
  assert.deepEqual(sends, []);
});

test('BOSS startup intent belongs to the originating tab and never shows a start panel on login', () => {
  function store() {
    const data = new Map();
    return {
      getItem: key => data.get(key) ?? null,
      setItem: (key, value) => data.set(key, String(value)),
      removeItem: key => data.delete(key),
    };
  }
  const localStorage = store();
  const session = store();
  function open(path, sessionStorage) {
    function element() {
      return {
        style: {}, children: [],
        appendChild(child) { this.children.push(child); },
        addEventListener(event, handler) { this[event] = handler; },
      };
    }
    const document = {body: element(), createElement: element};
    const location = new URL(origin + path);
    location.assign = next => { location.pathname = next; };
    let starts = 0;
    vm.runInNewContext(source, {
      crypto: {randomUUID}, document, window: {name: ''}, location, localStorage, sessionStorage,
      GM_xmlhttpRequest() { starts++; },
    });
    return {panel: document.body.children[0], get starts() { return starts; }};
  }
  open('/', session).panel.children[0].children[1].click();
  assert.equal(open('/web/geek/job', store()).starts, 0);
  assert.equal(open('/web/geek/job', session).starts, 1);
  assert.equal(open('/web/geek/job', session).starts, 0);
  open('/', session).panel.children[0].children[1].click();
  assert.equal(open('/web/user/login', session).panel, undefined);
  assert.equal(open('/web/geek/job', session).starts, 0);
});
