'use strict';

const {app, BrowserWindow, dialog, ipcMain, Menu, session} = require('electron');
const {spawn} = require('node:child_process');
const {mkdirSync} = require('node:fs');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const {platformOf, consolePage} = require('./sites.cjs');
const {installBridge} = require('./bridge.cjs');

const windows = process.platform === 'win32';
const profile = process.env.GOODJOBS_TEST_PROFILE || (windows && process.env.LOCALAPPDATA) || app.getPath('appData');
app.setName('GoodJobs');
const browserData = join(profile, 'GoodJobs', 'Browser');
mkdirSync(browserData, {recursive:true, mode:0o700});
app.setPath('userData', browserData);
app.setPath('sessionData', browserData);
app.enableSandbox();

let service, dashboard, origin, ticket, stopping = false;
const sites = new Map();
const pageSites = new WeakMap();
const icon = join(__dirname, 'GoodJobs.png');
const isolated = {nodeIntegration:false, contextIsolation:true, sandbox:true, webSecurity:true, webviewTag:false};

function stop() {
  stopping = true;
  if (service && !service.stdin.destroyed) service.stdin.end();
}
function fail(message) {
  if (stopping) return;
  stop();
  dialog.showErrorBox('GoodJobs', message);
  app.quit();
}

async function startBackend() {
  const dir = join(process.resourcesPath, 'service');
  const exe = windows ? join(dir, 'runtime', 'python.exe') : join(dir, 'GoodJobsService');
  const args = windows ? ['-B', '-I', '-X', 'utf8', 'desktop.py'] : [];
  const child = spawn(exe, args, {
    cwd:windows ? join(dir, 'app') : dir, windowsHide:true, stdio:['pipe','pipe','ignore'],
  });
  service = child;
  child.stdin.on('error', () => {}); // A failed startup can close both pipes at once.
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('启动超时，请重新打开应用。')), 35000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('请完整解压 GoodJobs 后再启动。')); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (!origin) return reject(new Error('本地服务无法启动，请检查应用是否完整。'));
      if (stopping) return;
      if (code === 0) app.quit();
      else fail('本地服务已停止，请重新打开 GoodJobs。');
    });
    const output = createInterface({input:child.stdout});
    output.on('line', line => {
      if (origin || !line.startsWith('GOODJOBS_READY ')) return;
      try {
        const info = JSON.parse(line.slice('GOODJOBS_READY '.length));
        if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(info.origin) || !/^[a-f0-9]{64}$/.test(info.ticket)) throw Error();
        origin = info.origin;
        ticket = info.ticket;
        clearTimeout(timer);
        resolve();
      } catch { reject(new Error('本地服务无法连接，请重新打开应用。')); }
    });
  });
}

async function requestLocal(path, method, data) {
  const response = await fetch(origin + path, {
    method, body:data ?? undefined, redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{'Content-Type':'application/json', 'X-GoodJobs-Session':ticket},
  });
  return {status:response.status, responseText:await response.text()};
}

function lockPermissions(partition) {
  partition.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  partition.setPermissionCheckHandler(() => false);
  partition.on('will-download', e => e.preventDefault());
}

function secureNavigation(wc, allowed) {
  const check = (event, url, _inPlace, mainFrame) => {
    // On redirects Electron also reports subframes used by the platform's login UI.
    if ((event.isMainFrame ?? mainFrame) === false) return;
    if (!allowed(event.url || url)) event.preventDefault();
  };
  wc.on('will-navigate', check);
  wc.on('will-redirect', check);
  wc.on('will-attach-webview', event => event.preventDefault());
}

