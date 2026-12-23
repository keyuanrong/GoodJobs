const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const {installBridge} = require('../shell/bridge.cjs');

const template = fs.readFileSync(require.resolve('../shell/preload.cjs'), 'utf8');
const userscript = fs.readFileSync(require.resolve('../unified_platform.user.js'), 'utf8');
const url = 'https://we.51job.com/pc/search?keyword=robot';
const detail = 'https://jobs.51job.com/shanghai/101.html';
const zhaopin = 'https://www.zhaopin.com/jobs?kw=robot';
const prefix = 'resumeAgent:platformTest:';
const base = 'http://127.0.0.1:8000';

function fixture() {
  const requests = [], workers = [];
  const ipcMain = new EventEmitter();
  ipcMain.handle = (key, fn) => { ipcMain[key] = fn; };
  installBridge({
    ipcMain, platformFor: wc => wc.site,
    requestLocal: async (...args) => {
      requests.push(args);
      return {status:200, responseText:'{}'};
    },
    openWorker(parent, href) {
      const worker = Object.assign(new EventEmitter(), {
        id:workers.length + 1, parent, href, closed:false,
        webContents:page(parent.site, href).sender,
        isDestroyed() { return this.closed; },
        destroy() { this.closed = true; this.emit('closed'); },
      });
      workers.push(worker);
      return worker;
    },
  });

  function page(site, href = url, mainWorld = {}) {
    const ipcRenderer = new EventEmitter();
    const sender = Object.assign(new EventEmitter(), {
      site, mainFrame:{url:href}, isDestroyed:() => false,
      send: (key,...args) => ipcRenderer.emit(key, {}, ...structuredClone(args)),
    });
    const event = {sender,senderFrame:sender.mainFrame};
    ipcRenderer.sendSync = (key,...args) => {
      const input = {...event};
      ipcMain.emit(key,input,...structuredClone(args));
      return structuredClone(input.returnValue);
    };
    ipcRenderer.invoke = async (key,...args) => ipcMain[key](event,...args);
    const contextBridge = {executeInMainWorld:({func,args}) => vm.runInNewContext('(' + func + ')(...args)', {...mainWorld,args})};
    const window = {};
    window.top = window.self = window;
    const env = {
      require: name => { assert.equal(name,'electron'); return {ipcRenderer,contextBridge}; },
      window, location:new URL(href), module:{exports:{}}, setTimeout, clearTimeout,
      document:{readyState:'complete', addEventListener() {}},
    };
    vm.runInNewContext(template.replace('/* GOODJOBS_USERSCRIPT */', `
      globalThis.probe = {module, GM_getValue, GM_setValue, GM_deleteValue, GM_addValueChangeListener,
        GM_removeValueChangeListener, GM_openInTab, GM_xmlhttpRequest, readEmbeddedJob51Props};
    `),env);
    return {api:env.probe, env, sender, event, ipcRenderer};
  }
  return {page, requests, workers, ipcMain};
}

test('BOSS 内置详情只有本次窗口可以回答，岗位地址和平台必须匹配', async () => {
  const {page, workers, ipcMain} = fixture();
  const base = 'https://www.zhipin.com';
  const job = base + '/job_detail/demo-1.html?lid=42';
  const list = page('boss', base + '/web/geek/job?query=robot');
  const request = (url, timeout = 2000) => list.ipcRenderer.invoke('goodjobs:boss-detail', url, false, timeout);
  for (const url of [base + '/login', base + '/job_detail/../other', detail, job.replace('www.', 'any.')]) {
    await assert.rejects(request(url));
  }
  const answer = request(job);
  const child = workers[0];
  const sender = child.webContents;
  const reply = (sender, data) => ipcMain.emit('goodjobs:boss-reply', {sender,senderFrame:sender.mainFrame}, data);
  const event = {sender,senderFrame:sender.mainFrame};
  ipcMain.emit('goodjobs:gm',event,'boss-task');
  assert.equal(event.returnValue.value.path, '/job_detail/demo-1.html');
  assert.equal(event.returnValue.value.live, false);
  reply(page('boss',job).sender, {title:'other window'});
  sender.mainFrame.url = base + '/job_detail/other.html';
  reply(sender, {title:'wrong job'});
  assert.equal(child.closed, false);
  sender.mainFrame.url = job;
  reply(sender, {title:'correct job'});
  assert.deepEqual(await answer, {title:'correct job'});
  assert.equal(child.closed, true);
  const expired = await request(job, 5);
  assert.ok(expired.skip && expired.timedOut && workers[1].closed);
  const cancelled = request(job);
  list.sender.emit('did-navigate');
  assert.ok((await cancelled).skip && workers[2].closed);
});

