const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

const source = fs.readFileSync(require.resolve('../multi_platform_test.user.js'), 'utf8');
const setup = source.slice(0, source.lastIndexOf('    (async () => {'));
const urlA = 'https://www.zhaopin.com/jobdetail/CC100J101.htm';
const urlB = 'https://www.zhaopin.com/jobdetail/CC100J102.htm';
const oldDetail = '负责视觉识别系统的开发及优化。'.repeat(6);
const newDetail = '负责机器人的算法设计和工程实现。'.repeat(6);
const target = {title: '算法工程师', company: '示例公司', salary: '2-4万', detail: newDetail,
  externalId: 'CC100J102', url: urlB, detailSource: 'inline_detail_panel'};
const plan = {allowExecute: true, plannedActions: [{type: 'apply_and_contact'}]};
const decision = {autoSend: true};

function element(innerText, children = {}) {
  return {
    innerText, children: [], getClientRects: () => [{}], getAttribute: () => null,
    closest: () => null, matches: () => false, scrollIntoView() {}, click() {},
    querySelector: key => children[key] || null,
    querySelectorAll: key => [children[key]].flat().filter(Boolean),
  };
}

function fixture(page = 'https://www.zhaopin.com/jobs?kw=AI&jl=530&p=3') {
  const location = new URL(page);
  location.assign = href => { location.href = href; };
  const storage = new Map();
  const nodes = {
    '.job-detail-summary__title-text': element(target.title),
    '.job-detail-summary__company-name': element(target.company),
    '.job-detail-summary__salary': element(target.salary),
    '.job-detail-modules__detail .job-detail-card__body': element(target.detail),
    'a.job-detail-view-more': {...element('查看更多'), href: target.url + '?data_identity=test'},
  };
  let now = Date.now();
  const env = {
    URL, location, document: element('', nodes), window: {}, Element: class {},
    Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => { now += ms; env.tick?.(); queueMicrotask(fn); },
    GM_getValue: (key, fallback) => structuredClone(storage.get(key) ?? fallback),
    GM_setValue(key, value) {
      storage.set(key, structuredClone(value));
      if (key === 'resumeAgent:liveAttempts:zhaopin') env.onAttempt?.();
    },
    GM_deleteValue: key => storage.delete(key),
    GM_xmlhttpRequest({url, onload}) {
      const path = new URL(url).pathname;
      assert.equal(path, '/log-action');
      onload({status: 200, responseText: '{}'});
    },
  };
  vm.runInNewContext(setup + `globalThis.api = {
    applySearch, readState, saveState, verifyZhaopinSearchPage, canContinueNavigation, processCurrentKeyword,
    zhaopinDetailUrl, detailMatchesRequest, zhaopinIdentityMatches, readZhaopinPanel, fetchDetail, canScoreDetail,
    executeZhaopinApplication, getCards, runDetailWorker, DETAIL_REQUEST_KEY, DETAIL_RESPONSE_KEY, RUN_STATE_KEY
  }; })();`, env);
  const api = env.api;
  return {api, env, storage, nodes, location};
}

test('智联切换关键词保留地区并重置页码，旧结果页和首页不能接管', async () => {
  const {api, location} = fixture();
  const keyword = 'C++ 工程师';
  await assert.rejects(api.applySearch(keyword, {active: true}), /新页面接管/);
  assert.equal(location.pathname, '/jobs');
  assert.equal(location.searchParams.get('jl'), '530');
  assert.equal(location.searchParams.get('kw'), keyword);
  assert.equal(location.searchParams.has('p'), false);
  const state = await api.readState();
  assert.equal(api.canContinueNavigation(state), true);
  location.searchParams.set('kw', 'C 工程师');
  assert.equal(api.canContinueNavigation(state), false);
  assert.throws(() => api.verifyZhaopinSearchPage(state), /与本轮搜索词不一致/);
  location.href = 'https://www.zhaopin.com/?kw=C%2B%2B+工程师';
  assert.equal(api.canContinueNavigation(state), false);
});

test('智联严格区分相似岗位、公司和薪资，支持标题省略号和客户公司', () => {
  const {api} = fixture();
  const match = values => api.zhaopinIdentityMatches(target, {...target, ...values});
  assert.equal(match({title: '视觉算法工程师'}), false);
  assert.equal(match({company: '示例公司深圳分公司'}), false);
  assert.equal(match({company: ''}), false);
  assert.equal(match({salary: '3-6万'}), false);
  assert.equal(match({salary: '2-4万·13薪'}), true);
  assert.equal(match({title: '算法工程…', company: '客户公司：示例客户'}), true);
  assert.equal(match({url: urlA}), false);
});

