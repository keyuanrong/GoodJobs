const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../multi_platform_test.user.js'), 'utf8');
const search = 'https://we.51job.com/pc/search?keyword=测试';
const jobUrl = 'https://jobs.51job.com/shanghai/101.html';
const description = '岗位职责：编写并维护业务系统，梳理上线流程，配合团队处理重点问题。任职要求：熟悉软件开发测试流程。';
const footer = '热门城市 推荐职位 热门职位 热门公司 职场文库 职场百科 简历模板 企业招聘 校园招聘 热词榜 友情链接 北京招聘 上海招聘';

function runner(url = search, values = new Map()) {
  const context = {
    location: new URL(url), window: {}, URL, setTimeout, clearTimeout, Element: class {},
    document: {addEventListener() {}, removeEventListener() {}, querySelectorAll: () => []},
    GM_getValue: (key, fallback) => structuredClone(values.get(key) ?? fallback),
    GM_setValue: (key, value) => values.set(key, structuredClone(value)),
    GM_deleteValue: key => values.delete(key),
  };
  const prelude = source.slice(0, source.lastIndexOf('    (async () => {'));
  vm.runInNewContext(prelude + `
    globalThis.api = {extractCard, matches51JobCard, detailBodyText, hasFull51JobDetail,
      run51JobApplicationWorker, complete51JobApplicationDialog, RUN_STATE_KEY,
      APPLICATION_REQUEST_KEY, APPLICATION_RESPONSE_KEY, execute51JobApplication,
      click51JobAction, fetch51JobSearchApi};
  })();`, context);
  return {context, api: context.api, values};
}

function element(text, attrs = {}) {
  return {
    innerText: text, getAttribute: key => attrs[key] || null,
    querySelectorAll: () => [], querySelector: () => null, getClientRects: () => [1],
    isConnected: true, scrollIntoView() {}, closest: () => null,
  };
}

function fixture({bound, link, id, click} = {}) {
  const title = element('测试工程师', {'data-href': link});
  title.click = click || (() => { throw new Error('没有可点击标题'); });
  const wrapper = element('');
  wrapper.querySelector = selector => selector === '.jname' ? title : null;
  const card = element('测试工程师 示例公司 2-4万', {'data-job-id': id});
  card.__vueParentComponent = {props: {jobInfo: bound}};
  card.querySelector = selector => selector === '.joblist-item-jobname' ? wrapper : null;
  card.querySelectorAll = selector => ({
    '.jname': [title], '.cname': [element('示例公司')], '.sal': [element('2-4万')],
    'a[href]': [{href: 'https://jobs.51job.com/shanghai/999.html', innerText: '推荐其他岗位'}],
  })[selector] || [];
  return {card, title};
}

test('51job only accepts the exact job bound to a row; stale and conflicting identities cannot be used', async () => {
  const {api} = runner();
  const bound = {jobId: 101, jobName: '测试工程师', companyName: '示例公司', provideSalaryString: '2-4万'};
  const job = await api.extractCard(fixture({bound}).card, 1);
  assert.equal(job.externalId, '101');
  assert.equal(job.url, '');
  assert.equal(api.matches51JobCard(fixture({bound}).card, job), true);
  for (const changed of [{jobName: '其他岗位'}, {companyName: '另一家公司'}, {provideSalaryString: '3-6万'}]) {
    const result = await api.extractCard(fixture({bound: {...bound, ...changed}}).card, 1);
    assert.equal(result.externalId, 'job51-1');
    assert.equal(result.url, '');
  }
  const conflict = fixture({id: '303', link: jobUrl}).card;
  assert.equal((await api.extractCard(conflict, 2)).externalId, 'job51-2');
  assert.equal(api.matches51JobCard(conflict, job), false);
  assert.equal(api.matches51JobCard(fixture({id: '303'}).card, job), false);
});

test('51job captures a title with a placeholder link and leaves unrelated links alone', async () => {
  const {api, context} = runner();
  let prevented = false;
  let listener;
  const anchor = {
    getAttribute: () => 'javascript:void(0);',
    addEventListener: (_type, cb) => { listener = cb; },
    removeEventListener: () => { listener = null; },
  };
  const {card, title} = fixture({click() {
    listener({preventDefault() { prevented = true; }});
    context.window.open(jobUrl + '?from=search');
  }});
  title.closest = () => anchor;
  const job = await api.extractCard(card, 0);
  assert.equal(job.externalId, '101');
  assert.equal(job.url, jobUrl);
  assert.equal(prevented, true);
  assert.equal(listener, null);
});

