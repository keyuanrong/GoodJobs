// Tests a fresh copy of the distribution. All recruiting-site traffic is served from fixtures.
const {chromium} = require('playwright');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {resolve, join} = require('node:path');
const assert = require('node:assert/strict');

const root = resolve(__dirname, '..');
const job = '前端工程师';
const company = '示例技术公司';
const desc = '负责网页和移动端的产品开发，使用 TypeScript 和 React，参与设计评审、组件设计和页面体验优化。';
const sites = {
  'www.zhipin.com': `<input name="query"><button class="search-btn">搜索</button>
    <div class="rec-job-list"><div class="job-card-box">
      <a href="/job_detail/demo.html" class="job-name">${job}</a><span class="company-name">${company}</span></div></div>`,
  'we.51job.com': `<div class="joblist-item" data-job-id="101">
    <div class="joblist-item-jobname"><a class="jname" href="https://jobs.51job.com/shanghai/101.html">${job}</a></div>
    <span class="cname">${company}</span><span class="sal">2-4万</span><button>立即投递</button></div>`,
  'www.zhaopin.com': `<div class="job-card"><div class="job-card__name">${job}</div>
    <div class="job-card__company-name">${company}</div></div>
    <div class="job-detail-summary"><div class="job-detail-summary__title-text">${job}</div>
    <div class="job-detail-summary__company-name">${company}</div><button>立即投递</button></div>
    <div class="job-detail-modules__detail"><div class="job-detail-card__body">${desc}</div></div>
    <a class="job-detail-view-more" href="/jobdetail/CC100J102.htm">详情</a>`,
};
const detail = `<div class="name"><h1>${job}</h1></div><div class="job-sec-text">${desc}</div>
  <div class="job-detail-company"><div class="company-name">${company}</div></div><button class="btn-startchat">立即沟通</button>`;
const serve = `
from zipfile import ZipFile
import os, sys, socket
with ZipFile(sys.argv[1]) as f:
    f.extractall()
os.chdir("GoodJobs")
import main, uvicorn
main.Config.job_score_delay_base_ms = main.Config.job_score_delay_jitter_ms = 0
main.Config.frontend["manualFilterWaitMs"] = 0
sock=socket.socket()
sock.bind(("127.0.0.1",0))
print(sock.getsockname()[1], flush=True)
try:
    uvicorn.Server(uvicorn.Config(main.app, log_level="error")).run(sockets=[sock])
except KeyboardInterrupt:
    pass
`;

