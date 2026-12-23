'use strict';

// This file runs only in Electron's isolated, sandboxed preload context.
// No IPC function, Node object or application storage is attached to the page.
(function preload() {
  if (window.top !== window.self || location.protocol !== 'https:' || location.port) return;
  const host = location.hostname;
  const supported = /^(?:www\.zhipin\.com|(?:www|sou|jobs)\.zhaopin\.com|(?:(?:www|we|jobs|xy|campus|young)\.)?51job\.com)$/.test(host)
    || /(^|\.)yingjiesheng\.com$/.test(host);
  if (!supported) return;
  const {ipcRenderer, contextBridge} = require('electron');
  const sync = (...args) => {
    const result = ipcRenderer.sendSync('goodjobs:gm', ...args);
    if (!result?.ok) throw new Error('无法读取当前任务，请重新打开招聘平台。');
    return result.value;
  };
  const GM_getValue = (key, fallback) => sync('get', key, fallback);
  const GM_setValue = (key, value) => sync('set', key, value);
  const GM_deleteValue = key => sync('delete', key);
  const embeddedBoss = {
    request: (url, live, timeout) => ipcRenderer.invoke('goodjobs:boss-detail', url, live, timeout),
    current: () => sync('boss-task'),
    reply: data => ipcRenderer.send('goodjobs:boss-reply', data),
  };
  const GM_openInTab = url => {
    const id = sync('open', url);
    return {close: () => sync('close', id)};
  };

  let sequence = 0;
  const listeners = new Map();
  const GM_addValueChangeListener = (key, callback) => {
    sync('watch', key);
    listeners.set(++sequence, {key, callback});
    return sequence;
  };
  const GM_removeValueChangeListener = id => {
    const entry = listeners.get(id);
    if (!entry) return;
    listeners.delete(id);
    if (![...listeners.values()].some(item => item.key === entry.key)) sync('unwatch', entry.key);
  };
  ipcRenderer.on('goodjobs:change', (_event, key, before, after, remote) => {
    for (const entry of listeners.values()) {
      if (entry.key === key) entry.callback(key, before, after, remote);
    }
  });

  const GM_xmlhttpRequest = ({url, method, data, onload, onerror, ontimeout, timeout}) => {
    let finished = false;
    const finish = (callback, value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      callback?.(value);
    };
    const timer = setTimeout(() => finish(ontimeout || onerror), timeout || 30000);
    ipcRenderer.invoke('goodjobs:local', url, method, data)
      .then(response => finish(onload, response), () => finish(onerror));
  };

  // The search page may receive HTML before its own XHR returns the job list.
  // Observe only this document's search results, without replaying the request.
  let search51 = null;
  function readEmbeddedJob51Search(keyword, page) {
    return search51?.keyword === keyword && search51.page === page ? search51.items : null;
  }
  if (host === 'we.51job.com' && location.pathname === '/pc/search') {
    const eventName = 'goodjobs:job51-results';
    document.addEventListener(eventName, event => {
      if (typeof event.detail !== 'string' || event.detail.length > 3000000) return;
      try {
        const result = JSON.parse(event.detail);
        if (Array.isArray(result?.items) && result.items.length <= 100) search51 = result;
      } catch { /* Ignore malformed page data. */ }
    });
    try {
      contextBridge.executeInMainWorld({
        args: [eventName],
        func: name => {
          const original = XMLHttpRequest.prototype.open;
          let latest = 0;
          XMLHttpRequest.prototype.open = function (...args) {
            const result = original.apply(this, args);
            let url;
            try { url = new URL(args[1], location.href); } catch { return result; }
            if (url.origin !== location.origin || url.pathname !== '/api/job/search-pc') return result;
            const request = ++latest;
            const keyword = url.searchParams.get('keyword');
            const page = Number(url.searchParams.get('pageNum') || 1);
            const publish = items => document.dispatchEvent(new CustomEvent(name, {
              detail: JSON.stringify({keyword, page, items}),
            }));
            publish([]);
            this.addEventListener('load', () => {
              if (request !== latest || this.status !== 200) return;
              try {
                const data = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
                const jobs = data?.resultbody?.job?.items;
                if (String(data?.status) !== '1' || !Array.isArray(jobs)) return;
                publish(jobs.slice(0, 100).map(({jobId, jobName, companyName, fullCompanyName,
                  provideSalaryString, jobHref, jobUrl, jobDetailUrl, jobDescribe}) => ({
                  jobId, jobName, companyName, fullCompanyName, provideSalaryString,
                  jobHref, jobUrl, jobDetailUrl, jobDescribe,
                })));
              } catch { /* Non-JSON replies have no usable job data. */ }
            }, {once: true});
            return result;
          };
        },
      });
    } catch { /* Older shells still have the detail-page fallback. */ }
  }

  // Vue stores the card ID on a main-world wrapper that isolated DOM wrappers
  // cannot see. Resolve this exact node synchronously and copy only job fields.
  function readEmbeddedJob51Props(element) {
    if (host !== 'we.51job.com' || !element?.isConnected) return null;
    const path = [];
    for (let node = element; node !== document.documentElement; node = node.parentElement) {
      if (!node.parentElement) return null;
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node));
    }
    try {
      const raw = contextBridge.executeInMainWorld({
        args: [path],
        func: indices => {
          let node = document.documentElement;
          for (const index of indices) node = node?.children[index];
          const props = node?.__vueParentComponent?.props || node?.__vue__?.$props;
          if (!props) return null;
          const fields = ['jobId', 'jobName', 'companyName', 'fullCompanyName', 'provideSalaryString',
            'jobHref', 'jobUrl', 'jobDetailUrl'];
          function copy(job) {
            const result = {};
            for (const field of fields) {
              const value = job?.[field];
              if (typeof value === 'number' || typeof value === 'string') result[field] = value;
            }
            return result;
          }
          const result = copy(props);
          for (const name of ['job', 'jobInfo', 'jobData', 'item', 'data']) {
            if (props[name]?.jobId) result[name] = copy(props[name]);
          }
          return JSON.stringify(result);
        },
      });
      return typeof raw === 'string' ? JSON.parse(raw) : null;
    } catch { return null; }
  }

  // The same adapters also support CommonJS unit tests. Hide the preload's
  // CommonJS module so their browser entry points run after the DOM is ready.
  function run(module) {
    /* GOODJOBS_USERSCRIPT */
  }
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => run(), {once: true});
  } else run();
})();
