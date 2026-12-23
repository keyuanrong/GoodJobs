const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'static/index.html'), 'utf8');
const script = fs.readFileSync(path.join(__dirname, 'static/app.js'), 'utf8');

async function page({fresh = false, desktop = false, embedded, installed, preferences = new Map(), appInfoError = false} = {}) {
  class Element {
    value = '';
    children = [];
    listeners = {};
    dataset = {};
    classes = new Set();
    classList = {
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
      add: name => this.classes.add(name), remove: name => this.classes.delete(name),
    };
    addEventListener(event, callback) { this.listeners[event] = callback; }
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
    focus() { this.focused = true; }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name]; }
    set innerHTML(value) { this.children = []; }
    emit(event) { return this.listeners[event]?.({target: this, preventDefault() {}}); }
  }
  const elements = new Map(Array.from(html.matchAll(/id="([^"]+)"/g), ([, id]) => [id, new Element()]));
  const get = id => elements.get(id);
  const document = {getElementById: get, createElement: () => new Element(), querySelectorAll: () => []};
  const window = new Element();
  const tellVersion = version => window.listeners['goodjobs:ready']({detail: JSON.stringify({version})});
  window.localStorage = {getItem: k => preferences.get(k), setItem: (k, v) => preferences.set(k, v)};
  window.location = {reload() { window.reloaded = true; }};
  window.versionChecks = 0;
  window.dispatchEvent = event => {
    if (event.type === 'goodjobs:check') {
      window.versionChecks++;
      if (installed) tellVersion(installed);
    }
  };
  const requests = [];
  const dashboard = fresh ? {scanned:0} : {scanned: 8, greeted: 5, greetings: 2, applied: 3, unconfirmed: 1, incomplete: 2};
  let strategy = fresh ? {searchKeywords: [], confirmed: false}
    : {searchKeywords: ['VLA工程师'], threshold: 77, jobsPerKeyword: 20, confirmed: true};
  const resume = {id: 'resume-one', name: 'resume.md', size: 1024, createdAt: '2026-11-30'};
  const direction = {id: 'robot_vla', name: 'VLA / 具身智能', evidence: ['LeRobot']};
  const fetch = async (url, options) => {
    const data = options.body ? JSON.parse(options.body) : undefined;
    requests.push({url, data, headers:options.headers, method:options.method});
    let body;
    if (url === '/api/app-info') {
      if (appInfoError) throw new Error('Not found');
      body = {desktop, embedded, scriptVersion:'2026-12-16.3'};
    } else if (url === '/api/quit') {
      body = {ok:true};
    } else if (url === '/api/product-config') {
      body = {mode: 'manual', strategy};
    } else if (url === '/api/resumes') {
      body = [resume];
    } else if (url === '/api/dashboard') {
      body = dashboard;
    } else if (url === '/api/platforms') {
      body = ['boss','zhaopin','job51'].map(id => ({id, enabled:id === 'boss', name:id, homeUrl:'https://'+id+'.example/'}));
    } else if (url === '/api/local/analyze-resume') {
      body = {candidateDirections: [direction], recommendedDirectionId: 'robot_vla'};
    } else if (url === '/api/local/build-strategy') {
      const draft = {
        resumeId: resume.id, confirmed: false, searchKeywords: ['VLA算法工程师'],
        scoring: {title_strong_keywords: {'VLA算法工程师': 92}},
      };
      body = {candidateDirections: [direction], selectedDirectionId: 'robot_vla', draftStrategy: draft};
    } else if (url === '/api/strategy/manual') {
      strategy = {...data, confirmed: true};
      body = {strategy};
    } else {
      throw new Error(`unexpected request: ${url}`);
    }
    return {ok: true, headers: {get: () => 'application/json'}, json: async () => body};
  };
  vm.runInNewContext(script, {document, window, fetch, Event, setTimeout: fn => queueMicrotask(fn), clearTimeout() {}});
  await new Promise(resolve => setImmediate(resolve));
  return {get, requests, window, dashboard, tellVersion};
}

