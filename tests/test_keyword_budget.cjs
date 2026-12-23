const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

test('Boss tracks each search word separately and stops after all quotas', () => {
  const {createKeywordBudget} = require('../web_script.js');
  const budget = createKeywordBudget(2);
  budget.record('VLA');
  budget.record('VLA');
  assert.equal(budget.remaining('VLA'), 0);
  assert.equal(budget.remaining('具身智能'), 2);
  assert.equal(budget.next(['VLA', '具身智能'], 0), 1);
  budget.record('具身智能');
  budget.record('具身智能');
  assert.equal(budget.next(['VLA', '具身智能'], 1), -1);
});

test('other platform persists separate counts when the page reloads', () => {
  const {keywordRemaining, recordKeywordView} = require('../multi_platform_test.user.js');
  const initial = {keywordIndex: 0, totalProcessed: 0, keywordProcessed: {}};
  const afterVla = recordKeywordView(initial);
  const restored = {...afterVla, keywordIndex: 1};
  assert.equal(keywordRemaining(restored, 2), 2);
  const afterRobot = recordKeywordView(restored);
  assert.equal(keywordRemaining({...afterRobot, keywordIndex: 0}, 2), 1);
  assert.equal(afterRobot.totalProcessed, 2);
});

test('51job joins reordered results using only the exact job ID', () => {
  const {match51Job, hasFull51JobDetail} = require('../multi_platform_test.user.js');
  const jobs = [
    {externalId: '21', title: 'VLA 工程师', company: '甲科技有限公司', salary: '2-4万'},
    {externalId: '22', title: 'VLA工程师', company: '乙科技有限公司'},
  ];
  assert.equal(match51Job({externalId: '22'}, jobs), jobs[1]);
  assert.equal(match51Job({externalId: '23', title: jobs[0].title, company: jobs[0].company}, jobs), undefined);
  const card = {title: 'ＶＬＡ工程师', company: '甲科技'};
  assert.equal(match51Job(card, jobs), undefined);
  for (const detailSource of ['job_card', 'missing', 'job_card_timeout', 'search_api_summary']) {
    assert.equal(hasFull51JobDetail({detailSource, detail: '长'.repeat(90)}), false);
  }
  assert.equal(hasFull51JobDetail({detailSource: 'detail_page', detail: '短'}), false);
  assert.equal(hasFull51JobDetail({detailSource: 'search_api', detail: '岗位职责'.repeat(20)}), true);
  assert.equal(hasFull51JobDetail({detailSource: 'detail_cache', detail: '岗位职责'.repeat(20)}), true);
});

function load51JobRunner(location, window, names, installMocks = () => {}) {
  const source = fs.readFileSync(require.resolve('../multi_platform_test.user.js'), 'utf8');
  const store = new Map();
  const context = {
    window, location: new URL(location), URL, setTimeout, clearTimeout, Element: class {},
    document: {addEventListener() {}, removeEventListener() {}},
    GM_getValue: (key, fallback) => structuredClone(store.get(key) ?? fallback),
    GM_setValue: (key, val) => store.set(key, structuredClone(val)),
    GM_deleteValue: key => store.delete(key),
  };
  installMocks(context, store);
  const setup = source.slice(0, source.lastIndexOf('    (async () => {'));
  vm.runInNewContext(setup + `running = true; globalThis.api = {${names}}; })();`, context);
  return context.api;
}

test('an in-flight progress write cannot unpause the scan; resume retains the count', async () => {
  const {handleRunClick, waitIfPaused, saveState, readState} = load51JobRunner(
    'https://we.51job.com/pc/search', {}, 'handleRunClick, waitIfPaused, saveState, readState'
  );
  await saveState({active: true, paused: false, startedAt: 1, totalProcessed: 16});
  const stale = await waitIfPaused();
  await handleRunClick();
  await saveState({...stale, totalProcessed: 17});
  assert.equal((await readState()).paused, true);
  let advanced = false;
  const next = waitIfPaused().then(state => { advanced = true; return state; });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(advanced, false);
  await handleRunClick();
  assert.equal((await next).totalProcessed, 17);
});

