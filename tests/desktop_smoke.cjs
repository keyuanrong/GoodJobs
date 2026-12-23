// Exercise the distributed Electron application, its real isolated preloads and
// its own backend. Only the recruiting sites are simulated, inside Electron.
const {_electron: electron} = require('playwright');
const {execFileSync} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {resolve, join} = require('node:path');
const assert = require('node:assert/strict');

const win = process.platform === 'win32';
const archive = resolve(__dirname, '../dist', win ? 'GoodJobs-Windows-x64.zip' : 'GoodJobs-macOS-' + process.arch + '.zip');
const job = '前端工程师';
const company = '示例技术公司';
const description = '负责网页和移动端的产品开发，使用 TypeScript 和 React，参与设计评审、组件设计和页面体验优化。';
const sites = {
  boss: {home:'www.zhipin.com', search:'www.zhipin.com/web/geek/job', param:'query'},
  job51: {home:'www.51job.com', search:'we.51job.com/pc/search', param:'keyword'},
  zhaopin: {home:'www.zhaopin.com', search:'www.zhaopin.com/jobs', param:'kw'},
};
const pages = {
  'www.zhipin.com/web/geek/job': `<input name="query"><button class="search-btn">搜索</button>
    <script>document.querySelector('.search-btn').onclick = () => {
      history.replaceState(null, '', '?query=' + encodeURIComponent(document.querySelector('input').value));
    };</script>
    <div class="rec-job-list"><div class="job-card-box">
      <a href="/job_detail/demo.html" class="job-name">${job}</a><span class="company-name">${company}</span>
    </div></div>`,
  'www.zhipin.com/job_detail/demo.html': `<div class="name"><h1>${job}</h1></div>
    <div class="job-sec-text">${description}</div><div class="job-detail-company">
    <div class="company-name">${company}</div></div>
    <button class="btn-startchat" data-url="/should-not-contact" redirect-url="/should-not-chat">立即沟通</button>`,
  'www.51job.com/': '前程无忧首页',
  'we.51job.com/pc/search': `<div class="joblist-item">
    <div class="joblist-item-job" sensorsdata='{"jobId":"101","jobTitle":"${job}","jobSalary":"2-4万"}'>
      <div class="joblist-item-jobname"><span class="jname">${job}</span></div>
      <span class="cname">${company}</span><span class="sal">2-4万</span><button>立即投递</button>
    </div></div>
    <script>
      function search(attempt) {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/job/search-pc?keyword=' + encodeURIComponent('${job}') + '&pageNum=1&mock=' + attempt);
        if (attempt === 1) xhr.onload = () => search(2);
        xhr.send();
      }
      search(1);
    </script>`,
  'www.zhaopin.com/': '智联首页',
  'www.zhaopin.com/jobs': `<div class="job-card"><div class="job-card__name">${job}</div>
    <div class="job-card__company-name">${company}</div></div>
    <div class="job-detail-summary"><div class="job-detail-summary__title-text">${job}</div>
    <div class="job-detail-summary__company-name">${company}</div><button>立即投递</button></div>
    <div class="job-detail-modules__detail"><div class="job-detail-card__body">${description}</div></div>
    <a class="job-detail-view-more" href="/jobdetail/CC100J102.htm">详情</a>`,
};
// After a restart also exercise the adapters' off-screen detail windows.
// The job numbers differ from the cached search API result on purpose.
const detailPages = {
  ...pages,
  'we.51job.com/pc/search': `<div class="joblist-item" data-job-id="205">
    <div class="joblist-item-jobname"><a class="jname" href="https://jobs.51job.com/shanghai/205.html">${job}</a></div>
    <span class="cname">${company}</span><span class="sal">2-4万</span></div>`,
  'jobs.51job.com/shanghai/205.html': `<div class="cn"><h1>${job}</h1><div class="cname">${company}</div></div>
    <div class="job_msg">岗位职责：${description}</div><button>立即投递</button>`,
  'www.zhaopin.com/jobs': `<a class="job-card" href="/jobdetail/CC100J206.htm">
    <div class="job-card__name">${job}</div><div class="job-card__company-name">${company}</div></a>`,
  'www.zhaopin.com/jobdetail/CC100J206.htm': `<h1>${job}</h1>
    <div class="job-detail-summary__company-name">${company}</div>
    <div class="job-detail-modules__detail"><div class="job-detail-card__body">${description.repeat(3)}</div></div>
    <button>立即投递</button>`,
};