test('the console boots with one local strategy form and no model controls', async () => {
  const {get, requests} = await page();
  assert.equal(get('manualKeywords').value, 'VLA工程师');
  assert.equal(get('strategyStatus').textContent, '已保存');
  assert.equal(get('metricScanned').textContent, 8);
  assert.equal(get('metricGreetings').textContent, 2);
  assert.equal(get('metricApplied').textContent, 3);
  assert.match(get('incompleteNotice').textContent, /1 次投递待核对.*2 个岗位未能核实详情/);
  for (const id of ['agentToggle', 'agentPanel', 'agentModel', 'agentApiKey']) assert.equal(get(id), undefined);
  assert.deepEqual(requests.map(call => call.url),
    ['/api/app-info', '/api/product-config', '/api/resumes', '/api/platforms', '/api/dashboard']);
  assert.match(html, /accept="\.pdf,\.docx,\.txt,\.md"/);
});

test('首次引导按保存、连接、运行、结果推进，结束后可重新查看', async () => {
  const preferences = new Map();
  const {get, requests, window, dashboard, tellVersion} = await page({fresh:true, preferences});
  assert.equal(get('guideToggle')['aria-expanded'], 'true');
  assert.equal(get('guideAction').href, '#manualKeywords');
  assert.equal(get('manualJobsPerKeyword').value, 3);
  assert.equal(get('manualDeliveryMode').value, 'screen_only');
  assert.equal(get('scriptStatus').dataset.status, 'missing');
  get('manualKeywords').value = '产品经理';
  get('manualForm').emit('input');
  assert.equal(get('guideAction').href, '#saveButton');
  await get('manualForm').emit('submit');
  assert.equal(requests.at(-1).data.deliveryMode, 'screen_only');
  assert.equal(requests.at(-1).data.jobsPerKeyword, 3);
  assert.equal(get('guideAction').href, '#scriptSetup');
  tellVersion('2026-12-16.3');
  assert.equal(get('guideAction').href, '#platformList');
  assert.match(get('guideStep').textContent, /登录.*开始.*只筛选/);
  dashboard.scanned = 3;
  window.emit('focus');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('guideAction').href, '/job-report');
  assert.equal(get('step4')['aria-current'], 'step');
  get('finishGuide').emit('click');
  assert.equal(get('guideToggle')['aria-expanded'], 'false');
  const reopened = await page({fresh:true, preferences});
  assert.equal(reopened.get('guideToggle')['aria-expanded'], 'false');
  reopened.get('guideToggle').emit('click');
  assert.equal(reopened.get('guideToggle')['aria-expanded'], 'true');
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
});

test('一体版首次打开仅有保存条件、登录运行、查看结果三步，切回窗口不检查外部脚本', async () => {
  assert.match(html, /<div class="install hidden" id="scriptSetup"/);
  assert.match(html, /<li id="step2" class="hidden">/);
  const {get, dashboard, window, requests} = await page({fresh:true, desktop:true, embedded:true});
  for (const id of ['scriptSetup','step2','browserHelp']) assert.ok(get(id).classes.has('hidden'), id);
  for (const id of ['guide','embeddedHelp','quitApp']) assert.ok(!get(id).classes.has('hidden'), id);
  assert.equal(get('step1')['aria-current'], 'step');
  assert.equal(get('manualDeliveryMode').value, 'screen_only');
  assert.equal(get('manualJobsPerKeyword').value, 3);
  assert.equal(window.listeners['goodjobs:ready'], undefined);
  get('manualKeywords').value = '产品经理';
  await get('manualForm').emit('submit');
  assert.equal(get('step3')['aria-current'], 'step');
  assert.equal(get('guideAction').href, '#platformList');
  assert.doesNotMatch(get('toast').textContent, /脚本|安装/);
  assert.match(get('guideStep').textContent, /登录.*开始.*只筛选/);
  assert.deepEqual(get('platformList').children.map(link => [link.href, link.target]),
    ['boss', 'zhaopin', 'job51'].map(site => ['https://' + site + '.example/', '_blank']));
  dashboard.scanned = 1;
  window.emit('focus');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('step4')['aria-current'], 'step');
  assert.equal(get('guideAction').href, '/job-report');
  assert.equal(window.versionChecks, 0);
  assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.url), ['/api/strategy/manual']);
});