test('51job captures two same-title cards separately and rejects the company link', async () => {
  const window = {open() { assert.fail('Capturing a title must not open a real tab'); }};
  const originalOpen = window.open;
  const {extractCard, match51Job} = load51JobRunner(
    'https://we.51job.com/pc/search', window, 'extractCard, match51Job'
  );
  function makeCard(salary, click) {
    const title = {innerText: '通用算法工程师', getAttribute: () => null, closest: () => null, click};
    const company = {innerText: '知来具身智能', getAttribute: () => null};
    const companyLink = {href: 'https://jobs.51job.com/all/coAGcGYgRm.html'};
    return {
      innerText: title.innerText,
      matches: () => false,
      getAttribute: () => null,
      querySelector: selector => selector === '.joblist-item-jobname'
        ? {querySelector: () => title, getAttribute: () => null}
        : null,
      querySelectorAll: selector => ({
        '.jname': [title], '.cname': [company], '.sal': [{innerText: salary}], 'a[href]': [companyLink]
      })[selector] || [],
    };
  }
  const first = await extractCard(makeCard('2-4万', () => {
    const popup = window.open('about:blank');
    setTimeout(() => { popup.location.href = 'https://jobs.51job.com/hangzhou-xhq/172916615.html?req=test'; }, 5);
  }), 0);
  const second = await extractCard(makeCard('3-6万', () => {
    window.open('https://jobs.51job.com/hangzhou/172916606.html');
  }), 1);
  assert.equal(first.externalId, '172916615');
  assert.equal(first.url, 'https://jobs.51job.com/hangzhou-xhq/172916615.html');
  assert.equal(second.externalId, '172916606');
  const apiJobs = [{externalId: second.externalId, detail: '另一个岗位的详情'}];
  assert.equal(match51Job(first, apiJobs), undefined);
  assert.equal(match51Job(second, apiJobs), apiJobs[0]);
  const campus = await extractCard(makeCard('2-4万', () => {
    setTimeout(() => window.open('https://xy.51job.com/job/detail'), 5);
  }), 2);
  assert.equal(campus.externalCampusUrl, 'https://xy.51job.com/job/detail');
  assert.equal(campus.url, '');
  assert.equal(window.open, originalOpen);
});

test('51job detail worker rejects a different or partial job ID', () => {
  const {detailMatchesRequest, is51JobDetailUrl} = load51JobRunner(
    'https://jobs.51job.com/hangzhou-xhq/172916615.html?req=test', {}, 'detailMatchesRequest, is51JobDetailUrl'
  );
  const request = {platform: 'job51', externalId: '172916615', createdAt: Date.now()};
  assert.equal(detailMatchesRequest({...request, url: 'https://jobs.51job.com/hangzhou-xhq/172916615.html'}), true);
  assert.equal(detailMatchesRequest({...request, url: 'https://jobs.51job.com/hangzhou/172916606.html'}), false);
  assert.equal(detailMatchesRequest({...request, externalId: '17291661', url: 'https://jobs.51job.com/hangzhou/17291661.html'}), false);
  assert.equal(is51JobDetailUrl('https://jobs.51job.com/x/172916615.html'), '');
  assert.equal(is51JobDetailUrl('https://jobs.51job.com.example.org/hangzhou/172916615.html'), '');
});

test('51job opens the exact detail page when its ID has no API description', async () => {
  const card = {
    externalId: '172916615',
    title: '通用算法工程师',
    url: 'https://jobs.51job.com/hangzhou-xhq/172916615.html',
    detailSource: 'job_card',
    detail: '卡片上的标签',
  };
  const fullDetail = '负责具身智能算法研发与真机部署。'.repeat(6);
  let closed = false;
  let listener;
  const scheduledTimers = [];
  const {saveState, fetchDetail} = load51JobRunner(
    'https://we.51job.com/pc/search', {}, 'saveState, fetchDetail', (context, store) => {
      context.setTimeout = (cb, delay) => {
        scheduledTimers.push(delay);
        return setTimeout(cb, delay);
      };
      context.GM_addValueChangeListener = (_key, callback) => {
        listener = callback;
        return 1;
      };
      context.GM_removeValueChangeListener = id => {
        assert.equal(id, 1);
        listener = undefined;
      };
      context.GM_openInTab = url => {
        const request = store.get('resumeAgent:platformTest:detailRequest');
        assert.equal(url, `${card.url}#goodjobs-detail=${request.id}`);
        queueMicrotask(() => {
          listener('response', null, {requestId: request.id, url: 'https://jobs.51job.com/hangzhou/172916606.html', detail: '错误详情'});
          listener('response', null, {requestId: request.id, url, detail: fullDetail, detailSource: 'detail_page'});
        });
        return {close() { closed = true; }};
      };
    }
  );
  await saveState({active: true});
  const detail = await fetchDetail(card, null);
  assert.equal(detail.externalId, '172916615');
  assert.equal(detail.url, card.url);
  assert.equal(detail.detail, fullDetail);
  assert.equal(detail.detailSource, 'detail_page');
  assert.equal(closed, true);
  assert.equal(listener, undefined);
  assert.deepEqual(scheduledTimers, [22000]);
});

test('51job responds when the detail text appears without timer polling', async () => {
  const fullDetail = '负责具身智能算法研发与真机部署。'.repeat(6);
  let displayed = false;
  let notify;
  let disconnected = false;
  const {read51JobDetail} = load51JobRunner(
    'https://jobs.51job.com/hangzhou/172916606.html', {}, 'read51JobDetail', context => {
      context.document = {
        title: '通用算法工程师',
        readyState: 'complete',
        querySelectorAll: selector => displayed && selector === '.job_msg' ? [{innerText: fullDetail}] : [],
        createElement: () => ({textContent: ''}),
      };
      context.MutationObserver = class {
        constructor(callback) { notify = callback; }
        observe() {}
        disconnect() { disconnected = true; }
      };
    }
  );
  const result = read51JobDetail({id: 'request', externalId: '172916606', title: '通用算法工程师'});
  displayed = true;
  notify();
  assert.equal((await result).detail, fullDetail);
  assert.equal(disconnected, true);
});

