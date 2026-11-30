// Gemini 图片助手 - 侧边栏逻辑
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GEMINI = 'https://gemini.google.com/';

// ---------------- 设置 ----------------
const DEFAULTS = {
  subfolder: 'Gemini', byTitle: true, nameTpl: '{n}_{prompt}', fmt: 'png', fallback: true,
  dlMode: 'native', loadHistory: true,
  target: 'current', targetUrl: '', split: 'line', prefix: '', repeat: 1, gap: 8, timeout: 300,
  autoDl: true, stopOnFail: false, prompts: '',
};
let S = { ...DEFAULTS };

const FIELDS = ['subfolder', 'nameTpl', 'fmt', 'targetUrl', 'prefix', 'repeat', 'gap', 'timeout', 'prompts'];
const CHECKS = ['byTitle', 'fallback', 'loadHistory', 'autoDl', 'stopOnFail'];
const RADIOS = ['dlMode', 'target', 'split'];

async function loadSettings() {
  const st = await chrome.storage.local.get('settings');
  S = { ...DEFAULTS, ...(st.settings || {}) };
  FIELDS.forEach((k) => { $(k).value = S[k]; });
  CHECKS.forEach((k) => { $(k).checked = !!S[k]; });
  RADIOS.forEach((k) => {
    const el = document.querySelector(`input[name=${k}][value="${S[k]}"]`);
    if (el) el.checked = true;
  });
  updatePromptCount();
}
let saveTimer;
function readSettings() {
  FIELDS.forEach((k) => { S[k] = $(k).type === 'number' ? Number($(k).value) : $(k).value; });
  CHECKS.forEach((k) => { S[k] = $(k).checked; });
  RADIOS.forEach((k) => { const el = document.querySelector(`input[name=${k}]:checked`); if (el) S[k] = el.value; });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    chrome.storage.local.set({ settings: S });
    $('saved').textContent = '设置已保存';
  }, 300);
}
document.addEventListener('input', readSettings);
document.addEventListener('change', readSettings);

// ---------------- Tab 切换 ----------------
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  document.querySelectorAll('section').forEach((s) => s.classList.toggle('on', s.id === 'tab-' + b.dataset.tab));
}));

// ---------------- 与页面通信 ----------------
let tabId = null;
let busy = false;

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}
async function ensureContent(id) {
  try {
    const r = await chrome.tabs.sendMessage(id, { type: 'cs:ping' });
    if (r && r.ok) return r;
  } catch (e) { /* 未注入 */ }
  try {
    // 页面在扩展安装/重载之前就打开了：补注入（page-hook 自带防重复）
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['page-hook.js'], world: 'MAIN' }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] });
    await sleep(300);
    return await chrome.tabs.sendMessage(id, { type: 'cs:ping' });
  } catch (e) { return null; }
}
function cs(msg) { return chrome.tabs.sendMessage(tabId, msg); }
function bg(msg) { return chrome.runtime.sendMessage(msg); }

async function refreshStatus() {
  if (busy) return;
  const t = await activeTab();
  if (!t || !t.url || !t.url.startsWith(GEMINI)) {
    tabId = null;
    $('status').innerHTML = '当前标签页不是 Gemini。请打开 <b>gemini.google.com</b>';
    return;
  }
  tabId = t.id;
  const r = t.status === 'complete' ? await ensureContent(t.id) : null;
  $('status').innerHTML = r
    ? `当前对话：<b>${esc(r.title)}</b>${r.generating ? '（生成中…）' : ''}`
    : '页面加载中…';
}
chrome.tabs.onActivated.addListener(refreshStatus);
chrome.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete' || info.title) refreshStatus(); });
chrome.windows.onFocusChanged.addListener(refreshStatus);