function extract(target) {
  if (win) {
    execFileSync('powershell.exe', ['-NoProfile','-Command',
      'Expand-Archive -LiteralPath $env:ARCHIVE -DestinationPath $env:TARGET'],
    {env:{...process.env,ARCHIVE:archive,TARGET:target}});
    return join(target,'GoodJobs/GoodJobs.exe');
  }
  execFileSync('ditto',['-x','-k',archive,target]);
  const bundle = join(target,'GoodJobs/GoodJobs.app');
  execFileSync('codesign',['--verify','--strict','--deep',bundle]);
  return join(bundle,'Contents/MacOS/GoodJobs');
}

async function prepare(app, fixtures = pages) {
  // Register these before opening any platform. No pass-through to real HTTPS.
  await app.evaluate(({session}, {pages, platforms, description, company}) => {
    globalThis.smokeRequests = [];
    for (const platform of platforms) {
      const partition = session.fromPartition('persist:' + platform);
      partition.protocol.handle('https', request => {
        const url = new URL(request.url);
        const path = url.host + url.pathname;
        globalThis.smokeRequests.push({platform, path, method:request.method});
        if (path === 'we.51job.com/api/job/search-pc') {
          if (url.searchParams.get('mock') !== '2') return new Response('<html></html>');
          return Response.json({status:'1',resultbody:{job:{items:[
            {jobId:101,jobDescribe:description,companyName:company},
          ]}}});
        }
        if (!Object.hasOwn(pages,path)) return new Response('',{status:404});
        const body = '<!doctype html><meta charset="utf-8"><body data-fixture="' + platform + '">'
          + '<script>document.addEventListener("click",e=>{if (/^立即(沟通|投递)$/.test(e.target.innerText)) '
          + 'localStorage.setItem("contactAttempt","yes")},true)</script>' + pages[path] + '</body>';
        return new Response(body,{headers:{'Content-Type':'text/html; charset=utf-8'}});
      });
    }
  }, {pages:fixtures,platforms:Object.keys(sites),description,company});
  const page = await app.firstWindow({timeout:30000});
  page.setDefaultTimeout(10000);
  await page.waitForSelector('#saveButton:enabled');
  assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\//);
  const url = new URL('/api/product-config', page.url());
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{'X-GoodJobs-Session':'bad-ticket'}})).status,403);
  assert.ok(await page.locator('#embeddedHelp').isVisible());
  assert.equal(await page.locator('#quitApp, #exitNotice').count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(), /油猴|Tampermonkey|连接脚本|安装或更新脚本/);
  assert.equal(await page.locator('.platform-item').count(),3);
  return page;
}

async function openPlatform(app, page, platform) {
  const [tab] = await Promise.all([
    app.waitForEvent('window',{timeout:15000}),
    page.locator('#platformList a[href^="https://' + sites[platform].home + '/"]').click(),
  ]);
  await tab.waitForSelector('body[data-fixture="' + platform + '"]',{timeout:10000});
  await tab.getByText('开始',{exact:true}).first().waitFor({timeout:10000});
  // The preload must not expose local filesystem or its privileged bridge to site scripts.
  assert.deepEqual(await tab.evaluate(() => [typeof window.require,typeof window.GM_xmlhttpRequest]),
    ['undefined','undefined']);
  return tab;
}