test('智联同公司同名但不同薪资保留两条，右栏查看更多链接不能当作岗位卡片', () => {
  const {api, nodes} = fixture();
  const makeCard = salary => element('岗位卡片', {
    '.job-card__name': element(target.title), '.job-card__company-name': element(target.company),
    '.job-card__salary': element(salary),
  });
  nodes['.job-card'] = [makeCard('2-4万'), makeCard('3-6万'), makeCard('2-4万')];
  assert.equal(api.getCards().length, 2);
  nodes['.job-card'] = [];
  nodes['a[href*="jobdetail"],a[href*="jobs.zhaopin.com"],a[href*="/job/"]'] = {
    ...nodes['a.job-detail-view-more'], closest: () => ({}),
  };
  assert.equal(api.getCards().length, 0);
});

test('智联右侧公司信息、隐藏详情和旧卡片薪资均不会进入岗位详情', () => {
  const {api, nodes} = fixture();
  const makeSection = (title, text) => element('', {
    '.job-detail-card__title': element(title), '.job-detail-card__body': element(text),
  });
  nodes['.job-detail-card'] = [
    makeSection('公司介绍', '企业介绍'.repeat(100)),
    {...makeSection('职位描述', oldDetail), getClientRects: () => []},
    makeSection('岗位职责', newDetail),
  ];
  delete nodes['.job-detail-summary__salary'];
  nodes['[class*="salary"]'] = [{...element('7-9万'), closest: () => ({})}, element(target.salary)];
  const panel = api.readZhaopinPanel();
  assert.equal(panel.detail, newDetail);
  assert.equal(panel.salary, target.salary);
  assert.equal(panel.url, target.url);
});

test('智联标题和链接先变、JD 后变时，只读取新岗位的正文和真实 ID', async () => {
  const {api, nodes, env} = fixture();
  await api.saveState({active: true});
  const title = nodes['.job-detail-summary__title-text'];
  const body = nodes['.job-detail-modules__detail .job-detail-card__body'];
  const link = nodes['a.job-detail-view-more'];
  title.innerText = '视觉算法工程师';
  body.innerText = oldDetail;
  link.href = urlA;
  let ticks = 0;
  const card = {...element('岗位卡片'), matches: key => key === '.job-card', click() {
    title.innerText = target.title;
    link.href = urlB;
    env.tick = () => { if (++ticks === 4) body.innerText = newDetail; };
  }};
  const result = await api.fetchDetail({...target, url: '', externalId: 'zhaopin-0', detail: '卡片摘要'}, card);
  assert.equal(result.detail, newDetail);
  assert.equal(result.url, urlB);
  assert.equal(result.externalId, target.externalId);
  assert.equal(api.canScoreDetail(result), true);
});

test('智联右侧详情没有切换时拒绝把旧 JD 或长卡片摘要当作新岗位评分', async () => {
  const {api, nodes} = fixture();
  await api.saveState({active: true});
  nodes['.job-detail-summary__title-text'].innerText = '视觉算法工程师';
  const card = {...element('卡片'), matches: key => key === '.job-card', click() {}};
  const result = await api.fetchDetail({...target, url: '', detail: '摘要'.repeat(100), detailSource: 'job_card'}, card);
  assert.equal(result.detailIssue, 'detail_identity_mismatch');
  assert.equal(api.canScoreDetail(result), false);
  assert.equal(api.canScoreDetail({...target, detailSource: 'job_card_timeout'}), false);
});

test('智联登录过期时停止读取卡片，不把登录提示或旧详情交给评分', async () => {
  const {api, nodes} = fixture();
  nodes['.a-dialog'] = element('登录已失效，请重新登录');
  const card = {...element('卡片'), matches: key => key === '.job-card', click() { assert.fail('不得点击'); }};
  const result = await api.fetchDetail({...target, url: ''}, card);
  assert.equal(result.detailIssue, 'detail_access_blocked');
  assert.equal(api.canScoreDetail(result), false);
});

