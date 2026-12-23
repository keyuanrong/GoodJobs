const state = {
  config: null, draft: null, resumes: [], activeResumeId: null,
  uploadQueue: [], uploading: false, switches: new Map(), dirty: false,
  embedded: false, exited: false, scanned: 0, scannedAtSave: 0,
};
const $ = id => document.getElementById(id);
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
  const body = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text();
  if (!response.ok) throw new Error(body?.detail || body || '请求失败，请检查本地服务');
  return body;
}

function toast(message, error = false) {
  if (state.exited) return;
  const el = $('toast');
  el.textContent = message;
  el.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.className = 'toast'; }, 3200);
}

function formMessage(message = '') {
  $('formMessage').textContent = message;
  $('formMessage').classList.toggle('hidden', !message);
}

// 引导仅决定显示哪条提示，不保存策略，也不代替用户在招聘网站启动任务。
const guideKey = 'goodjobs.guide.v1';
function showGuide(open, remember = true) {
  $('guide').classList.toggle('hidden', !open);
  $('guideToggle').setAttribute('aria-expanded', String(open));
  $('guideToggle').textContent = open ? '收起引导' : '新手引导';
  if (remember) {
    try { window.localStorage.setItem(guideKey, open ? 'open' : 'closed'); } catch { /* 浏览器禁止存储 */ }
  }
}
$('guideToggle').addEventListener('click', () => showGuide($('guideToggle').getAttribute('aria-expanded') !== 'true'));
$('finishGuide').addEventListener('click', () => { showGuide(false); $('guideToggle').focus(); });

function renderGuide() {
  if (!state.config) return;
  const saved = state.config.strategy;
  const auto = saved.deliveryMode === 'auto';
  const editing = terms($('manualKeywords').value).length > 0;
  let step, message, label, href;
  if (!saved.confirmed || state.dirty) {
    step = 1;
    message = $('manualDeliveryMode').value === 'auto'
      ? '保存后将允许真实发送。初次体验，建议选择「只筛选，不发送」。'
      : editing ? '核对关键词和投递方式，点击「保存筛选条件」。' : '输入想找的岗位，点击「保存筛选条件」。第一次建议只筛选 3 个岗位。';
    [label, href] = editing ? ['去保存', '#saveButton'] : ['填写岗位', '#manualKeywords'];
  } else if (!state.embedded && $('scriptStatus').dataset.status !== 'connected') {
    step = 2;
    message = '在当前浏览器安装油猴扩展和统一脚本。已安装的用户可点「刷新检测」。';
    [label, href] = ['检查脚本', '#scriptSetup'];
  } else if (state.scanned <= state.scannedAtSave) {
    step = 3;
    message = auto
      ? '已开启自动发送。登录已勾选的平台后，点击「开始」会真实打招呼或投递简历。'
      : '选择平台并登录，在职位搜索页左下角点「开始」。这次只筛选，不会联系招聘方。';
    [label, href] = ['选择平台', '#platformList'];
  } else {
    step = 4;
    message = '已有岗位处理记录。查看匹配分数和跳过原因，再调整筛选条件。';
    [label, href] = ['查看记录 ↗', '/job-report'];
  }
  for (let i = 1; i <= 4; i++) {
    $('step' + i).setAttribute('aria-current', i === step ? 'step' : 'false');
    $('step' + i).classList.toggle('done', i < step);
  }
  if ($('guideStep').textContent !== message) $('guideStep').textContent = message;
  $('guideAction').textContent = label;
  $('guideAction').href = href;
  $('guideAction').target = step === 4 ? '_blank' : '_self';
  $('finishGuide').classList.toggle('hidden', step !== 4);
}

