const assert = require('node:assert/strict');
const test = require('node:test');

test('Boss tracks each search word separately and stops after all quotas', () => {
  const {createKeywordBudget} = require('./web_script.js');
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
  const {keywordRemaining, recordKeywordView} = require('./multi_platform_test.user.js');
  const initial = {keywordIndex: 0, totalProcessed: 0, keywordProcessed: {}};
  const afterVla = recordKeywordView(initial);
  const restored = {...afterVla, keywordIndex: 1};
  assert.equal(keywordRemaining(restored, 2), 2);
  const afterRobot = recordKeywordView(restored);
  assert.equal(keywordRemaining({...afterRobot, keywordIndex: 0}, 2), 1);
  assert.equal(afterRobot.totalProcessed, 2);
});

test('Zhaopin waits briefly for the platform to prefill its greeting', async () => {
  const {waitForPlatformGreeting} = require('./multi_platform_test.user.js');
  const input = {value: ''};
  setTimeout(() => { input.value = '平台默认招呼语'; }, 10);
  assert.equal(await waitForPlatformGreeting(input, 100), '平台默认招呼语');
  assert.equal(await waitForPlatformGreeting({value: ''}, 15), '');
});

test('51job joins reordered results by job ID or unique employer and title', () => {
  const {match51Job, hasFull51JobDetail} = require('./multi_platform_test.user.js');
  const jobs = [
    {externalId: '21', title: 'VLA 工程师', company: '甲科技有限公司', shortCompany: '甲科技'},
    {externalId: '22', title: 'VLA工程师', company: '乙科技有限公司'},
  ];
  assert.equal(match51Job({externalId: '22'}, jobs), jobs[1]);
  assert.equal(match51Job({externalId: '23', title: jobs[0].title, company: jobs[0].company}, jobs), undefined);
  const card = {title: 'ＶＬＡ工程师', company: '甲科技'};
  assert.equal(match51Job(card, jobs), jobs[0]);
  assert.equal(match51Job(card, [...jobs, {...jobs[0], externalId: '24'}]), undefined);
  assert.equal(match51Job({...card, company: ''}, jobs), undefined);
  for (const detailSource of ['job_card', 'missing', 'job_card_timeout', 'search_api_summary']) {
    assert.equal(hasFull51JobDetail({detailSource, detail: '长'.repeat(90)}), false);
  }
  assert.equal(hasFull51JobDetail({detailSource: 'detail_page', detail: '短'}), false);
  assert.equal(hasFull51JobDetail({detailSource: 'search_api', detail: '岗位职责'.repeat(20)}), true);
});

test('an in-flight progress write cannot unpause the scan; resume retains the count', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('./multi_platform_test.user.js'), 'utf8');
  const store = new Map();
  const context = {
    window: {}, location: new URL('https://we.51job.com/pc/search'), URL, setTimeout,
    GM_getValue: (key, fallback) => structuredClone(store.get(key) ?? fallback),
    GM_setValue: (key, val) => store.set(key, structuredClone(val)),
  };
  const setup = source.slice(0, source.lastIndexOf('    (async () => {'));
  vm.runInNewContext(setup + 'running = true; globalThis.api = {handleRunClick, waitIfPaused, saveState, readState}; })();', context);
  const {handleRunClick, waitIfPaused, saveState, readState} = context.api;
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