test('51job never applies via a recycled linkless card, even with identical title, salary and employer', async () => {
  const {api, context, values} = runner();
  let target = jobUrl;
  const {card} = fixture({click() { context.window.open(target); }});
  const original = await api.extractCard(card, 0);
  assert.equal(original.externalId, '101');
  target = jobUrl.replace('101', '202');
  assert.equal((await api.extractCard(card, 0)).externalId, '202');
  assert.equal(api.matches51JobCard(card, original), false);
  const button = element('立即申请');
  button.click = () => assert.fail('wrong card was clicked');
  const query = card.querySelectorAll;
  card.querySelectorAll = selector => selector.startsWith('button') ? [button] : query(selector);
  values.set(api.RUN_STATE_KEY, {active: true, platform: 'job51'});
  context.GM_xmlhttpRequest = ({onload}) => onload({status: 200, responseText: '{}'});
  let opened = false;
  context.GM_openInTab = url => {
    const request = values.get(api.APPLICATION_REQUEST_KEY);
    assert.equal(url, jobUrl + '#goodjobs-apply=' + request.id);
    values.set(api.APPLICATION_RESPONSE_KEY, {requestId: request.id, success: true});
    opened = true;
    return {close() {}};
  };
  const result = await api.execute51JobApplication({...original, detail: description, detailSource: 'detail_page'}, {}, true, card);
  assert.equal(result.success, true);
  assert.equal(opened, true);
});

test('51job rejects footer links in all JD sources and prefers the full DOM text to a short summary', () => {
  const {api, context} = runner(jobUrl);
  for (const detailSource of ['search_api', 'detail_page', 'detail_cache']) {
    assert.equal(api.hasFull51JobDetail({detailSource, detail: footer}), false);
  }
  const structured = {'@type': 'JobPosting', description: '职位描述：短摘要'};
  context.document.createElement = () => ({get textContent() {return this.innerHTML;}});
  context.document.querySelectorAll = selector => ({
    'script[type="application/ld+json"]': [{textContent: JSON.stringify(structured)}],
    '.job_msg': [element(description)], '[class*="description"]': [element(footer)],
  })[selector] || [];
  assert.equal(api.detailBodyText(), description);
});

test('51job accepts an exact secondary detail URL, times out slow searches and distinguishes login challenges', async () => {
  const {api, context} = runner();
  context.performance = {getEntriesByType: () => []};
  context.document.createElement = () => ({get textContent() {return this.innerHTML;}});
  context.window.AbortSignal = {timeout: ms => ({ms})};
  const item = {jobId: 101, jobDescribe: description, jobHref: jobUrl.replace('101', '202'), jobUrl};
  context.window.fetch = async (url, opts) => {
    assert.equal(opts.signal.ms, 8000);
    assert.equal(new URL(url).searchParams.get('keyword'), '测试');
    return {status: 200, ok: true, text: async () => JSON.stringify({status: 1, resultbody: {job: {items: [item]}}})};
  };
  const [job] = await api.fetch51JobSearchApi('测试', 20, 1);
  assert.equal(job.url, jobUrl);
  assert.equal(job.detailSource, 'search_api');
  for (const response of [{status: 403, text: async () => ''}, {status: 200, text: async () => '<html>安全验证</html>'}]) {
    context.window.fetch = async () => response;
    await assert.rejects(api.fetch51JobSearchApi('测试', 20, 1), {accessBlocked: true});
  }
});

test('51job ignores stale success messages and negative outcome dialogs', async () => {
  const {api, context} = runner();
  const stale = element('投递成功');
  const failure = element('投递失败，未投递成功');
  let afterClick = false;
  context.document.querySelectorAll = selector => selector === '.el-message' ? [stale]
    : afterClick && selector === '.el-dialog' ? [failure] : [];
  context.setTimeout = callback => { afterClick = true; callback(); };
  const outcome = await api.click51JobAction({click() {}}, null);
  assert.equal(outcome.type, 'dialog');
  const result = await api.complete51JobApplicationDialog(outcome.element, null, true);
  assert.equal(result.success, false);
});

test('前程无忧否定、询问和需选择简历的提示均不算成功，也不会再点击确认', async () => {
  const {api} = runner();
  for (const text of ['没有投递成功', '没有申请成功，请稍后重试', '申请成功了吗？', '投递成功？',
    '是否已成功投递', '投递未成功', '没有 投递成功', '请选择简历 确定']) {
    const dialog = element(text);
    dialog.querySelectorAll = () => assert.fail('不应尝试查找确认按钮');
    const result = await api.complete51JobApplicationDialog(dialog, null, true);
    assert.equal(result.success, false, text);
    assert.equal(result.unconfirmed, true, text);
    assert.ok(!result.retrySafe);
  }
  for (const text of ['已投递', '已成功投递', '投递成功！', '申请成功，查看投递记录', '您的简历已投递。']) {
    assert.equal((await api.complete51JobApplicationDialog(element(text), null, true)).success, true, text);
  }
});

