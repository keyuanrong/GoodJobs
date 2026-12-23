'use strict';

// The adapters can score jobs and record actions. They cannot read a resume,
// change the strategy, grant themselves permission or invoke other endpoints.
const endpoints = new Map([
  ['/client-config', 'GET'], ['/api/job-history/control', 'GET'],
  ['/get-job-score', 'POST'], ['/api/execution/plan', 'POST'], ['/log-action', 'POST'],
]);
const supported = new Map([
  ['www.zhipin.com', 'boss'],
  ['www.zhaopin.com', 'zhaopin'], ['sou.zhaopin.com', 'zhaopin'], ['jobs.zhaopin.com', 'zhaopin'],
  ['51job.com', 'job51'], ['www.51job.com', 'job51'], ['we.51job.com', 'job51'], ['jobs.51job.com', 'job51'],
]);

function trustedSite(url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  return supported.get(url.hostname) || null;
}

function checkRequest(site, url, method, data) {
  const target = new URL(url);
  const path = target.pathname;
  if (url !== 'http://127.0.0.1:8000' + path || !endpoints.has(path) || endpoints.get(path) !== method) {
    throw new Error('Unsupported endpoint');
  }
  if (method === 'POST') {
    if (typeof data !== 'string') throw new Error('Expected JSON');
    const body = JSON.parse(data);
    if (body?.platform !== site || (path === '/api/execution/plan' && body.job?.platform !== site)) {
      throw new Error('Wrong platform');
    }
  } else if (data != null) throw new Error('Unexpected body');
  return path;
}

function checkWorker(site, url, values) {
  const target = new URL(url);
  const match = /^#goodjobs-(detail|apply)=([\w-]+)$/.exec(target.hash);
  if (!match || trustedSite(target) !== site || target.search) return false;
  const [, type, id] = match;
  const key = type === 'apply' ? 'applicationRequest' : 'detailRequest' + (site === 'zhaopin' ? ':zhaopin' : '');
  const pending = values.get('resumeAgent:platformTest:' + key);
  if (pending?.platform !== site || pending.id !== id || pending.url !== target.origin + target.pathname) return false;
  if (site === 'job51') {
    const job = /^\/(?!all\/|x\/)[^/]+\/(\d+)\.html$/i.exec(target.pathname);
    return target.hostname === 'jobs.51job.com' && !!job && pending.externalId === job[1];
  }
  if (site !== 'zhaopin' || type !== 'detail') return false;
  const job = /^\/(?:jobdetail|job)\/([\w-]*\d[\w-]*)(?:\.html?)?$/i.exec(target.pathname)
    || (target.hostname === 'jobs.zhaopin.com' && /^\/([\w-]*\d[\w-]*)\.html?$/i.exec(target.pathname));
  return !!job && job[1] === pending.externalId;
}