function esc(s) { return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---------------- 文件名 ----------------
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
function cleanSeg(s, max = 60) {
  let t = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if ([...t].length > max) t = [...t].slice(0, max).join('').trim();
  if (!t) t = '_';
  if (RESERVED.test(t)) t = '_' + t;
  return t;
}
function pad(n, w = 3) { return String(n).padStart(w, '0'); }
function buildBase(title, item, n) {
  const d = new Date();
  const name = (S.nameTpl || '{n}_{prompt}')
    .replace(/\{n\}/g, pad(n))
    .replace(/\{turn\}/g, pad(item.turnNo || 0, 2))
    .replace(/\{prompt\}/g, [...(item.prompt || 'image')].slice(0, 30).join(''))
    .replace(/\{title\}/g, title || '')
    .replace(/\{date\}/g, `${d.getFullYear()}${pad(d.getMonth() + 1, 2)}${pad(d.getDate(), 2)}`)
    .replace(/\{time\}/g, `${pad(d.getHours(), 2)}${pad(d.getMinutes(), 2)}${pad(d.getSeconds(), 2)}`);
  const segs = String(S.subfolder || '').split(/[\\/]+/).filter(Boolean).map((s) => cleanSeg(s));
  if (S.byTitle) segs.push(cleanSeg(title || 'Gemini'));
  segs.push(cleanSeg(name, 100));
  return segs.join('/');
}

// ---------------- 下载单张 ----------------
async function downloadOne(title, item, n, log) {
  const base = buildBase(title, item, n);
  if (S.dlMode === 'native' && item.hasNative) {
    await bg({ type: 'bg:suppress', ms: 70000 }); // 取消 Gemini 自己那份下载，避免重复
    let r;
    try { r = await cs({ type: 'cs:fetchFull', key: item.key, timeoutMs: 60000 }); }
    catch (err) { r = { ok: false, error: err.message }; }
    if (r && r.ok) {
      const filename = `${base}.${r.ext}`;
      const d = await bg({ type: 'bg:download', url: r.data, filename });
      // 再保留几秒拦截窗口，Gemini 自己的下载可能稍晚才出现
      setTimeout(() => bg({ type: 'bg:suppress', ms: 0 }), 5000);
      if (d && d.ok) { log(`✓ #${n} ${filename}（完整尺寸 ${r.w}×${r.h}，${(r.size / 1024 / 1024).toFixed(1)}MB）`, 'ok'); await sleep(600); return true; }
      r = { ok: false, error: d && d.error };
    } else {
      await bg({ type: 'bg:suppress', ms: 0 });
    }
    if (!S.fallback) { log(`✗ #${n} 完整尺寸失败：${r && r.error}`, 'err'); return false; }
    log(`… #${n} 完整尺寸失败（${r && r.error}），改用页面分辨率`);
  }
  const e = await cs({ type: 'cs:export', key: item.key, fmt: S.fmt });
  if (!e || !e.ok) { log(`✗ #${n} ${e && e.error}`, 'err'); return false; }
  const filename = `${base}.${e.ext}`;
  const d = await bg({ type: 'bg:download', url: e.data, filename });
  if (d && d.ok) { log(`✓ #${n} ${filename}（${e.w}×${e.h}）`, 'ok'); return true; }
  log(`✗ #${n} ${d && d.error}`, 'err');
  return false;
}

function makeLogger(el) {
  el.hidden = false; el.innerHTML = '';
  return (text, cls) => {
    const div = document.createElement('div');
    if (cls) div.className = cls;
    div.textContent = text;
    el.appendChild(div);
    el.scrollTop = el.scrollHeight;
  };
}

// ---------------- 批量下载 ----------------
let scanData = null; // { title, items }
let selected = new Set();
let stopFlag = false;

function renderGrid() {
  const g = $('grid');
  g.innerHTML = '';
  if (!scanData) return;
  scanData.items.forEach((it, i) => {
    const c = document.createElement('div');
    c.className = 'cell' + (selected.has(i) ? ' sel' : '');
    c.title = `#${i + 1}  第${it.turnNo}轮  ${it.w}×${it.h}\n${it.prompt}`;
    c.innerHTML = `${it.thumb ? `<img src="${it.thumb}">` : ''}<span class="no">${i + 1}</span><input class="ck" type="checkbox" ${selected.has(i) ? 'checked' : ''}>${it.done ? '<span class="done">✓</span>' : ''}`;
    c.addEventListener('click', () => { selected.has(i) ? selected.delete(i) : selected.add(i); renderGrid(); });
    g.appendChild(c);
  });
  $('dlBtn').disabled = busy || selected.size === 0;
  $('dlBtn').textContent = `下载选中（${selected.size}）`;
}

$('scanBtn').addEventListener('click', async () => {
  await refreshStatus();
  if (!tabId) return;
  busy = true;
  $('scanBtn').disabled = true;
  $('scanInfo').textContent = S.loadHistory ? '正在向上滚动加载完整历史并扫描图片…（长对话需要几十秒）' : '扫描中…';
  try {
    const r = await cs({ type: 'cs:scan', opts: { loadHistory: S.loadHistory, thumbs: true } });
    scanData = r;
    selected = new Set(r.items.map((_, i) => i));
    $('scanInfo').textContent = r.items.length
      ? `「${r.title}」共 ${r.items.length} 张生成图片（点缩略图切换选中）`
      : `「${r.title}」没有找到生成的图片`;
    $('selTools').hidden = !r.items.length;
  } catch (e) {
    $('scanInfo').textContent = '扫描失败：' + e.message + '（试试刷新 Gemini 页面）';
  }
  busy = false;
  $('scanBtn').disabled = false;
  renderGrid();
});

$('selAll').onclick = () => { selected = new Set(scanData.items.map((_, i) => i)); renderGrid(); };
$('selNone').onclick = () => { selected = new Set(); renderGrid(); };
$('selInv').onclick = () => { selected = new Set(scanData.items.map((_, i) => i).filter((i) => !selected.has(i))); renderGrid(); };
$('selRange').addEventListener('change', () => {
  if (!scanData) return;
  const N = scanData.items.length;
  const s = new Set();
  $('selRange').value.split(/[,，\s]+/).filter(Boolean).forEach((part) => {
    const m = part.match(/^(\d+)?\s*-\s*(\d+)?$/);
    if (m) {
      const a = m[1] ? +m[1] : 1, b = m[2] ? +m[2] : N;
      for (let i = a; i <= b; i++) if (i >= 1 && i <= N) s.add(i - 1);
    } else if (/^\d+$/.test(part) && +part >= 1 && +part <= N) s.add(+part - 1);
  });
  selected = s;
  renderGrid();
});

$('dlBtn').addEventListener('click', async () => {
  if (!scanData || !selected.size) return;
  await refreshStatus();
  if (!tabId) return;
  busy = true; stopFlag = false;
  $('dlBtn').disabled = true; $('dlStop').hidden = false;
  const log = makeLogger($('dlLog'));
  const idxs = [...selected].sort((a, b) => a - b);
  const prog = $('dlProg'); prog.hidden = false; prog.max = idxs.length; prog.value = 0;
  let ok = 0;
  for (const i of idxs) {
    if (stopFlag) { log('已停止'); break; }
    const it = scanData.items[i];
    try {
      if (await downloadOne(scanData.title, it, i + 1, log)) { ok++; it.done = true; }
    } catch (e) { log(`✗ #${i + 1} ${e.message}`, 'err'); }
    prog.value++;
  }
  log(`完成：成功 ${ok} / ${idxs.length}`, ok === idxs.length ? 'ok' : 'err');
  busy = false; $('dlStop').hidden = true;
  renderGrid();
});
$('dlStop').onclick = () => { stopFlag = true; };

// ---------------- 批量生成 ----------------
function parsePrompts() {
  const raw = $('prompts').value.replace(/\r/g, '');
  const parts = S.split === 'blank' ? raw.split(/\n\s*\n/) : raw.split('\n');
  return parts.map((s) => s.trim()).filter(Boolean);
}
function updatePromptCount() {
  const n = parsePrompts().length;
  const rep = Math.max(1, Number($('repeat').value) || 1);
  $('promptCount').textContent = n ? `共 ${n} 条${rep > 1 ? ` × ${rep} 次 = ${n * rep} 次发送` : ''}` : '';
}
['prompts', 'repeat'].forEach((id) => $(id).addEventListener('input', updatePromptCount));
document.querySelectorAll('input[name=split]').forEach((r) => r.addEventListener('change', () => setTimeout(updatePromptCount)));

async function gotoUrl(url) {
  await chrome.tabs.update(tabId, { url, active: true });
  // 等页面加载 + 内容脚本就绪
  const t0 = Date.now();
  await sleep(1000);
  while (Date.now() - t0 < 60000) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete') {
      const r = await ensureContent(tabId);
      if (r && r.ok) {
        await cs({ type: 'cs:waitReady' }).catch(() => {});
        return true;
      }
    }
    await sleep(500);
  }
  return false;
}

