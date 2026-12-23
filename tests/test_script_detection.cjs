const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../unified_platform.user.js'), 'utf8');
const version = source.match(/^\/\/ @version\s+(\S+)/m)[1];
const consoleUrl = 'http://127.0.0.1:8000/';

function page(url = consoleUrl, iframe = false) {
  const window = new EventTarget();
  window.self = window;
  window.top = iframe ? {} : window;
  class CustomEvent extends Event {
    constructor(type, {detail}) {
      super(type);
      this.detail = detail;
    }
  }
  const replies = [];
  return {
    replies,
    listen: () => window.addEventListener('goodjobs:ready', event => replies.push(event.detail)),
    check: () => window.dispatchEvent(new Event('goodjobs:check')),
    // No DOM or GM APIs are available. A console check must not start a recruiter adapter.
    run: () => vm.runInNewContext(source, {location: new URL(url), window, CustomEvent}),
  };
}

test('控制台先加载时自动收到与安装版本一致的回执，仅含版本号', () => {
  assert.match(source, /^\/\/ @match\s+http:\/\/127\.0\.0\.1\/\*$/m);
  const target = page(consoleUrl + '?from=desktop');
  target.listen();
  target.check();
  assert.deepEqual(target.replies, []);
  target.run();
  assert.deepEqual(target.replies, [JSON.stringify({version})]);
});

test('脚本先加载时控制台可以主动检测和再次检查', () => {
  const target = page();
  target.run();
  target.listen();
  target.check();
  target.check();
  assert.deepEqual(target.replies.map(value => JSON.parse(value)), [{version}, {version}]);
});

test('其他本机服务、非首页、其他域名和嵌套页面均无回执', () => {
  for (const target of [
    page('http://127.0.0.1:8001/'), page('https://127.0.0.1:8000/'), page(consoleUrl + 'job-report'),
    page('http://localhost:8000/'), page('http://127.0.0.1.example.org:8000/'), page(consoleUrl, true),
  ]) {
    target.listen();
    target.run();
    target.check();
    assert.deepEqual(target.replies, []);
  }
});