test('前程无忧新出现的失败通知优先于卡片状态，复用旧通知节点时核实新内容', async () => {
  const {api, context} = runner();
  const notice = element('投递成功');
  const card = element('');
  const button = element('立即投递');
  card.querySelectorAll = () => [button];
  context.document.querySelectorAll = selector => selector === '[role="alert"]' ? [notice] : [];
  button.click = () => { button.innerText = '已申请'; notice.innerText = '没有投递成功'; };
  assert.equal((await api.click51JobAction(button, card)).type, 'unknown');
  button.click = () => { button.innerText = '立即投递'; notice.innerText = '已成功投递'; };
  assert.equal((await api.click51JobAction(button, card)).type, 'success');
});

test('51job direct campus links, handoff dialogs, and login dialogs leave the application to the user', async () => {
  const {api, values} = runner();
  const job = await api.extractCard(fixture({link: 'https://www.yingjiesheng.com/job/888.html'}).card, 0);
  assert.equal(job.detailSource, 'external_campus_summary');
  assert.equal(job.url, '');
  assert.equal((await api.execute51JobApplication(job, {}, true)).safeSkip, true);
  for (const message of ['即将跳转应届生平台，校招网申职位需前往应届生求职平台进行申请', '请登录后投递简历', '请完成安全验证']) {
    const result = await api.complete51JobApplicationDialog({innerText: message}, null, true);
    assert.equal(result.success, false);
    assert.equal(result.retrySafe, true);
    assert.ok(result.campusRedirect || result.authExpired);
  }
  assert.equal(values.size, 0);
});

test('campus tabs only display a dismissible notice, even with a pending legacy request', async () => {
  for (const host of ['xy.51job.com', 'campus.51job.com', 'www.yingjiesheng.com']) {
    let notice;
    let reads = 0;
    const context = {
      window: {}, location: new URL('https://' + host + '/job/other'), URL,
      GM_getValue() { reads++; return {createdAt: Date.now(), job: {title: '不相关岗位'}}; },
      document: {
        body: {appendChild(child) { notice = child; }},
        createElement: () => ({setAttribute() {}, style: {}, append() {}, addEventListener() {}}),
      },
    };
    await vm.runInNewContext(source, context);
    assert.equal(reads, 0);
    assert.match(notice.textContent, /手动登录.*不会自动投递/);
  }
});

function applicationTab(variant = 'matched', values = new Map(), counters = {clicks: 0}) {
  const request = {
    id: 'apply-one', platform: 'job51', externalId: '101', ownerId: 'list',
    url: jobUrl, title: '测试工程师', createdAt: Date.now(),
  };
  const hash = {plain: '', detail: '#goodjobs-detail=apply-one', wrongToken: '#goodjobs-apply=other'}[variant]
    ?? '#goodjobs-apply=apply-one';
  const {api, context} = runner(jobUrl + hash, values);
  if (!values.has(api.APPLICATION_REQUEST_KEY)) values.set(api.APPLICATION_REQUEST_KEY, request);
  values.set(api.RUN_STATE_KEY, {
    platform: 'job51', active: true, paused: variant === 'paused',
    ownerId: variant === 'otherOwner' ? 'other' : 'list', strategyRevision: 'current',
  });
  context.GM_xmlhttpRequest = ({url, onload}) => {
    assert.match(url, /\/client-config$/);
    onload({status: 200, responseText: JSON.stringify({
      strategyRevision: variant === 'changed' ? 'new' : 'current', executionMode: variant === 'testMode' ? 'test' : 'live',
      deliveryMode: 'auto', platforms: {job51: {enabled: variant !== 'disabled'}},
    })});
  };
  const button = element('立即申请');
  button.click = () => { counters.clicks++; button.innerText = '已申请'; };
  const header = element('');
  header.querySelectorAll = selector => selector.startsWith('button,') ? [button] : [];
  context.document.body = header;
  context.document.querySelectorAll = selector => ({
    '.tHeader': variant === 'noHeader' ? [] : [header],
    '.tHeader .cn h1': [element(request.title)], '.job_msg': [element(description)],
  })[selector] || [];
  context.document.createElement = () => ({textContent: ''});
  context.MutationObserver = class {observe() {} disconnect() {}};
  return {api, context, values, counters};
}