// 仅在当前页面与油猴脚本握手。检测结果不能用于判断招聘网站登录状态或授权发送。
const script = {expected: '', installed: '', installing: false, checking: true};
const validVersion = value => typeof value === 'string' && /^\d{4}-\d{1,2}-\d{1,2}\.\d{1,8}$/.test(value);
function renderScript() {
  const {installed, expected, checking} = script;
  const older = installed && expected && installed.localeCompare(expected, 'en', {numeric:true}) < 0;
  const connected = installed && expected && !older;
  const el = $('scriptStatus');
  el.dataset.status = connected ? 'connected' : older ? 'outdated' : checking ? 'checking' : installed ? 'unknown' : 'missing';
  el.textContent = {
    connected:'脚本已连接', outdated:'脚本需要更新', checking:'正在检测脚本…',
    unknown:'无法核对脚本版本', missing:'未检测到脚本',
  }[el.dataset.status];
  el.className = connected ? 'success' : checking ? '' : 'warning';
  $('scriptVersion').textContent = installed
    ? `当前浏览器 ${installed}` + (older ? ` · 可更新至 ${expected}` : '')
    : checking ? '' : '脚本可能未安装、未启用或版本较旧。';
  $('installHelp').classList.toggle('hidden', !!connected);
  renderGuide();
}
function receiveVersion(event) {
  let version;
  try { version = JSON.parse(event.detail)?.version; } catch { return; }
  if (!validVersion(version)) return;
  script.installed = version;
  renderScript();
}
async function checkApp() {
  try {
    const info = await api('/api/app-info');
    state.embedded = info.embedded === true;
    if (validVersion(info.scriptVersion)) script.expected = info.scriptVersion;
    $('quitApp').classList.toggle('hidden', info.desktop !== true);
  } catch { /* 版本服务不可用时仍保留筛选设置入口 */ }
  $('embeddedHelp').classList.toggle('hidden', !state.embedded);
  for (const id of ['step2', 'scriptSetup', 'browserHelp']) {
    $(id).classList.toggle('hidden', state.embedded);
  }
  if (state.embedded) return;
  window.addEventListener('goodjobs:ready', receiveVersion);
  window.dispatchEvent(new Event('goodjobs:check'));
  renderScript();
  setTimeout(() => { script.checking = false; renderScript(); }, 1200);
}
$('checkScript').addEventListener('click', () => window.location.reload());
$('installScript').addEventListener('click', () => { script.installing = true; });
$('quitApp').addEventListener('click', async () => {
  const warning = '退出后将停止本机服务，请先暂停正在运行的任务。' + (state.dirty ? '未保存的修改将丢失。' : '');
  if (!window.confirm(warning + '确定退出吗？')) return;
  $('quitApp').disabled = true;
  try {
    const result = await api('/api/quit', {method:'POST', headers:{'X-GoodJobs-Quit':'1'}});
    if (!result.ok) throw new Error('退出失败');
    state.exited = true;
    state.dirty = false;
    $('consoleMain').classList.add('hidden');
    $('siteHeader').classList.add('hidden');
    $('toast').classList.remove('show');
    $('exitNotice').classList.remove('hidden');
  } catch {
    $('quitApp').disabled = false;
    toast('无法确认退出，请检查 GoodJobs 是否仍在运行。', true);
  }
});

const weights = {
  manualTitlePositive: 'title_strong_keywords',
  manualDetailPositive: 'detail_infra_keywords',
  manualTitlePenalty: 'title_penalty_keywords',
  manualDetailNegative: 'detail_negative_keywords',
};
const terms = text => [...new Set(String(text || '').split(/[,，、\n]/).map(term => term.trim()).filter(Boolean))];
const lines = list => Array.isArray(list) ? list.join('\n') : list || '';
function readWeights() {
  const scoring = {...state.draft.scoring};
  for (const [id, key] of Object.entries(weights)) {
    const entries = terms($(id).value).map(item => {
      const match = item.match(/^(.+)[：:]\s*(\d{1,3})$/);
      if (!match || !match[1].trim() || Number(match[2]) > 100) {
        $('scoringEditor').open = true;
        $(id).focus();
        throw new Error(`「${item}」格式有误，请按“关键词:分数”填写，分数为 0 到 100。`);
      }
      return [match[1].trim(), Number(match[2])];
    });
    scoring[key] = Object.fromEntries(entries);
  }
  // Keep editable weights, and retire entries that came from removed form terms.
  const original = state.draft;
  const sync = (key, oldTerms, currentTerms, points) => {
    const current = scoring[key];
    const previous = original.scoring?.[key] || {};
    for (const term of oldTerms || []) {
      if (!currentTerms.includes(term) && previous[term] === current[term]) delete current[term];
    }
    if (points && original.scoring?.title_strong_keywords) {
      for (const term of currentTerms) {
        if (!(oldTerms || []).includes(term) && !Object.hasOwn(current, term)) current[term] = points;
      }
    }
  };
  const keywords = terms($('manualKeywords').value);
  const skills = terms($('manualSkills').value);
  const excluded = terms($('manualExcluded').value);
  sync('title_strong_keywords', original.searchKeywords, keywords, 86);
  sync('detail_infra_keywords', original.preferredSkills, skills, 10);
  sync('detail_negative_keywords', original.excludedKeywords, excluded);
  for (const [key, oldTerms, currentTerms] of [
    ['title_block_keywords', original.excludedKeywords, excluded],
    ['detail_support_keywords', original.preferredSkills, skills],
  ]) {
    scoring[key] = {...scoring[key]};
    sync(key, oldTerms, currentTerms);
  }
  return scoring;
}