test('一体版自动发送保留明确提示，退出依然需要确认', async () => {
  const {get, window, requests} = await page({desktop:true, embedded:true});
  get('manualDeliveryMode').value = 'auto';
  get('manualForm').emit('input');
  assert.match(get('guideStep').textContent, /允许真实发送/);
  await get('manualForm').emit('submit');
  assert.match(get('guideStep').textContent, /已开启自动发送.*真实打招呼或投递简历/);
  window.confirm = () => false;
  await get('quitApp').emit('click');
  assert.equal(requests.at(-1).url, '/api/strategy/manual');
  window.confirm = () => true;
  await get('quitApp').emit('click');
  assert.equal(requests.at(-1).url, '/api/quit');
});

test('外部浏览器保留安装入口和版本检测，包括未提供 embedded 的旧版服务', async () => {
  for (const embedded of [false, undefined]) {
    const {get, window} = await page({desktop:true, embedded});
    assert.ok(get('embeddedHelp').classes.has('hidden'));
    for (const id of ['scriptSetup','step2','browserHelp']) assert.ok(!get(id).classes.has('hidden'), id);
    assert.equal(get('guideAction').href, '#scriptSetup');
    assert.equal(window.versionChecks, 1);
    assert.equal(get('scriptStatus').dataset.status, 'missing');
  }
});

test('脚本检测比较实际版本，处理旧版、无效消息、先于服务端响应的回执及较新版本', async () => {
  const {get, window, tellVersion} = await page({installed:'2026-12-16.2'});
  assert.equal(get('manualJobsPerKeyword').value, 20);
  assert.equal(get('guideToggle')['aria-expanded'], 'false');
  assert.equal(get('scriptStatus').dataset.status, 'outdated');
  assert.match(get('scriptVersion').textContent,/2026-12-16\.2.*2026-12-16\.3/);
  window.listeners['goodjobs:ready']({detail:'bad'});
  tellVersion('random');
  assert.equal(get('scriptStatus').dataset.status, 'outdated');
  tellVersion('2026-12-16.10');
  assert.equal(get('scriptStatus').dataset.status, 'connected');
  assert.ok(get('installHelp').classes.has('hidden'));
  get('checkScript').emit('click');
  assert.ok(window.reloaded);
  const fallback = await page({appInfoError:true, installed:'2026-12-16.3'});
  assert.equal(fallback.get('scriptStatus').dataset.status, 'unknown');
  assert.equal(fallback.get('saveButton').disabled, false);
});

test('脚本安装回到控制台自动刷新，保留未保存的输入', async () => {
  for (const dirty of [true, false]) {
    const {get, window} = await page();
    if (dirty) get('manualForm').emit('input');
    get('installScript').emit('click');
    window.emit('focus');
    assert.equal(!!window.reloaded, !dirty);
  }
});

test('选择自动发送后，引导明确告知实际操作，旧版脚本不能显示已就绪', async () => {
  const {get, tellVersion, requests} = await page({fresh:true, installed:'2026-11-25.3'});
  get('manualKeywords').value = '运营';
  get('manualDeliveryMode').value = 'auto';
  get('manualForm').emit('input');
  assert.match(get('guideStep').textContent, /保存后将允许真实发送/);
  await get('manualForm').emit('submit');
  assert.equal(get('scriptStatus').dataset.status, 'outdated');
  assert.equal(get('guideAction').href, '#scriptSetup');
  tellVersion('2026-12-16.3');
  assert.match(get('guideStep').textContent, /已开启自动发送.*真实打招呼或投递简历/);
  assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.url), ['/api/strategy/manual']);
});