test('two platform scans keep their own counts, pause state and detail requests', async () => {
  const shared = new Map();
  const mocks = ctx => {
    ctx.GM_getValue = (key, fallback) => structuredClone(shared.get(key) ?? fallback);
    ctx.GM_setValue = (key, value) => shared.set(key, structuredClone(value));
  };
  const names = 'saveState, readState, handleRunClick, INSTANCE_ID, DETAIL_REQUEST_KEY, DETAIL_RESPONSE_KEY';
  const first = load51JobRunner('https://we.51job.com/pc/search', {}, names, mocks);
  const second = load51JobRunner('https://www.zhaopin.com/jobs', {}, names, mocks);
  assert.notEqual(first.DETAIL_REQUEST_KEY, second.DETAIL_REQUEST_KEY);
  assert.notEqual(first.DETAIL_RESPONSE_KEY, second.DETAIL_RESPONSE_KEY);
  for (const [api, count] of [[first, 5], [second, 8]]) {
    await api.saveState({active: true, startedAt: 5, paused: false, totalProcessed: count, ownerId: api.INSTANCE_ID});
  }
  await first.handleRunClick();
  assert.equal((await first.readState()).paused, true);
  assert.equal((await first.readState()).totalProcessed, 5);
  assert.equal((await second.readState()).paused, false);
  assert.equal((await second.readState()).totalProcessed, 8);
  const replacement = load51JobRunner('https://we.51job.com/pc/search', {}, names, mocks);
  await replacement.saveState({active: true, ownerId: replacement.INSTANCE_ID}, {takeOver: true});
  await assert.rejects(first.saveState({active: false}), /接管/);
  assert.equal((await replacement.readState()).active, true);
});

test('only a recent planned navigation to the correct search page resumes a task', () => {
  const state = {active: true, phase: 'collect', pendingNavigation: true, updatedAt: Date.now(), currentKeyword: 'VLA'};
  for (const page of ['https://we.51job.com/pc/search?keyword=VLA', 'https://www.zhaopin.com/jobs?kw=VLA']) {
    const {canContinueNavigation} = load51JobRunner(page, {}, 'canContinueNavigation');
    assert.equal(canContinueNavigation(state), true);
    for (const change of [{active:false}, {pendingNavigation:false}, {updatedAt:1}, {currentKeyword:'Python'}]) {
      assert.equal(canContinueNavigation({...state, ...change}), false);
    }
  }
  for (const page of ['https://www.51job.com/?keyword=VLA', 'https://www.zhaopin.com/jobdetail/11.htm?kw=VLA']) {
    assert.equal(load51JobRunner(page, {}, 'canContinueNavigation').canContinueNavigation(state), false);
  }
});

test('both platforms reject card excerpts, incomplete detail, access failures and mismatched jobs', () => {
  for (const [page, detailSource] of [
    ['https://we.51job.com/pc/search', 'search_api'], ['https://www.zhaopin.com/jobs', 'inline_detail_panel'],
  ]) {
    const {canScoreDetail} = load51JobRunner(page, {}, 'canScoreDetail');
    const job = {detailSource, detail: '岗位职责和任职要求'.repeat(10), externalId: '1122334'};
    assert.equal(canScoreDetail(job), true);
    for (const change of [{detailSource:'job_card'}, {detailSource:'job_card_timeout'}, {detail:'短'},
      {detailIssue:'detail_access_blocked'}, {detailIssue:'detail_identity_mismatch'}]) {
      assert.equal(canScoreDetail({...job, ...change}), false);
    }
    if (detailSource === 'search_api') assert.equal(canScoreDetail({...job, externalId: ''}), false);
  }
});

test('a pause during live authorization invalidates the old plan even after a quick resume', async () => {
  let attempts = 0;
  const runner = load51JobRunner('https://www.zhaopin.com/jobs?kw=VLA', {},
    'confirmCurrentPlan, saveState, handleRunClick', context => {
      context.GM_xmlhttpRequest = async ({onload}) => {
        attempts++;
        const allowExecute = attempts === 1;
        if (allowExecute) {
          await runner.handleRunClick();
          await runner.handleRunClick();
        }
        onload({status:200, responseText:JSON.stringify({allowExecute})});
      };
    });
  await runner.saveState({active:true, currentKeyword:'VLA', startedAt:1});
  await assert.rejects(runner.confirmCurrentPlan({}, {}), /发送条件已改变/);
  assert.equal(attempts, 2);
});

test('same keyword in a different city cannot take over a pending search', () => {
  const page = 'https://www.zhaopin.com/jobs?kw=AI&jl=500';
  const {canContinueNavigation} = load51JobRunner(page, {}, 'canContinueNavigation');
  const state = {active:true, phase:'collect', pendingNavigation:true, updatedAt:Date.now(), currentKeyword:'AI'};
  assert.equal(canContinueNavigation({...state, navigationTarget:page.replace('500','600')}), false);
  assert.equal(canContinueNavigation({...state, navigationTarget:page}), true);
});