async function scan(platform, tab) {
  try {
    await tab.getByText('开始',{exact:true}).first().click();
    const {param,search} = sites[platform];
    await tab.waitForURL(url => url.host + url.pathname === search && url.searchParams.get(param) === job,
      {timeout:15000});
    await tab.waitForFunction(() => /搜索完成|全部关键词.*完成|任务已停止|运行停止/.test(document.body.innerText),
      null,{timeout:60000,polling:250});
    const log = await tab.locator('body').innerText();
    if (process.env.TRACE_SMOKE) console.log('scan',platform,log);
    assert.match(log,/搜索完成，共查看 1 个岗位|全部关键词测试完成：已检查 1 个岗位/);
    assert.doesNotMatch(log,/超时|信息不足，未评分|未找到与当前卡片对应的接口详情/);
    if (platform !== 'boss') assert.match(log,/页面已加载，继续当前任务/);
    assert.equal(await tab.evaluate(() => localStorage.getItem('contactAttempt')),null);
    console.log(platform,'scanned one job in the packaged window');
  } catch (error) {
    console.error(platform,tab.url(),await tab.locator('body').innerText({timeout:2000}).catch(()=>'window closed'));
    throw error;
  }
}

async function checkUnsavedClose(app, page) {
  await page.fill('#manualKeywords','未保存的岗位');
  // Dismiss Chromium's automation dialog so Electron receives the unload veto.
  page.on('dialog', prompt => prompt.dismiss().catch(() => {}));
  await app.evaluate(({dialog}) => {
    globalThis.closePrompts = [];
    dialog.showMessageBoxSync = (_win, options) => {
      globalThis.closePrompts.push(options);
      return globalThis.discardChanges ? 1 : 0;
    };
  });
  for (const quit of [false, true]) {
    const prompt = await app.evaluate(({app, BrowserWindow}, quit) => {
      const win = BrowserWindow.getAllWindows()[0];
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Missing close prompt')), 5000);
        win.webContents.once('will-prevent-unload', () => {
          clearTimeout(timeout);
          resolve(globalThis.closePrompts.at(-1));
        });
        if (quit) app.quit();
        else win.close();
      });
    }, quit);
    assert.deepEqual(prompt.buttons,['取消','放弃修改并退出']);
    assert.equal(prompt.defaultId,0);
    assert.equal(prompt.cancelId,0);
    assert.equal(await page.inputValue('#manualKeywords'),'未保存的岗位');
    assert.equal(await page.evaluate(async () => (await fetch('/api/app-info')).status),200);
  }
  const closed = app.waitForEvent('close',{timeout:10000});
  await app.evaluate(({BrowserWindow}) => {
    globalThis.discardChanges = true;
    BrowserWindow.getAllWindows()[0].close();
  });
  await closed;
}