test('仅桌面版显示退出入口，确认后发送本机退出请求，保持已退出提示', async () => {
  assert.ok((await page()).get('quitApp').classes.has('hidden'));
  const {get, window, requests} = await page({desktop:true});
  assert.ok(!get('quitApp').classes.has('hidden'));
  window.confirm = text => { assert.match(text,/请先暂停/); return false; };
  await get('quitApp').emit('click');
  assert.equal(requests.some(r => r.url === '/api/quit'), false);
  window.confirm = () => true;
  await get('quitApp').emit('click');
  window.emit('focus');
  assert.equal(requests.at(-1).url,'/api/quit');
  assert.equal(requests.at(-1).method,'POST');
  assert.equal(requests.at(-1).headers['X-GoodJobs-Quit'], '1');
  assert.ok(get('consoleMain').classes.has('hidden'));
  assert.ok(get('siteHeader').classes.has('hidden'));
  assert.ok(!get('exitNotice').classes.has('hidden'));
});

test('a selected resume creates editable local weights and saves them through the same form', async () => {
  const {get, requests} = await page();
  await get('buildLocalStrategyButton').emit('click');
  assert.equal(get('localDirectionSelect').value, 'robot_vla');
  await get('rebuildLocalStrategyButton').emit('click');
  assert.equal(get('strategyStatus').textContent, '未保存');
  assert.equal(get('manualTitlePositive').value, 'VLA算法工程师:92');
  get('manualJobsPerKeyword').value = '17';
  get('manualDeliveryMode').value = 'auto';
  get('manualTitlePositive').value = 'VLA算法工程师:95';
  await get('manualForm').emit('submit');
  const saved = requests.find(call => call.url === '/api/strategy/manual').data;
  assert.equal(requests.find(r => r.url === '/api/local/build-strategy').data.previewOnly, true);
  assert.equal(saved.resumeId, 'resume-one');
  assert.equal(saved.deliveryMode, 'auto');
  assert.equal(saved.jobsPerKeyword, 17);
  assert.equal(saved.scoring.title_strong_keywords['VLA算法工程师'], 95);
  assert.equal(get('strategyStatus').textContent, '已保存');
});

test('manual editing does not bind the newest upload, platform permissions change only on save', async () => {
  const {get, requests} = await page();
  assert.equal(get('platformList').children.length, 3);
  const switches = get('autoPlatforms').children.map(label => label.children[0]);
  switches[0].checked = false;
  get('manualDeliveryMode').value = 'auto';
  await get('manualForm').emit('submit');
  assert.match(get('formMessage').textContent, /请勾选/);
  assert.equal(requests.filter(r => r.data).length, 0);
  switches[2].checked = true;
  await get('manualForm').emit('submit');
  const saved = requests.at(-1).data;
  assert.equal(saved.resumeId, null);
  assert.equal(saved.platforms.boss.enabled, false);
  assert.equal(saved.platforms.job51.enabled, true);
});

test('bad weights and a blank keyword do not erase existing settings', async () => {
  const {get, requests} = await page();
  get('manualKeywords').value = '， 、';
  await get('manualForm').emit('submit');
  assert.match(get('formMessage').textContent, /关键词/);
  get('manualKeywords').value = '销售经理';
  get('manualTitlePositive').value = '销售经理:200';
  await get('manualForm').emit('submit');
  assert.match(get('formMessage').textContent, /格式有误/);
  assert.equal(get('scoringEditor').open, true);
  assert.equal(requests.some(r => r.data), false);
});

test('editing search and skill terms replaces only their own generated weights', async () => {
  const {get, requests} = await page();
  await get('buildLocalStrategyButton').emit('click');
  await get('rebuildLocalStrategyButton').emit('click');
  get('manualKeywords').value = '产品运营';
  get('manualSkills').value = 'Excel';
  get('manualDetailNegative').value = '出差:20';
  await get('manualForm').emit('submit');
  const {scoring} = requests.at(-1).data;
  assert.deepEqual(scoring.title_strong_keywords, {'产品运营':86});
  assert.deepEqual(scoring.detail_infra_keywords, {Excel:10});
  assert.deepEqual(scoring.detail_negative_keywords, {'出差':20});
});