function showMode() {
  const automatic = $('manualDeliveryMode').value === 'auto';
  $('autoSettings').classList.toggle('hidden', !automatic);
  $('saveButton').textContent = automatic ? '保存并开启自动发送' : '保存筛选条件';
}

function showSavedMode() {
  const s = state.config.strategy;
  const auto = s.confirmed && s.deliveryMode === 'auto';
  $('saveState').textContent = !s.confirmed ? '等待保存条件' : auto ? '当前允许自动发送' : '当前只筛选，不发送';
  $('saveState').className = auto ? 'pill warning' : 'pill';
}

function markDirty() {
  state.dirty = true;
  $('strategyStatus').textContent = '未保存';
  $('strategyStatus').className = 'pill warning';
  formMessage();
  renderGuide();
}

function renderConfig(s) {
  state.draft = s;
  $('manualKeywords').value = lines(s.searchKeywords);
  $('manualExcluded').value = lines(s.excludedKeywords);
  $('manualSkills').value = lines(s.preferredSkills);
  $('manualCompanies').value = lines(s.companyBlockKeywords);
  for (const [id, key] of Object.entries(weights)) {
    $(id).value = Object.entries(s.scoring?.[key] || {}).map(([term, score]) => `${term}:${score}`).join('\n');
  }
  $('manualThreshold').value = s.threshold ?? 80;
  $('thresholdOutput').textContent = s.threshold ?? 80;
  $('manualJobsPerKeyword').value = s.jobsPerKeyword ?? 3;
  $('manualDeliveryMode').value = s.deliveryMode === 'auto' ? 'auto' : 'screen_only';
  $('strategyStatus').textContent = s.confirmed ? '已保存' : '未保存';
  $('strategyStatus').className = s.confirmed ? 'pill success' : 'pill';
  showMode();
  showSavedMode();
  renderGuide();
}

async function loadDashboard() {
  const d = await api('/api/dashboard');
  state.scanned = d.scanned ?? 0;
  renderGuide();
  for (const key of ['Scanned','Scored','Recommended','Greetings','Applied']) {
    $(`metric${key}`).textContent = d[key.toLowerCase()] ?? 0;
  }
  const notice = $('incompleteNotice');
  const notes = [];
  if (d.unconfirmed) notes.push(`${d.unconfirmed} 次投递待核对，请先查看招聘网站的投递记录，避免重复申请。`);
  if (d.incomplete) notes.push(`${d.incomplete} 个岗位未能核实详情，已跳过。可在处理记录中查看原因。`);
  notice.classList.toggle('hidden', !notes.length);
  notice.textContent = notes.join(' ');
}

function renderPlatforms(platforms) {
  for (const p of platforms) {
    const link = document.createElement('a');
    link.className = 'platform-item';
    link.href = p.homeUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const icon = document.createElement('span');
    icon.className = `platform-icon ${p.id}`;
    icon.textContent = {boss: 'B', zhaopin: '智', job51: '51'}[p.id];
    icon.setAttribute('aria-hidden', 'true');
    const text = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = p.name;
    const note = document.createElement('small');
    note.textContent = p.note;
    text.append(name, note);
    link.append(icon, text);
    $('platformList').appendChild(link);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = p.enabled;
    state.switches.set(p.id, checkbox);
    const label = document.createElement('label');
    label.append(checkbox, p.name);
    $('autoPlatforms').appendChild(label);
  }
}