test('内置窗口允许站内登录和应届生跳转，控制台只开放本机报告页', () => {
  const {platformOf, consolePage} = require('../shell/sites.cjs');
  assert.equal(platformOf('https://login.zhaopin.com/'),'zhaopin');
  assert.equal(platformOf('https://www.yingjiesheng.com/'),'job51');
  assert.equal(platformOf('https://jobs.51job.com/'),'job51');
  for (const url of ['https://zhipin.com.example/', 'https://a@www.zhipin.com/', 'http://www.51job.com/',
    'file:///home/', 'https://we.51job.com:9999/', 'javascript:void(0)']) assert.equal(platformOf(url),null);
  assert.equal(consolePage(base + '/job-report',base),true);
  assert.equal(consolePage(base + '/api/quit',base),false);
  assert.equal(consolePage('http://127.0.0.1:9000/job-report',base),false);
});

test('桌面运行状态仅在本次进程内按平台共享，监听器可以注销', () => {
  const {page} = fixture();
  const search = page('job51').api;
  const child = page('job51',detail).api;
  const other = page('zhaopin',zhaopin).api;
  const key = prefix + 'detailResponse';
  const replies = [];
  const id = search.GM_addValueChangeListener(key,(...args)=>replies.push(args));
  other.GM_setValue(key, 'other');
  child.GM_setValue(key, 'first');
  assert.equal(search.GM_getValue(key),'first');
  assert.equal(other.GM_getValue(key),'other');
  assert.deepEqual(replies, [[key,undefined,'first',true]]);
  search.GM_removeValueChangeListener(id);
  child.GM_deleteValue(key);
  assert.equal(search.GM_getValue(key,'missing'),'missing');
  assert.equal(replies.length,1);
  search.GM_setValue(key,'saved');
  assert.equal(fixture().page('job51').api.GM_getValue(key),undefined);
});

test('仅匹配的顶层招聘站点可请求固定接口，不能修改配置、读取简历或退出应用', async () => {
  const {requests,page} = fixture();
  const {api, env, event, sender, ipcRenderer} = page('job51');
  const post = JSON.stringify({platform:'job51',job:{platform:'job51'}});
  const get = () => ipcRenderer.invoke('goodjobs:local',base+'/client-config','GET');
  await get();
  const reply = await new Promise((resolve,reject) => api.GM_xmlhttpRequest({
    url:base+'/api/execution/plan',method:'POST',data:post,onload:resolve,onerror:reject,
  }));
  assert.equal(reply.status,200);
  assert.equal(api.module,undefined);
  assert.equal(env.window.GM_getValue,undefined);
  for (const path of ['/api/quit','/api/strategy/manual','/client-config','/api/resumes','/log-action?next=foo']) {
    await assert.rejects(ipcRenderer.invoke('goodjobs:local',base+path,'POST',post));
  }
  await assert.rejects(ipcRenderer.invoke('goodjobs:local','https://example.org/client-config','GET'));
  await assert.rejects(ipcRenderer.invoke('goodjobs:local',base+'/log-action','POST','{"platform":"zhaopin"}'));
  event.senderFrame = {url};
  await assert.rejects(get());
  event.senderFrame = sender.mainFrame;
  for (const href of ['https://we.51job.com.invalid/', 'http://we.51job.com/', 'https://we.51job.com:9000/', zhaopin]) {
    sender.mainFrame.url = href;
    await assert.rejects(get());
    assert.throws(() => api.GM_getValue(prefix+'runState:job51'));
  }
  assert.deepEqual(requests, [['/client-config','GET',undefined],['/api/execution/plan','POST',post]]);
});