test('51job detail worker requires a dedicated apply token, matching owner, live rules, and a scoped button', async () => {
  for (const variant of ['plain', 'detail', 'wrongToken', 'paused', 'otherOwner', 'testMode', 'changed', 'disabled', 'noHeader', 'matched']) {
    const {api, values, counters} = applicationTab(variant);
    const started = await api.run51JobApplicationWorker();
    const tagged = !['plain', 'detail', 'wrongToken'].includes(variant);
    assert.equal(started, tagged, variant);
    assert.equal(counters.clicks, variant === 'matched' ? 1 : 0, variant);
    if (tagged) assert.equal(values.get(api.APPLICATION_RESPONSE_KEY).success, variant === 'matched', variant);
  }
});

test('51job consumes one application request once across reloads and keeps the original receipt', async () => {
  const {api, values, counters} = applicationTab();
  await api.run51JobApplicationWorker();
  const receipt = values.get(api.APPLICATION_RESPONSE_KEY);
  assert.equal(receipt.success, true);
  assert.equal(counters.clicks, 1);
  const reload = applicationTab('matched', values, counters);
  await reload.api.run51JobApplicationWorker();
  assert.equal(counters.clicks, 1);
  assert.equal(values.get(api.APPLICATION_RESPONSE_KEY), receipt);

  // A reload can also happen between the first click and its final receipt.
  values.delete(api.APPLICATION_RESPONSE_KEY);
  await applicationTab('matched', values, counters).api.run51JobApplicationWorker();
  assert.equal(counters.clicks, 1);
  assert.equal(values.has(api.APPLICATION_RESPONSE_KEY), false);
});

test('51job simultaneous detail tabs cannot both execute an application request', async () => {
  for (const withLocks of [true, false]) {
    const {api, context, values, counters} = applicationTab();
    const other = applicationTab('matched', values, counters);
    let busy = false;
    let claims = 0;
    if (withLocks) {
      const locks = {async request(name, options, run) {
        assert.match(name, /apply-one$/);
        assert.equal(options.ifAvailable, true);
        if (busy) return run(null);
        busy = true;
        claims++;
        try { return await run({name}); } finally { busy = false; }
      }};
      context.window.navigator = other.context.window.navigator = {locks};
    }
    await Promise.all([api.run51JobApplicationWorker(), other.api.run51JobApplicationWorker()]);
    assert.equal(claims, withLocks ? 1 : 0);
    assert.equal(counters.clicks, 1);
    assert.equal(values.get(api.APPLICATION_RESPONSE_KEY).success, true);
  }
});

test('51job does not overwrite a receipt received while verifying the current mode', async () => {
  const {api, values, context, counters} = applicationTab();
  const receipt = {requestId: 'apply-one', success: true};
  const original = context.GM_xmlhttpRequest;
  context.GM_xmlhttpRequest = opts => {
    values.set(api.APPLICATION_RESPONSE_KEY, receipt);
    original(opts);
  };
  await api.run51JobApplicationWorker();
  assert.equal(counters.clicks, 0);
  assert.equal(values.get(api.APPLICATION_RESPONSE_KEY), receipt);
});

test('51job reads the current job row without Vue; mismatched metadata never identifies a job', async () => {
  const {api, context} = runner();
  context.readEmbeddedJob51Props = () => null;
  const metadata = {jobId: '170841879', jobTitle:'测试工程师', jobSalary:'2-4万'};
  function row(data, id) {
    const {card} = fixture({id});
    const query = card.querySelector;
    card.querySelector = selector => selector === '.joblist-item-job'
      ? element('', {sensorsdata:data}) : query(selector);
    return card;
  }
  const current = row(JSON.stringify(metadata));
  const job = await api.extractCard(current, 0);
  assert.equal(job.externalId, metadata.jobId);
  assert.equal(api.matches51JobCard(current, job), true);
  for (const stale of ['{', ...[{jobTitle:'另一职位'}, {jobSalary:'3-6万'}, {jobId:'bad'}]
    .map(delta => JSON.stringify({...metadata, ...delta}))]) {
    assert.equal((await api.extractCard(row(stale), 0)).externalId, 'job51-0');
  }
  assert.equal((await api.extractCard(row(JSON.stringify(metadata), '102'), 0)).externalId, 'job51-0');
});

test('51job verifies job fields when matching search results by numeric ID', () => {
  const {match51Job} = require('../multi_platform_test.user.js');
  const job = {externalId:'101', title:'测试工程师', company:'示例公司', salary:'2-4万'};
  assert.equal(match51Job(job, [{...job, externalId:'102'}, job]), job);
  for (const conflict of [{company:'其他公司'}, {title:'其他岗位'}, {salary:'3-6万'}]) {
    assert.equal(match51Job(job, [{...job, ...conflict}]), undefined);
  }
});