$('genBtn').addEventListener('click', async () => {
  const prompts = parsePrompts();
  if (!prompts.length) { alertLog('先填提示词'); return; }
  await refreshStatus();
  if (!tabId) { alertLog('请先切到 Gemini 标签页'); return; }
  if (S.target === 'url' && !/^https:\/\/gemini\.google\.com\/app\/[a-z0-9]+/i.test(S.targetUrl.trim())) {
    alertLog('指定对话的链接格式应为 https://gemini.google.com/app/xxxx'); return;
  }

  const rep = Math.max(1, S.repeat || 1);
  const jobs = [];
  prompts.forEach((p) => { for (let k = 0; k < rep; k++) jobs.push(p); });

  busy = true; stopFlag = false;
  $('genBtn').disabled = true; $('genStop').hidden = false;
  const log = makeLogger($('genLog'));
  const prog = $('genProg'); prog.hidden = false; prog.max = jobs.length; prog.value = 0;

  if (S.target === 'new') { log('打开新对话…'); await gotoUrl(GEMINI + 'app'); }
  if (S.target === 'url') { log('打开指定对话…'); await gotoUrl(S.targetUrl.trim()); }

  let okCount = 0, imgTotal = 0, dlCounter = 0;
  for (let j = 0; j < jobs.length; j++) {
    if (stopFlag) { log('已停止'); break; }
    if (S.target === 'each') { await gotoUrl(GEMINI + 'app'); }
    const text = (S.prefix ? S.prefix.trim() + ' ' : '') + jobs[j];
    log(`→ [${j + 1}/${jobs.length}] ${jobs[j].slice(0, 60)}`);
    let r;
    try {
      r = await cs({ type: 'cs:send', text, opts: { timeoutMs: S.timeout * 1000 } });
    } catch (e) { r = { ok: false, error: e.message }; }
    if (stopFlag) { log('已停止'); break; }

    if (r && r.ok) {
      okCount++; imgTotal += r.imgCount || 0;
      log(`  完成，${r.imgCount || 0} 张图${r.imgCount ? '' : '（没出图，回复：' + (r.respText || '').slice(0, 60) + '）'}`, r.imgCount ? 'ok' : 'err');
      if (S.autoDl && r.imgCount && r.turnId) {
        const sc = await cs({ type: 'cs:scan', opts: { loadHistory: false, thumbs: false, onlyTurnId: r.turnId } });
        for (const it of sc.items) {
          if (!it.prompt) it.prompt = jobs[j];
          await downloadOne(sc.title, it, ++dlCounter, (t, c) => log('  ' + t, c));
        }
      }
    } else {
      log(`  ✗ ${r && r.error}`, 'err');
      if (S.stopOnFail) break;
    }
    prog.value = j + 1;
    if (j < jobs.length - 1 && S.gap > 0 && !stopFlag) await sleep(S.gap * 1000);
  }
  log(`结束：成功 ${okCount} / ${jobs.length}，共出图 ${imgTotal} 张`, okCount === jobs.length ? 'ok' : 'err');
  busy = false;
  $('genBtn').disabled = false; $('genStop').hidden = true;
  refreshStatus();
});
$('genStop').onclick = () => { stopFlag = true; if (tabId) cs({ type: 'cs:abort' }).catch(() => {}); };

function alertLog(text) { makeLogger($('genLog'))(text, 'err'); }

// ---------------- 启动 ----------------
loadSettings().then(refreshStatus);