function installBridge({ipcMain, platformFor, requestLocal, openWorker}) {
  const stores = new Map(); // Volatile: a desktop restart cannot resume a previous task.
  const pages = new Map();
  const bossTasks = new WeakMap();
  function siteOf(sender, frame) {
    if (!frame || sender.isDestroyed() || frame !== sender.mainFrame) throw new Error('Inactive document');
    const site = trustedSite(new URL(frame.url));
    if (!site || site !== platformFor(sender)) throw new Error('Untrusted document');
    return site;
  }

  function pageOf(sender) {
    if (!pages.has(sender)) {
      const workers = new Map();
      const watches = new Set();
      const clear = () => {
        watches.clear();
        for (const child of workers.values()) if (!child.isDestroyed()) child.destroy();
        workers.clear();
      };
      sender.on('did-navigate', clear);
      sender.once('destroyed', () => { pages.delete(sender); clear(); });
      pages.set(sender, {workers, watches});
    }
    return pages.get(sender);
  }

  function workerFor(sender, url) {
    const {workers} = pageOf(sender);
    const child = openWorker(sender, url);
    const id = child.id;
    workers.set(id, child);
    child.once('closed', () => workers.delete(id));
    return child;
  }

  // Bind each response to a single hidden webContents. Named popups and
  // site-controlled storage are not reliable across isolated renderer worlds.
  ipcMain.handle('goodjobs:boss-detail', ({sender, senderFrame}, url, live, timeout) => {
    const target = new URL(url);
    if (siteOf(sender, senderFrame) !== 'boss' || bossTasks.has(sender)
        || !new URL(senderFrame.url).pathname.startsWith('/web/geek/job')
        || trustedSite(target) !== 'boss' || !/^\/job_detail\/[\w-]+\.html$/.test(target.pathname)
        || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000) throw new Error('Invalid detail request');
    const child = workerFor(sender, url);
    const wc = child.webContents;
    const request = {path:target.pathname, live:live === true, deadline:Date.now() + timeout};
    return new Promise(resolve => {
      const timedOut = {skip:true, timedOut:true, skipReason:'获取职位详情超时，请检查登录状态'};
      const timer = setTimeout(() => finish(timedOut), timeout);
      function finish(data) {
        if (!bossTasks.delete(wc)) return;
        clearTimeout(timer);
        resolve(Date.now() > request.deadline ? timedOut : data);
        if (!child.isDestroyed()) child.destroy();
      }
      bossTasks.set(wc, {request, finish});
      child.once('closed', () => finish({skip:true, skipReason:'详情窗口已关闭'}));
    });
  });
  ipcMain.on('goodjobs:boss-reply', ({sender, senderFrame}, data) => {
    const task = bossTasks.get(sender);
    if (!task || !senderFrame || senderFrame !== sender.mainFrame || !data) return;
    const target = new URL(senderFrame.url);
    if (trustedSite(target) !== 'boss' || platformFor(sender) !== 'boss') return;
    if (target.pathname === task.request.path || (data.skip && data.stop)) task.finish(data);
  });

  function sync({sender, senderFrame}, operation, key, value) {
    const site = siteOf(sender, senderFrame);
    if (operation === 'boss-task' && site === 'boss') return bossTasks.get(sender)?.request;
    if (!stores.has(site)) stores.set(site, new Map());
    const values = stores.get(site);
    const {workers, watches} = pageOf(sender);
    if (operation === 'open' && checkWorker(site, key, values)) {
      return workerFor(sender, key).id;
    }
    if (operation === 'close') {
      const child = workers.get(key);
      if (child && !child.isDestroyed()) child.destroy();
      workers.delete(key);
      return;
    }
    if (typeof key !== 'string' || !key.startsWith('resumeAgent:') || key.length > 128) throw new Error('Bad key');
    if (operation === 'watch') { watches.add(key); return; }
    if (operation === 'unwatch') { watches.delete(key); return; }
    if (operation === 'get') return values.has(key) ? values.get(key) : value;
    const oldValue = values.get(key);
    if (operation === 'set') values.set(key, value);
    else if (operation === 'delete') values.delete(key);
    else throw new Error('Unknown operation');
    for (const [target, page] of pages) {
      if (!page.watches.has(key)) continue;
      try {
        if (siteOf(target, target.mainFrame) === site) {
          target.send('goodjobs:change', key, oldValue, values.get(key), sender !== target);
        }
      } catch {
        // The subscriber might have navigated or closed since registering.
        page.watches.delete(key);
      }
    }
  }

  ipcMain.on('goodjobs:gm', (event, ...args) => {
    try { event.returnValue = {ok: true, value: sync(event, ...args)}; }
    catch { event.returnValue = {ok: false}; }
  });
  ipcMain.handle('goodjobs:local', (event, url, method, data) => {
    const site = siteOf(event.sender, event.senderFrame);
    return requestLocal(checkRequest(site, url, method, data), method, data);
  });
}

module.exports = {installBridge};