test('智联旧版详情页核对域名、完整 ID 和任务标记，手动打开的标签不会参与任务', async () => {
  const {api, storage, location, env} = fixture(urlB);
  const request = {...target, id: 'task', platform: 'zhaopin', createdAt: Date.now()};
  assert.equal(api.zhaopinDetailUrl('https://www.zhaopin.com.example.com/jobdetail/CC10J11.htm'), '');
  assert.equal(api.zhaopinDetailUrl('https://www.zhaopin.com/jobs?kw=AI'), '');
  assert.equal(api.detailMatchesRequest(request), false);
  location.hash = '#goodjobs-detail=task';
  assert.equal(api.detailMatchesRequest({...request, url: urlB.replace('102', '10'), externalId: 'CC100J10'}), false);
  assert.equal(api.detailMatchesRequest({...request, externalId: 'CC100J10'}), false);
  assert.equal(api.detailMatchesRequest(request), true);
  storage.set(api.DETAIL_REQUEST_KEY, request);
  env.document.title = '职位详情';
  assert.equal(await api.runDetailWorker(), true);
  const reply = storage.get(api.DETAIL_RESPONSE_KEY);
  assert.equal(reply.detailIssue, undefined);
  assert.equal(reply.url, urlB);
  assert.equal(reply.detail, newDetail);
});

test('智联仅操作当前详情内的投递按钮，普通沟通、列表里的投递和切换后的右栏均跳过', async () => {
  const {api, env, nodes} = fixture();
  await api.saveState({active: true, currentKeyword: 'AI'});
  const button = {...element('继续沟通'), click() { assert.fail('不得点击'); }};
  nodes['.job-detail-summary button'] = button;
  nodes['button,a,[role="button"]'] = {...button, innerText: '立即投递'};
  assert.equal((await api.executeZhaopinApplication(target, decision, plan)).safeSkip, true);
  button.innerText = '立即投递';
  env.onAttempt = () => { nodes['a.job-detail-view-more'].href = urlA; };
  assert.equal((await api.executeZhaopinApplication(target, decision, plan)).safeSkip, true);
});

test('智联要求当前任务已明确允许投递，点击前暂停时不再沿用旧的投递计划', async () => {
  const {api, env, nodes, storage} = fixture();
  await api.saveState({active: true, currentKeyword: 'AI'});
  nodes['.job-detail-summary button'] = {...element('立即投递'), click() { assert.fail('不得点击'); }};
  assert.equal((await api.executeZhaopinApplication(target, {}, plan)).success, false);
  assert.equal((await api.executeZhaopinApplication(target, decision, {...plan, allowExecute: 'false'})).success, false);
  assert.equal((await api.executeZhaopinApplication(target, decision, {allowExecute: true})).success, false);
  env.onAttempt = () => { storage.get(api.RUN_STATE_KEY).paused = true; };
  const result = await api.executeZhaopinApplication(target, decision, plan);
  assert.equal(result.retrySafe, true);
  assert.match(result.reason, /暂停/);
});

test('智联等待本次投递回执，地区弹窗、旧通知或仅出现聊天框均不报成功、不再追发', async () => {
  for (const scenario of ['地区选择', '聊天框', '凭证失效', '继续沟通', '已投递']) {
    const {api, nodes} = fixture();
    await api.saveState({active: true, currentKeyword: 'AI'});
    let clicks = 0;
    nodes['.a-toast__content'] = element('投递成功');
    nodes['.job-detail-summary button'] = {...element('立即投递'), click() {
      ++clicks;
      if (scenario === '地区选择') nodes['.a-dialog'] = element('请选择地区 确定');
      if (scenario === '聊天框') nodes['[class*="chat"] textarea'] = element('平台招呼语');
      if (scenario === '凭证失效') nodes['.a-dialog'] = element('用户凭证失效');
      if (['继续沟通', '已投递'].includes(scenario)) this.innerText = scenario;
    }};
    const result = await api.executeZhaopinApplication(target, decision, plan);
    assert.equal(clicks, 1);
    assert.equal(result.success, scenario === '已投递');
    assert.equal(Boolean(result.unconfirmed), !['凭证失效', '已投递'].includes(scenario));
    assert.equal(Boolean(result.retrySafe), scenario === '凭证失效');
  }
});