async function check() {
  const dir = mkdtempSync(join(tmpdir(),'GoodJobs 测试 '));
  let app;
  try {
    const executablePath = extract(join(dir,'测试 解压'));
    const env = {...process.env,HOME:dir,LOCALAPPDATA:dir,USERPROFILE:dir,APPDATA:dir,GOODJOBS_TEST_PROFILE:dir};
    if (!win) env.PATH = '/usr/bin:/bin';
    // An incorrect partition or an unhandled request must also fail offline.
    const start = () => electron.launch({executablePath,cwd:dir,env,timeout:45000,args:[
      '--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ]});
    app = await start();
    if (process.env.TRACE_SMOKE) {
      app.on('window', w => {
        w.on('console', m => { if (m.type()==='error') console.log('mock page error',m.text().slice(0,360)); });
        w.on('pageerror', e => console.log('mock page error',e.message));
      });
    }
    try {
      await checkUnsavedClose(app, await prepare(app));
    } catch (error) {
      // A failed cancellation assertion can leave the test window refusing to close.
      await app.evaluate(({app}) => app.exit(1)).catch(() => {});
      app = null;
      throw error;
    }
    app = await start();
    const page = await prepare(app);
    assert.notEqual(await page.inputValue('#manualKeywords'),'未保存的岗位');
    await page.waitForSelector('#step1[aria-current=step]');
    assert.equal(await page.locator('#guide li:visible').count(),3);
    assert.equal(await page.locator('#manualJobsPerKeyword').inputValue(),'3');
    assert.equal(await page.locator('#manualDeliveryMode').inputValue(),'screen_only');
    if (process.env.PREVIEW_DIR) await page.screenshot({path:join(process.env.PREVIEW_DIR,'console.png'),fullPage:true,scale:'css'});
    await page.fill('#manualKeywords',job);
    await page.fill('#manualJobsPerKeyword','1');
    await page.click('#saveButton');
    await page.waitForSelector('#guideAction[href="#platformList"]');
    const tabs = {};
    for (const platform of Object.keys(sites)) tabs[platform] = await openPlatform(app,page,platform);
    await tabs.boss.evaluate(() => localStorage.setItem('testLogin','fixture'));
    await Promise.all(Object.entries(tabs).map(([platform,tab]) => scan(platform,tab)));
    const requests = await app.evaluate(() => globalThis.smokeRequests);
    assert.ok(requests.some(r => r.platform === 'boss' && r.path === 'www.zhipin.com/job_detail/demo.html'));
    assert.equal(requests.filter(r => r.platform === 'job51' && r.path === 'we.51job.com/api/job/search-pc').length, 2);
    assert.deepEqual(requests.filter(r => r.method !== 'GET' || r.path.includes('should-not-')),[]);
    const metrics = await page.evaluate(() => fetch('/api/dashboard').then(r=>r.json()));
    assert.deepEqual([metrics.scanned,metrics.scored,metrics.recommended,metrics.greetings,metrics.applied,metrics.unconfirmed],
      [3,3,3,0,0,0]);
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForSelector('#step4[aria-current=step]');
    await page.click('#finishGuide');
    const cleanClose = app.waitForEvent('close',{timeout:10000});
    await app.evaluate(({BrowserWindow}) => {
      BrowserWindow.getAllWindows().find(w => new URL(w.webContents.getURL()).hostname === '127.0.0.1').close();
    });
    await cleanClose;
    app = await start();
    const restored = await prepare(app, detailPages);
    assert.equal(await restored.inputValue('#manualKeywords'),job);
    assert.equal(await restored.inputValue('#manualJobsPerKeyword'),'1');
    assert.equal(await restored.inputValue('#manualDeliveryMode'),'screen_only');
    await restored.locator('#metricScored').filter({hasText:/^3$/}).waitFor();
    const boss = await openPlatform(app,restored,'boss');
    assert.equal(await boss.evaluate(() => localStorage.getItem('testLogin')),'fixture');
    const job51 = await openPlatform(app,restored,'job51');
    const zhaopin = await openPlatform(app,restored,'zhaopin');
    await Promise.all([scan('job51',job51),scan('zhaopin',zhaopin)]);
    const next = await app.evaluate(() => globalThis.smokeRequests);
    for (const path of ['jobs.51job.com/shanghai/205.html','www.zhaopin.com/jobdetail/CC100J206.htm']) {
      assert.ok(next.some(r => r.path === path), 'missing detail ' + path);
    }
    assert.deepEqual(next.filter(r => r.method !== 'GET' || r.path.includes('should-not-')),[]);
    const stats = await restored.evaluate(() => fetch('/api/dashboard').then(r=>r.json()));
    assert.deepEqual([stats.scanned,stats.scored,stats.recommended,stats.greetings,stats.applied,stats.unconfirmed],
      [5,5,5,0,0,0]);
    const closed = app.waitForEvent('close',{timeout:15000});
    await app.evaluate(({app}) => app.quit());
    await closed;
    app = null;
    console.log('Embedded desktop OK: 3-step guide, real preloads, 5 offline scans, no contacts, persistent settings and site storage, clean shutdown.');
  } finally {
    try { await app?.close(); }
    finally { rmSync(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250}); }
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
