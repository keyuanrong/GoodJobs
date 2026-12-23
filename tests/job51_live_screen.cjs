// Opt-in only: node tests/job51_live_screen.cjs --live
// Exercise the macOS build against the public search page with a fresh, signed-out profile.
const {_electron: electron} = require('playwright');
const assert = require('node:assert/strict');
const {mkdtempSync, readFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {resolve, join} = require('node:path');

const words = ['VLA 算法工程师', '具身智能算法工程师', '机器人学习算法工程师'];
const perKeyword = 3;
const total = perKeyword * words.length;

async function check() {
  assert.equal(process.platform, 'darwin');
  const dir = mkdtempSync(join(tmpdir(), 'goodjobs-job51-'));
  let app;
  try {
    app = await electron.launch({
      executablePath:resolve(__dirname, '../dist/GoodJobs.app/Contents/MacOS/GoodJobs'),
      cwd:dir, timeout:45000,
      env:{...process.env, HOME:dir, GOODJOBS_TEST_PROFILE:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir},
    });
    const page = await app.firstWindow();
    await page.waitForSelector('#saveButton:enabled');
    await page.fill('#manualKeywords', words.join('\n'));
    await page.fill('#manualJobsPerKeyword', String(perKeyword));
    await page.selectOption('#manualDeliveryMode', 'screen_only');
    await page.click('#saveButton');
    await page.waitForSelector('#guideAction[href="#platformList"]');
    const mode = await page.evaluate(async () => {
      const config = await (await fetch('/client-config')).json();
      return [config.executionMode, config.deliveryMode];
    });
    assert.deepEqual(mode, ['test', 'screen_only']);
    await app.evaluate(({session}) => {
      globalThis.blocked = 0;
      session.fromPartition('persist:job51').webRequest.onBeforeRequest((request, callback) => {
        const cancel = /apply|submitresume|sendresume|deliver|jobpost|job-apply/i.test(new URL(request.url).pathname);
        if (cancel) globalThis.blocked++;
        callback({cancel});
      });
    });
    const [tab] = await Promise.all([
      app.waitForEvent('window'), page.locator('#platformList a[href*="51job.com"]').click(),
    ]);
    // Compare each result with this keyword's actual site response, independent of row order.
    const results = new Map();
    tab.on('response', async response => {
      const url = new URL(response.url());
      if (url.origin !== 'https://we.51job.com' || url.pathname !== '/api/job/search-pc'
          || response.request().resourceType() !== 'xhr') return;
      const data = await response.json().catch(() => null);
      const jobs = data?.resultbody?.job?.items;
      if (Array.isArray(jobs)) {
        console.log(url.searchParams.get('keyword'), jobs.length);
        results.set(url.searchParams.get('keyword'), new Map(jobs.map(job => [String(job.jobId), job])));
      }
    });
    await tab.getByText('开始', {exact:true}).first().waitFor();
    await tab.getByText('开始', {exact:true}).first().click();
    await tab.waitForFunction(() => /全部关键词.*完成|任务已停止|运行停止|运行出错/.test(document.body?.innerText),
      null, {timeout:200000, polling:500});
    const log = (await tab.locator('body').innerText()).split('--程序启动--').pop();
    assert.match(log, new RegExp('全部关键词测试完成：已检查 ' + total + ' 个岗位'));
    const stats = await page.evaluate(() => fetch('/api/dashboard').then(r => r.json()));
    assert.deepEqual([stats.scored, stats.greetings, stats.applied, stats.unconfirmed], [total, 0, 0, 0]);
    assert.equal(await app.evaluate(() => globalThis.blocked), 0);
    const file = join(dir, 'Library/Application Support/GoodJobs/job_actions.jsonl');
    const logs = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const planned = logs.filter(entry => entry.action === 'platform_test_planned');
    assert.equal(planned.length, total);
    assert.deepEqual(logs.filter(e => e.action === 'job51_search_api_succeeded').map(e => e.keyword), words);
    for (const [index, entry] of planned.entries()) {
      const keyword = words[Math.floor(index / perKeyword)];
      const job = results.get(keyword)?.get(entry.externalId);
      assert.match(entry.externalId, /^\d+$/);
      assert.equal(job?.jobName, entry.title);
      assert.ok([job.fullCompanyName, job.companyName].includes(entry.company));
      assert.equal(entry.detailSource, 'search_api');
      assert.ok(entry.detailLength >= 40 && Number.isFinite(entry.score));
    }
    console.log('51job live screen OK', {scored:stats.scored, unique:new Set(planned.map(e => e.externalId)).size,
      greetings:stats.greetings, applied:stats.applied, unconfirmed:stats.unconfirmed});
  } finally {
    if (app) await app.close().catch(() => {});
    rmSync(dir, {recursive:true, force:true});
  }
}

if (require.main === module && process.argv.includes('--live')) {
  check().catch(error => { console.error(error); process.exitCode = 1; });
}