function focus(win) {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

const platformFor = sender => pageSites.get(sender) || null;
function siteOptions(site, hidden) {
  return {
    width:1260, height:890, minWidth:760, minHeight:540, icon, show:!hidden,
    webPreferences:{...isolated, partition:'persist:' + site,
      preload:join(__dirname, 'preload.cjs'), backgroundThrottling:false},
  };
}

function guardSite(win, site, hidden) {
  const wc = win.webContents;
  pageSites.set(wc, site);
  const allowed = url => platformOf(url) === site;
  secureNavigation(wc, allowed);
  wc.setWindowOpenHandler(({url}) => {
    if (hidden || !allowed(url)) return {action:'deny'};
    return {action:'allow', overrideBrowserWindowOptions:siteOptions(site, false)};
  });
  wc.on('did-create-window', child => guardSite(child, site, false));
  if (!hidden) {
    wc.on('page-title-updated', (event, title) => {
      event.preventDefault();
      const host = new URL(wc.getURL() || 'about:blank').hostname;
      win.setTitle(host + '  ·  ' + title.slice(0, 70));
    });
    wc.on('did-fail-load', (_e, code, _text, url, isMain) => {
      if (!isMain || code === -3 || !allowed(url) || win.isDestroyed()) return;
      dialog.showMessageBox(win, {type:'warning', message:'招聘页面加载失败，请检查网络。',
        buttons:['重新加载','返回控制台'], cancelId:1}).then(({response}) => {
        if (win.isDestroyed()) return;
        if (response === 0) win.loadURL(url).catch(()=>{});
        else focus(dashboard);
      });
    });
  }
}
function openSite(site, url, hidden = false) {
  if (!site || platformOf(url) !== site) throw new Error('无效的平台地址');
  if (!hidden && sites.has(site)) return focus(sites.get(site));
  const win = new BrowserWindow(siteOptions(site, hidden));
  guardSite(win, site, hidden);
  if (!hidden) {
    sites.set(site, win);
    win.once('closed', () => sites.delete(site));
  }
  win.loadURL(url).catch(() => {}); // did-fail-load or the adapter reports the failure.
  return win;
}

function consoleWindow(url, primary = false) {
  const win = new BrowserWindow({
    title:'GoodJobs', width:primary ? 1220 : 1130, height:900, minWidth:760, minHeight:560,
    icon, backgroundColor:'#f5f7f5', webPreferences:{...isolated, partition:'console'},
  });
  const wc = win.webContents;
  secureNavigation(wc, target => consolePage(target, origin));
  wc.setWindowOpenHandler(({url:target}) => {
    const site = platformOf(target);
    if (site) openSite(site, target);
    else if (consolePage(target, origin)) consoleWindow(target);
    return {action:'deny'};
  });
  if (primary) {
    dashboard = win;
    let closing = false;
    win.on('close', () => { closing = true; });
    wc.on('will-prevent-unload', event => {
      // The dashboard only blocks unload when the form has unsaved edits.
      const exiting = closing;
      closing = false;
      const choice = dialog.showMessageBoxSync(win, {
        type:'warning', title:'GoodJobs',
        message:exiting ? '有未保存的修改，确定退出 GoodJobs 吗？' : '有未保存的修改，确定离开此页面吗？',
        detail:exiting ? '退出会丢失本次修改，并停止正在运行的任务。' : '离开后，本次修改将丢失。',
        buttons:['取消', exiting ? '放弃修改并退出' : '放弃修改并离开'],
        defaultId:0, cancelId:0,
      });
      // In Electron, preventing this event overrides the page's unload veto.
      if (choice === 1) event.preventDefault();
    });
    win.on('closed', () => { if (!stopping) app.quit(); });
  }
  win.loadURL(url).catch(() => {
    if (!stopping && !win.isDestroyed()) fail('控制台无法打开，请重新启动应用。');
  });
  return win;
}

async function init() {
  await startBackend();
  // Keep the local UI credential in this private session, outside every recruiting page.
  const local = session.fromPartition('console');
  lockPermissions(local);
  local.webRequest.onBeforeSendHeaders(({url,requestHeaders}, done) => {
    if (new URL(url).origin !== origin) return done({cancel:true});
    requestHeaders['X-GoodJobs-Session'] = ticket;
    done({requestHeaders});
  });
  for (const site of ['boss','job51','zhaopin']) lockPermissions(session.fromPartition('persist:' + site));
  installBridge({ipcMain, platformFor, requestLocal, openWorker:(wc, url) => openSite(platformFor(wc), url, true)});
  const goBack = () => {
    const history = BrowserWindow.getFocusedWindow()?.webContents.navigationHistory;
    if (history?.canGoBack()) history.goBack();
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'GoodJobs', submenu:[
      {label:'返回控制台', accelerator:'CmdOrCtrl+1', click:()=>focus(dashboard)},
      {label:'后退', accelerator:'Alt+Left', click:goBack},
      {label:'刷新', role:'reload'}, {type:'separator'}, {label:'退出 GoodJobs', role:'quit'},
    ]},
    {label:'编辑', submenu:['undo','redo','cut','copy','paste','selectAll'].map(role => ({role}))},
    {label:'窗口', submenu:[{label:'最小化', role:'minimize'}, {label:'关闭窗口', role:'close'}]},
  ]));
  consoleWindow(origin + '/', true);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => focus(dashboard));
  app.on('activate', () => focus(dashboard));
  // before-quit can still be cancelled by the dashboard. Keep its service alive.
  app.on('will-quit', stop);
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(init).catch(e => fail(e.message));
}