test('只准打开与本次请求平台、标记及职位编号一致的详情窗口，别的页面无法关闭', () => {
  const {page,workers} = fixture();
  const {api,sender} = page('job51');
  const key = prefix + 'detailRequest';
  const marked = detail + '#goodjobs-detail=task';
  const pending = {id:'task',platform:'job51',externalId:'101',url:detail};
  assert.throws(() => api.GM_openInTab(marked));
  api.GM_setValue(key,pending);
  for (const value of [detail,marked+'2',marked.replace('101','201'),zhaopin,marked.replace('detail','apply')]) {
    assert.throws(() => api.GM_openInTab(value));
  }
  const tab = api.GM_openInTab(marked);
  assert.equal(workers.length,1);
  page('job51').ipcRenderer.sendSync('goodjobs:gm','close',workers[0].id);
  assert.equal(workers[0].closed,false);
  tab.close();
  assert.equal(workers[0].closed,true);
  api.GM_setValue(prefix+'applicationRequest',pending);
  api.GM_openInTab(marked.replace('detail','apply'));
  sender.emit('did-navigate');
  assert.equal(workers[1].closed,true);
  const zl = page('zhaopin',zhaopin).api;
  const link = 'https://jobs.zhaopin.com/CC123.htm';
  zl.GM_setValue(key+':zhaopin',{...pending,platform:'zhaopin',externalId:'CC123',url:link});
  zl.GM_openInTab(link+'#goodjobs-detail=task').close();
  assert.equal(workers[2].closed,true);
});

test('前程无忧从主页面仅读取所选行的必要 Vue 字段，无明确信息不点击猜测', async () => {
  const {page} = fixture();
  const info = {jobId:101, jobName:'测试工程师', companyName:'示例公司', secret:'ignore'};
  const target = {__vueParentComponent:{props:{jobInfo:info}}};
  const root = {children:[{},target]};
  const {api,env} = page('job51',url,{document:{documentElement:root}});
  const isolatedRoot = {children:[{}]};
  const card = {isConnected:true, parentElement:isolatedRoot};
  isolatedRoot.children.push(card);
  env.document.documentElement = isolatedRoot;
  assert.deepEqual(JSON.parse(JSON.stringify(api.readEmbeddedJob51Props(card))),
    {jobInfo:{jobId:101,jobName:'测试工程师',companyName:'示例公司'}});
  const source = fs.readFileSync(require.resolve('../multi_platform_test.user.js'), 'utf8');
  const world = {URL, Element:class {}, location:env.location, window:env.window, document:env.document,
    readEmbeddedJob51Props:api.readEmbeddedJob51Props};
  vm.runInNewContext(source.slice(0,source.lastIndexOf('    (async () => {')) +
    'globalThis.extract = extractCard; })();', world);
  let clicks = 0;
  const title = {innerText:info.jobName, getAttribute:()=>null, click:()=>clicks++};
  card.getAttribute = () => null;
  card.querySelector = name => name === '.jname' ? title : null;
  card.querySelectorAll = name => name === '.jname' ? [title] : [];
  assert.equal((await world.extract(card,0)).externalId,'101');
  info.jobName = '另一条职位';
  assert.equal((await world.extract(card,0)).externalId,'job51-0');
  assert.equal(clicks,0);
  card.isConnected = false;
  assert.equal(api.readEmbeddedJob51Props(card),null);
});

test('预加载脚本只在支持的站点执行，屏蔽 CommonJS 入口并且不向网页暴露接口', () => {
  for (const href of [url, zhaopin, 'https://www.zhipin.com/', 'http://we.51job.com/', 'https://www.zhipin.com.example/']) {
    const {api} = fixture().page('job51', href);
    assert.equal(!!api, [url,zhaopin,'https://www.zhipin.com/'].includes(href));
  }
  new vm.Script(template.replace('/* GOODJOBS_USERSCRIPT */', () => userscript));
});