async function check() {
  const dir = mkdtempSync(join(tmpdir(), 'goodjobs-smoke-'));
  const server = spawn(process.env.PYTHON || 'python', ['-c', serve, join(root, 'dist/GoodJobs.zip')],
    {cwd:dir, stdio:['ignore', 'pipe', 'inherit']});
  let browser;
  try {
    const port = await Promise.race([once(server.stdout,'data').then(([msg]) => Number(msg.toString().trim())),
      once(server,'exit').then(() => { throw new Error('Console did not start'); })]);
    const base = 'http://127.0.0.1:' + port;
    browser = await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    const context = await browser.newContext({viewport:{width:1350,height:1100},serviceWorkers:'block'});
    const errors = [];
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    const scored = [];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === base) return route.continue();
      if (url.hostname === 'we.51job.com' && url.pathname === '/api/job/search-pc') {
        return route.fulfill({json:{status:'1',resultbody:{job:{items:[{jobId:101,jobDescribe:desc,companyName:company}]}}}});
      }
      if (route.request().resourceType() !== 'document' || !sites[url.hostname]) return route.abort();
      const body = url.pathname === '/job_detail/demo.html' ? detail : sites[url.hostname];
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!DOCTYPE html><body>' + body + '</body>'});
    });
    const page = await context.newPage();
    await page.goto(base);
    await page.waitForSelector('#saveButton:enabled');
    assert.equal(await page.locator('#manualDeliveryMode').inputValue(),'screen_only');
    assert.equal(await page.locator('#autoSettings').isVisible(),false);
    assert.equal(await page.locator('.platform-item').count(),3);
    if (process.env.PREVIEW_DIR) await page.screenshot({path:join(process.env.PREVIEW_DIR,'console.png'),fullPage:false});
    await page.setViewportSize({width:375,height:770});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
    await page.locator('#manualKeywords').fill(job);
    await page.locator('#manualJobsPerKeyword').fill('1');
    await page.locator('#saveButton').click();
    await page.getByText('已保存',{exact:true}).waitFor();
    await page.reload();
    await page.waitForSelector('#saveButton:enabled');
    assert.equal(await page.locator('#manualKeywords').inputValue(), job);
    await page.locator('#resumeDetails summary').click();
    await page.locator('#resumeFile').setInputFiles({name:'demo.txt',mimeType:'text/plain',buffer:Buffer.from(desc)});
    await page.locator('#buildLocalStrategyButton').click();
    await page.locator('#rebuildLocalStrategyButton').click();
    await page.waitForSelector('#resumeDetails:not([open])');
    assert.equal(await page.locator('#strategyStatus').innerText(),'未保存');
    const get = path => fetch(base + path).then(r=>r.json());
    assert.deepEqual((await get('/client-config')).tags,[job]);
    await page.locator('#manualDeliveryMode').selectOption('auto');
    assert.equal(await page.locator('#autoSettings').isVisible(),true);
    assert.equal((await get('/client-config')).executionMode,'test');
    console.log('Console: desktop, mobile, persistence, upload and local draft OK');

    const source = await fetch(base + '/goodjobs.user.js').then(r=>r.text());
    assert.match(source,/^\/\/ ==UserScript==/);
    await context.exposeFunction('localRequest', async ({url,method,data})=>{
      const path = new URL(url).pathname;
      if (path === '/get-job-score') scored.push(JSON.parse(data));
      const r = await fetch(base+path,{method,body:data || undefined,headers:{'Content-Type':'application/json'}});
      return {status:r.status,responseText:await r.text()};
    });
    await context.addInitScript(({source})=>{
      const map = new Map();
      window.GM_getValue = (k,v) => map.get(k) ?? v;
      window.GM_setValue = (k,v) => map.set(k,structuredClone(v));
      window.GM_deleteValue = k => map.delete(k);
      window.GM_xmlhttpRequest = ({url,method,data,onload,onerror}) => window.localRequest({url,method,data}).then(onload,onerror);
      window.addEventListener('DOMContentLoaded', ()=>{
        window.contacts = 0;
        document.addEventListener('click', e=>{ if (/^立即(投递|沟通)$/.test(e.target.innerText)) window.contacts++; }, true);
        const tag = document.createElement('script');
        tag.textContent = source;
        document.body.appendChild(tag);
      });
    },{source});
    const search = {
      boss:'https://www.zhipin.com/web/geek/job?query=',
      job51:'https://we.51job.com/pc/search?keyword=',
      zhaopin:'https://www.zhaopin.com/jobs?kw=',
    };
    for (const [platform, link] of Object.entries(search)) {
      const tab = await context.newPage();
      await tab.goto(link+encodeURIComponent(job));
      try {
        await tab.getByText('开始',{exact:true}).first().click({timeout:4000});
        await tab.waitForFunction(() => /搜索完成|全部关键词.*完成/.test(document.body.innerText),null,{timeout:8000});
      } catch (e) {
        console.error(await tab.locator('body').innerText(),errors);
        throw e;
      }
      assert.equal(await tab.evaluate(() => window.contacts),0);
      assert.equal(scored.at(-1).platform, platform);
      assert.equal(scored.at(-1).detail, desc);
      assert.equal(scored.at(-1).company, company);
      console.log(platform, 'scanned 1, no contact');
    }
    const metrics = await get('/api/dashboard');
    assert.deepEqual([metrics.scanned,metrics.scored,metrics.recommended,metrics.greeted],[3,3,3,0]);
    assert.deepEqual(errors,[]);
    console.log('Integrated offline scan and report OK');

    // Switch only this throwaway server. Each fixture has its own title for seven-day deduplication.
    const saved = await fetch(base + '/api/strategy/manual', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({searchKeywords:[job], jobsPerKeyword:1, deliveryMode:'auto',
        platforms:{boss:{enabled:false}, job51:{enabled:true}, zhaopin:{enabled:true}}}),
    });
    assert.equal(saved.ok,true);
    const scenarios = [
      {platform:'job51', status:'已申请', sent:1},
      {platform:'job51', role:'alert', message:'没有投递成功', sent:0},
      {platform:'zhaopin', status:'已投递', sent:1},
      {platform:'zhaopin', status:'继续沟通', role:'dialog', message:'请选择简历', sent:0},
    ];
    const results = await Promise.all(scenarios.map(async (scenario, index) => {
      const tab = await context.newPage();
      await tab.goto(search[scenario.platform] + encodeURIComponent(job));
      await tab.evaluate(({title, status, role, message}) => {
        for (const node of document.querySelectorAll('.jname,.job-card__name,.job-detail-summary__title-text')) {
          node.textContent = title;
        }
        const button = document.querySelector('.joblist-item button,.job-detail-summary button');
        window.applyClicks = 0;
        button.addEventListener('click', () => {
          window.applyClicks++;
          if (status) button.textContent = status;
          if (role) {
            const notice = document.createElement('div');
            notice.setAttribute('role', role);
            notice.textContent = message;
            document.body.appendChild(notice);
          }
        });
      }, {...scenario, title:job + index});
      await tab.getByText('开始',{exact:true}).first().click({timeout:4000});
      const key = 'resumeAgent:platformTest:runState:' + scenario.platform;
      await tab.waitForFunction(key => window.GM_getValue(key)?.active === false, key, {timeout:25000, polling:100});
      const result = await tab.evaluate(key => [window.applyClicks, window.GM_getValue(key).liveSent], key);
      console.log(scenario.platform, scenario.message || scenario.status, 'clicks and confirmed', result);
      return result;
    }));
    assert.deepEqual(results, scenarios.map(({sent}) => [1, sent]));
    const summary = await get('/api/dashboard');
    assert.deepEqual([summary.greeted, summary.greetings, summary.applied, summary.unconfirmed], [2, 0, 2, 2]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.locator('#incompleteNotice').filter({hasText:'2 次投递待核对'}).waitFor({timeout:4000});
    assert.equal(await page.locator('#metricApplied').innerText(),'2');
    assert.equal(await page.locator('#metricGreetings').innerText(),'0');
    await page.goto(base + '/job-report');
    const outcomes = await page.locator('#rows td:last-child').allTextContents();
    assert.equal(outcomes.filter(value => value === '已投递').length, 2);
    assert.equal(outcomes.filter(value => value.startsWith('投递结果待核对')).length, 2);
    assert.deepEqual(errors,[]);
    console.log('Integrated offline applications and receipts OK');
  } finally {
    await browser?.close();
    if (server.exitCode === null) { server.kill('SIGINT'); await once(server,'exit'); }
    rmSync(dir,{recursive:true,force:true});
  }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