test('智联选择简历或补充信息弹窗优先于按钮和提示，保留尝试记录', async () => {
  for (const status of ['继续沟通', '已投递']) {
    for (const text of ['请选择简历', '请补充信息']) {
      const {api, nodes, storage} = fixture();
      await api.saveState({active: true, currentKeyword: 'AI'});
      let clicks = 0;
      nodes['.job-detail-summary button'] = {...element('立即投递'), click() {
        clicks++;
        this.innerText = status;
        nodes['[role="dialog"]'] = element(text);
        nodes['.a-toast__content'] = element('投递成功');
      }};
      const result = await api.executeZhaopinApplication(target, decision, plan);
      assert.equal(result.success, false);
      assert.equal(result.unconfirmed, true);
      assert.equal(clicks, 1);
      assert.equal(storage.get('resumeAgent:liveAttempts:zhaopin').length, 1);
    }
  }
});

test('智联按钮变成继续沟通后仍等待当前岗位的明确回执', async () => {
  const {api, nodes, env} = fixture();
  await api.saveState({active: true, currentKeyword: 'AI'});
  let ticks = 0;
  nodes['.job-detail-summary button'] = {...element('立即投递'), click() {
    this.innerText = '继续沟通';
    env.tick = () => { if (++ticks === 2) nodes['.a-toast__content'] = element('您的简历已投递！'); };
  }};
  const result = await api.executeZhaopinApplication(target, decision, plan);
  assert.equal(ticks, 2);
  assert.equal(result.success, true);
});

test('智联否定和询问回执优先于按钮变化，不误报成功、不解除去重', async () => {
  for (const text of ['未投递成功', '未能申请成功', '没有投递成功', '是否投递成功', '投递成功了吗？', '投递失败', '申请成功！']) {
    const {api, nodes, storage} = fixture();
    await api.saveState({active: true, currentKeyword: 'AI'});
    const success = text === '申请成功！';
    nodes['.job-detail-summary button'] = {...element('立即投递'), click() {
      nodes['.a-toast__content'] = element(text);
      if (!success) this.innerText = '已投递';
    }};
    const result = await api.executeZhaopinApplication(target, decision, plan);
    assert.equal(result.success, success, text);
    assert.equal(Boolean(result.retrySafe), false);
    assert.equal(storage.get('resumeAgent:liveAttempts:zhaopin').length, 1);
  }
});

test('智联模拟完整一轮，缺少 JD 时不评分，只筛选不投递，自动模式仅记录一次成功', async () => {
  for (const mode of ['missing', 'screen_only', 'auto']) {
    const {api, env, nodes} = fixture();
    const auto = mode === 'auto';
    const state = {active: true, currentKeyword: 'AI', keywordIndex: 0, phase: 'collect'};
    await api.saveState(state);
    nodes['.job-card'] = {
      ...element('仅卡片摘要'.repeat(20), {
        '.job-card__name': element(target.title), '.job-card__company-name': element(target.company),
        '.job-card__salary': element(target.salary),
      }),
      matches: key => key === '.job-card', click() {},
    };
    if (mode === 'missing') delete nodes['.job-detail-modules__detail .job-detail-card__body'];
    let applications = 0;
    nodes['.job-detail-summary button'] = {...element('立即投递'), click() {
      ++applications;
      this.innerText = '已投递';
    }};
    const scored = [];
    const actions = [];
    env.GM_xmlhttpRequest = ({url, data, onload}) => {
      const payload = JSON.parse(data);
      let reply = {};
      switch (new URL(url).pathname) {
        case '/get-job-score':
          scored.push(payload);
          reply = {score: 95, autoSend: auto, strategyRevision: 'local'};
          break;
        case '/api/execution/plan':
          reply = auto ? plan : {allowExecute: false};
          break;
        case '/log-action':
          actions.push(payload.action);
          break;
        default: assert.fail('Unexpected request');
      }
      onload({status: 200, responseText: JSON.stringify(reply)});
    };
    const config = {executionMode: auto ? 'live' : 'test', deliveryMode: mode, strategyRevision: 'local'};
    await api.processCurrentKeyword(config, state, ['AI'], 1);
    assert.equal(scored.length, mode === 'missing' ? 0 : 1);
    if (scored.length) assert.equal(scored[0].detail, newDetail);
    assert.equal(actions.includes('platform_job_detail_failed'), mode === 'missing');
    assert.equal(actions.filter(action => action === 'zhaopin_application_sent').length, auto ? 1 : 0);
    assert.equal(applications, auto ? 1 : 0);
    const done = await api.readState();
    assert.equal(done.active, false);
    assert.equal(done.totalProcessed, 1);
  }
});