function renderResumes() {
  const list = $('resumeList');
  list.innerHTML = '';
  $('buildLocalStrategyButton').classList.toggle('hidden', !state.activeResumeId);
  state.resumes.forEach(r => {
    const item = document.createElement('div');
    item.className = `resume-item${state.activeResumeId === r.id ? ' selected' : ''}`;
    item.dataset.resumeId = r.id;
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'activeResume';
    radio.checked = state.activeResumeId === r.id;
    radio.setAttribute('aria-label', r.name);
    const meta = document.createElement('div');
    meta.className = 'resume-meta';
    const name = document.createElement('strong');
    name.textContent = r.name;
    const detail = document.createElement('p');
    detail.textContent = `${(r.size / 1024).toFixed(1)} KB · ${r.createdAt.split('T')[0]}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'resume-remove';
    remove.textContent = '移除';
    remove.setAttribute('aria-label', `移除 ${r.name}`);
    meta.append(name, detail);
    item.append(radio, meta, remove);
    list.appendChild(item);
    item.addEventListener('click', () => selectResume(r.id));
    radio.addEventListener('change', () => selectResume(r.id));
    remove.addEventListener('click', async event => { event.stopPropagation(); await removeResume(r); });
  });
}

function selectResume(resumeId) {
  if (state.activeResumeId === resumeId) return;
  state.activeResumeId = resumeId;
  $('localStrategyResult').classList.add('hidden');
  $('localDirectionControls').classList.add('hidden');
  renderResumes();
}

async function removeResume(record) {
  if (!window.confirm(`确定移除“${record.name}”吗？`)) return;
  try {
    await api(`/api/resumes/${encodeURIComponent(record.id)}`, {method:'DELETE'});
    [state.config, state.resumes] = await Promise.all([api('/api/product-config'), api('/api/resumes')]);
    if (state.activeResumeId === record.id) selectResume(state.resumes.at(-1)?.id || null);
    if (state.draft.resumeId === record.id) {
      state.draft = {...state.draft, resumeId: null};
      $('manualDeliveryMode').value = 'screen_only';
      showMode();
      markDirty();
    }
    showSavedMode();
    renderResumes();
    toast('已移除这份简历');
  } catch (e) { toast(e.message, true); }
}

async function loadAll() {
  // 等运行模式确定后再展示引导，避免内置窗口短暂出现浏览器安装步骤。
  const [, config, resumes, platforms] = await Promise.all([
    checkApp(), api('/api/product-config'), api('/api/resumes'), api('/api/platforms'),
  ]);
  state.config = config;
  let preference;
  try { preference = window.localStorage.getItem(guideKey); } catch { /* 浏览器禁止存储 */ }
  showGuide(preference ? preference === 'open' : !config.strategy.confirmed, !preference);
  $('guideToggle').disabled = false;
  state.resumes = resumes;
  state.activeResumeId = resumes.find(r => r.id === config.strategy?.resumeId)?.id || resumes.at(-1)?.id || null;
  renderConfig(config.strategy);
  renderResumes();
  renderPlatforms(platforms);
  $('saveButton').disabled = false;
  await loadDashboard().catch(() => toast('进度读取失败，仍可保存筛选条件', true));
}

$('manualThreshold').addEventListener('input', e => $('thresholdOutput').textContent = e.target.value);
$('manualDeliveryMode').addEventListener('change', showMode);
$('manualForm').addEventListener('input', markDirty);
$('manualForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!state.draft || $('saveButton').disabled) return;
  const keywords = terms($('manualKeywords').value);
  if (!keywords.length) return formMessage('请至少填写一个搜索关键词。');
  const deliveryMode = $('manualDeliveryMode').value;
  const platforms = Object.fromEntries([...state.switches].map(([id, el]) => [id, {enabled: el.checked}]));
  if (deliveryMode === 'auto' && !Object.values(platforms).some(p => p.enabled)) {
    return formMessage('请勾选允许自动发送的平台，或选择只筛选。');
  }
  try {
    const payload = {
      searchKeywords: keywords, targetRoles: keywords, excludedKeywords: terms($('manualExcluded').value),
      companyBlockKeywords: terms($('manualCompanies').value), preferredSkills: terms($('manualSkills').value),
      threshold: Number($('manualThreshold').value), jobsPerKeyword: Number($('manualJobsPerKeyword').value),
      deliveryMode, platforms, resumeId: state.draft.resumeId || null, scoring: readWeights(),
    };
    $('saveButton').disabled = true;
    const config = await api('/api/strategy/manual', {method:'POST', body:JSON.stringify(payload)});
    state.config = config;
    state.scannedAtSave = state.scanned;
    state.dirty = false;
    renderConfig(config.strategy);
    formMessage();
    toast(state.embedded || $('scriptStatus').dataset.status === 'connected'
      ? '已保存，请到招聘平台点击「开始」' : '已保存，请检查当前浏览器的脚本');
  } catch (e) { formMessage(e.message); }
  finally { $('saveButton').disabled = false; }
});

async function analyzeResume(build) {
  const resumeId = state.activeResumeId;
  if (!resumeId) return toast('请先选择一份已上传简历', true);
  const button = $(build ? 'rebuildLocalStrategyButton' : 'buildLocalStrategyButton');
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '正在分析…';
  try {
    const result = build
      ? await api('/api/local/build-strategy', {method:'POST', body:JSON.stringify({
          resumeId, directionId:$('localDirectionSelect').value, previewOnly:true,
          excludedKeywords:terms($('manualExcluded').value),
        })})
      : await api('/api/local/analyze-resume', {method:'POST', body:JSON.stringify({resumeId})});
    if (state.activeResumeId !== resumeId) return;
    if (result.draftStrategy) {
      renderConfig({...result.draftStrategy, companyBlockKeywords: terms($('manualCompanies').value),
        jobsPerKeyword:$('manualJobsPerKeyword').value, threshold:$('manualThreshold').value});
      markDirty();
      $('resumeDetails').open = false;
      toast('已填入关键词和评分规则，核对后请保存。');
      return;
    }
    const directions = result.candidateDirections || [];
    const select = $('localDirectionSelect');
    select.innerHTML = '';
    directions.forEach(direction => {
      const option = document.createElement('option');
      option.value = direction.id;
      option.textContent = direction.name;
      select.appendChild(option);
    });
    select.value = result.recommendedDirectionId || directions[0]?.id || '';
    $('localDirectionControls').classList.toggle('hidden', !directions.length);
    $('localStrategyResult').classList.remove('hidden');
    $('localStrategyResult').textContent = directions.length
      ? '选好目标方向后填入表单，保存前不会改变当前规则。'
      : '暂时无法识别目标方向，请直接填写搜索关键词。';
  } catch (e) { toast(e.message, true); }
  finally { button.disabled = false; button.textContent = label; }
}

$('buildLocalStrategyButton').addEventListener('click', () => analyzeResume(false));
$('rebuildLocalStrategyButton').addEventListener('click', () => analyzeResume(true));

function renderUploadQueue() {
  const box = $('uploadQueue'); box.innerHTML = ''; box.classList.toggle('hidden', !state.uploadQueue.length);
  state.uploadQueue.forEach(item => {
    const row = document.createElement('div'); row.className = `upload-item${item.status === 'error' ? ' error' : ''}`;
    const head = document.createElement('div'); head.className = 'upload-item-head';
    const text = document.createElement('div');
    const name = document.createElement('strong'); name.textContent = item.file.name;
    const status = document.createElement('span');
    const statusText = {queued:'等待上传',reading:'正在读取',uploading:'正在上传',done:'上传完成',cancelled:'已取消',error:'上传失败'}[item.status] || item.status;
    status.textContent = `${statusText} · ${Math.round(item.progress || 0)}%`;
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'upload-cancel';
    cancel.textContent = ['done','cancelled','error'].includes(item.status) ? '关闭' : '取消';
    cancel.addEventListener('click', () => cancelUpload(item.id));
    const track = document.createElement('div'); track.className = 'progress-track';
    const bar = document.createElement('div'); bar.className = 'progress-bar'; bar.style.width = `${item.progress || 0}%`;
    text.append(name, status); head.append(text, cancel); track.appendChild(bar); row.append(head, track); box.appendChild(row);
  });
}

function dismissUploadItem(itemId, delay = 1000) {
  window.setTimeout(() => {
    state.uploadQueue = state.uploadQueue.filter(entry => entry.id !== itemId);
    renderUploadQueue();
  }, delay);
}

function cancelUpload(itemId) {
  const item = state.uploadQueue.find(entry => entry.id === itemId); if (!item) return;
  if (['done','cancelled','error'].includes(item.status)) {
    state.uploadQueue = state.uploadQueue.filter(entry => entry.id !== itemId); renderUploadQueue(); return;
  }
  item.cancelled = true; item.status = 'cancelled';
  if (item.reader?.readyState === FileReader.LOADING) item.reader.abort();
  if (item.xhr) item.xhr.abort();
  renderUploadQueue(); dismissUploadItem(item.id, 700);
}

function uploadQueuedFile(item) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); item.reader = reader; item.status = 'reading'; renderUploadQueue();
    reader.onprogress = event => { if (event.lengthComputable) { item.progress = Math.round(event.loaded / event.total * 20); renderUploadQueue(); } };
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.onabort = () => reject(new Error('上传已取消'));
    reader.onload = () => {
      if (item.cancelled) return reject(new Error('上传已取消'));
      const dataBase64 = String(reader.result || '').split(',')[1];
      const xhr = new XMLHttpRequest(); item.xhr = xhr; item.status = 'uploading'; item.progress = 20; renderUploadQueue();
      xhr.open('POST', '/api/resumes'); xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.upload.onprogress = event => { if (event.lengthComputable) { item.progress = 20 + Math.round(event.loaded / event.total * 75); renderUploadQueue(); } };
      xhr.onerror = () => reject(new Error('上传请求失败'));
      xhr.onabort = () => reject(new Error('上传已取消'));
      xhr.onload = () => {
        let body = {}; try { body = JSON.parse(xhr.responseText || '{}'); } catch (error) {}
        if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(body.detail || `上传失败：${xhr.status}`));
        item.progress = 100; item.status = 'done'; renderUploadQueue(); resolve(body);
      };
      xhr.send(JSON.stringify({name:item.file.name, mimeType:item.file.type, dataBase64}));
    };
    reader.readAsDataURL(item.file);
  });
}

async function processUploadQueue() {
  if (state.uploading) return; state.uploading = true;
  try {
    let item;
    while ((item = state.uploadQueue.find(entry => entry.status === 'queued'))) {
      try {
        const record = await uploadQueuedFile(item);
        state.resumes = await api('/api/resumes');
        selectResume(record.id);
        toast(`“${record.name}”已保存到本机`);
        dismissUploadItem(item.id, 900);
      } catch (e) {
        if (!item.cancelled) { item.status = 'error'; item.error = e.message; toast(`${item.file.name}：${e.message}`, true); dismissUploadItem(item.id, 2400); }
        renderUploadQueue();
      }
    }
  } finally { state.uploading = false; }
}

function queueResumeFiles(fileList) {
  const allowed = /\.(pdf|docx|txt|md)$/i;
  Array.from(fileList || []).forEach(file => {
    if (!allowed.test(file.name)) { toast(`${file.name}：文件格式不支持`, true); return; }
    if (file.size > 12 * 1024 * 1024) { toast(`${file.name}：不能超过 12MB`, true); return; }
    state.uploadQueue.push({id:`upload-${Date.now()}-${Math.random().toString(16).slice(2)}`, file, status:'queued', progress:0, cancelled:false});
  });
  renderUploadQueue(); processUploadQueue();
}

const dropzone = $('resumeDropzone'); const resumeFile = $('resumeFile');
dropzone.addEventListener('click', () => resumeFile.click());
dropzone.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); resumeFile.click(); } });
resumeFile.addEventListener('change', () => { queueResumeFiles(resumeFile.files); resumeFile.value = ''; });
['dragenter','dragover'].forEach(name => dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.add('dragover'); }));
['dragleave','drop'].forEach(name => dropzone.addEventListener(name, event => { event.preventDefault(); dropzone.classList.remove('dragover'); }));
dropzone.addEventListener('drop', event => queueResumeFiles(event.dataTransfer.files));

window.addEventListener('beforeunload', event => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = true;
});
window.addEventListener('focus', () => {
  if (state.exited) return;
  // 新脚本需重载后才会注入。编辑或上传过程中不自动刷新。
  if (script.installing) {
    script.installing = false;
    if (state.config && !state.dirty && !state.uploading && !$('resumeDetails').open) {
      window.location.reload();
      return;
    }
  }
  if (state.config && !state.embedded) window.dispatchEvent(new Event('goodjobs:check'));
  if (state.config) loadDashboard().catch(() => toast('进度刷新失败，请检查本地服务', true));
});
loadAll().catch(error => {
  formMessage('无法读取本地数据，请确认服务已启动后刷新。');
  $('saveState').textContent = '连接失败';
  $('saveState').className = 'pill warning';
  toast(error.message, true);
});
