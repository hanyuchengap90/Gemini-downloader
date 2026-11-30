// Gemini 图片助手 - content script（运行在 gemini.google.com）
// 依赖 Gemini 页面 DOM，改版时优先修改下面的 SEL。
(() => {
  // 不做"已注入"判断：侧边栏只在 ping 不通时才补注入（如扩展刚重载、旧脚本已失效）。

  const SEL = {
    scroller: 'infinite-scroller.chat-history, #chat-history',
    turn: 'div.conversation-container',
    userQuery: 'user-query',
    modelResponse: 'model-response',
    genImg: 'generated-image img.image, single-image img.image',
    genImgHost: 'generated-image, single-image',
    nativeDlBtn: 'download-generated-image-button button',
    editor: 'rich-textarea .ql-editor, rich-textarea [contenteditable="true"]',
    inputArea: 'input-area-v2, input-container',
  };
  const RE_SEND = /发送|傳送|Send/i;
  const RE_STOP = /停止|Stop/i;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let aborted = false;
  let lastMutation = Date.now();
  new MutationObserver(() => { lastMutation = Date.now(); })
    .observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  // ---------- 基础信息 ----------
  function convId() {
    const m = location.pathname.match(/\/app\/([a-z0-9]+)/i);
    return m ? m[1] : '';
  }
  function title() {
    return (document.title || '').replace(/\s*[-–|]\s*Google Gemini\s*$/i, '').trim() || convId() || 'Gemini';
  }
  function isGenerating() {
    const btns = document.querySelectorAll(`${SEL.inputArea} button`);
    for (const b of btns) {
      const label = b.getAttribute('aria-label') || '';
      if (RE_STOP.test(label) || /\bstop\b/.test(b.className)) return true;
    }
    return false;
  }
  function turns() { return [...document.querySelectorAll(SEL.turn)]; }
  function promptOf(turn) {
    const uq = turn && turn.querySelector(SEL.userQuery);
    if (!uq) return '';
    const q = uq.querySelector('.query-text, .query-text-line');
    let t = (q ? q.innerText : uq.innerText) || '';
    return t.replace(/^\s*(你说|You said)\s*/i, '').replace(/\s+/g, ' ').trim();
  }

  // ---------- 加载完整历史（向上滚动直到不再出现新回合） ----------
  async function loadAll(maxRounds = 80) {
    const sc = document.querySelector('infinite-scroller.chat-history') || document.querySelector(SEL.scroller);
    if (!sc) return turns().length;
    let last = -1, stable = 0;
    for (let i = 0; i < maxRounds && !aborted; i++) {
      sc.scrollTop = 0;
      await sleep(1200);
      const n = turns().length;
      if (n === last) { if (++stable >= 3) break; } else { stable = 0; last = n; }
    }
    return turns().length;
  }

  // ---------- 图片枚举 ----------
  function collect() {
    const out = [];
    const ts = turns();
    const seen = new Set();
    const push = (img, turn, turnNo) => {
      if (seen.has(img)) return;
      seen.add(img);
      out.push({ img, turn, turnNo });
    };
    if (ts.length) {
      ts.forEach((t, i) => t.querySelectorAll(SEL.genImg).forEach((img) => push(img, t, i + 1)));
    } else {
      document.querySelectorAll(SEL.genImg).forEach((img) => push(img, null, 0));
    }
    return out;
  }

  async function ensureLoaded(img, timeout = 8000) {
    if (img.complete && img.naturalWidth > 0) return true;
    img.scrollIntoView({ block: 'center' });
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (img.complete && img.naturalWidth > 0) return true;
      await sleep(250);
    }
    return false;
  }

  function toCanvas(img, maxW) {
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = maxW && w > maxW ? maxW / w : 1;
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }

  async function scan({ loadHistory = true, thumbs = true, onlyTurnId = null } = {}) {
    aborted = false;
    if (loadHistory) await loadAll();
    let list = collect();
    if (onlyTurnId) list = list.filter((x) => x.turn && x.turn.id === onlyTurnId);
    const items = [];
    for (let i = 0; i < list.length; i++) {
      const { img, turn, turnNo } = list[i];
      await ensureLoaded(img, 4000);
      let thumb = '';
      if (thumbs && img.naturalWidth) {
        try { thumb = toCanvas(img, 200).toDataURL('image/jpeg', 0.7); } catch (e) { /* tainted */ }
      }
      const host = img.closest(SEL.genImgHost);
      const posInTurn = turn ? [...turn.querySelectorAll(SEL.genImg)].indexOf(img) : i;
      items.push({
        key: `${turn ? turn.id : 'g'}:${posInTurn}`,
        turnId: turn ? turn.id : '',
        posInTurn,
        turnNo,
        prompt: promptOf(turn),
        w: img.naturalWidth, h: img.naturalHeight,
        thumb,
        hasNative: !!(host && (host.closest('generated-image') || host).querySelector(SEL.nativeDlBtn)),
      });
    }
    return { title: title(), convId: convId(), url: location.href, items };
  }

  function findImg(key) {
    const [turnId, pos] = key.split(':');
    if (turnId && turnId !== 'g') {
      const t = document.getElementById(turnId);
      return t ? t.querySelectorAll(SEL.genImg)[+pos] : null;
    }
    return document.querySelectorAll(SEL.genImg)[+pos] || null;
  }

  async function exportCanvas(key, fmt = 'png', quality = 0.95) {
    const img = findImg(key);
    if (!img) return { ok: false, error: '找不到图片（页面可能已刷新）' };
    if (!(await ensureLoaded(img))) return { ok: false, error: '图片未加载' };
    try {
      const mime = fmt === 'jpg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png';
      const data = toCanvas(img).toDataURL(mime, quality);
      return { ok: true, data, ext: fmt, w: img.naturalWidth, h: img.naturalHeight };
    } catch (e) {
      return { ok: false, error: '导出失败：' + e.message };
    }
  }

  // 完整尺寸：布防 page-hook → 点 Gemini 自带按钮 → 截获它 fetch 到的原图 Blob
  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }
  const extFromType = (t) => (/jpeg/.test(t) ? 'jpg' : /webp/.test(t) ? 'webp' : /gif/.test(t) ? 'gif' : 'png');

  async function fetchFull(key, timeoutMs = 60000) {
    const img = findImg(key);
    if (!img) return { ok: false, error: '找不到图片' };
    const host = img.closest('generated-image') || img.closest(SEL.genImgHost);
    const btn = host && host.querySelector(SEL.nativeDlBtn);
    if (!btn) return { ok: false, error: '没有原生下载按钮' };
    img.scrollIntoView({ block: 'center' });
    await sleep(200);

    let onMsg;
    const got = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), timeoutMs);
      onMsg = (ev) => {
        const d = ev.data;
        if (ev.source !== window || !d || d.__gih !== 'fullsize' || !(d.blob instanceof Blob)) return;
        clearTimeout(timer);
        resolve(d.blob);
      };
      window.addEventListener('message', onMsg);
    });
    document.documentElement.dataset.gihArmed = '1';
    try {
      btn.click();
      const blob = await got;
      if (!blob) return { ok: false, error: '等待原图超时（Gemini 没有返回原图）' };
      let w = 0, h = 0;
      try { const bm = await createImageBitmap(blob); w = bm.width; h = bm.height; bm.close && bm.close(); } catch (e) { /* ignore */ }
      return { ok: true, data: await blobToDataURL(blob), ext: extFromType(blob.type), w, h, size: blob.size };
    } finally {
      delete document.documentElement.dataset.gihArmed;
      window.removeEventListener('message', onMsg);
    }
  }

  // ---------- 发送提示词并等待完成 ----------
  function sendButton() {
    const btns = [...document.querySelectorAll(`${SEL.inputArea} button`)];
    return btns.find((b) => RE_SEND.test(b.getAttribute('aria-label') || '') || /send-button/.test(b.className));
  }

  async function waitUntil(fn, timeout, step = 500) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (aborted) return false;
      if (fn()) return true;
      await sleep(step);
    }
    return false;
  }

  async function sendPrompt(text, { timeoutMs = 240000, stableMs = 4000 } = {}) {
    aborted = false;
    // 等上一条结束
    await waitUntil(() => !isGenerating(), 120000);
    const editor = await (async () => {
      let e = null;
      await waitUntil(() => (e = document.querySelector(SEL.editor)), 20000);
      return e;
    })();
    if (!editor) return { ok: false, error: '找不到输入框' };

    editor.focus();
    document.execCommand('selectAll', false, null);
    document.execCommand('delete', false, null);
    document.execCommand('insertText', false, text);
    await sleep(400);
    if (!editor.innerText.trim()) {
      editor.textContent = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
      await sleep(400);
    }

    const before = turns().length;
    let btn = null;
    await waitUntil(() => {
      btn = sendButton();
      return btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true';
    }, 10000, 200);
    if (btn && !btn.disabled) btn.click();
    else {
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    }

    const t0 = Date.now();
    // 以"最后一轮的用户提问 = 刚发的内容"为准，避免把历史加载误判成新回复
    const norm = (s) => s.replace(/\s+/g, '').slice(0, 20);
    const want = norm(text);
    const appeared = await waitUntil(() => {
      const ts = turns();
      const last = ts[ts.length - 1];
      if (!(ts.length > before && last)) return false;
      return norm(promptOf(last)).startsWith(want.slice(0, 12)) || isGenerating();
    }, 30000, 300);
    if (!appeared) return { ok: false, error: '发送后没有出现新回复（可能未发送成功）' };

    // 等待：不在生成 + 最后一个回合 DOM 稳定 + 图片都加载完
    const lastTurn = () => { const ts = turns(); return ts[ts.length - 1]; };
    const imagesReady = () => {
      const t = lastTurn();
      if (!t) return true;
      return [...t.querySelectorAll(SEL.genImg)].every((i) => i.complete && i.naturalWidth > 0);
    };
    const done = await waitUntil(
      () => Date.now() - t0 > 5000 && !isGenerating() && imagesReady() && Date.now() - lastMutation > stableMs,
      timeoutMs, 1000
    );
    const t = lastTurn();
    const imgCount = t ? t.querySelectorAll(SEL.genImg).length : 0;
    const respText = t ? ((t.querySelector(SEL.modelResponse) || {}).innerText || '').slice(0, 200) : '';
    if (aborted) return { ok: false, error: '已中止', turnId: t && t.id, imgCount };
    return { ok: done, error: done ? '' : '等待超时', turnId: t ? t.id : '', imgCount, respText };
  }

  // 打开对话后等页面就绪：输入框出现 + 历史回合数稳定
  async function waitReady(timeout = 25000) {
    const t0 = Date.now();
    let last = -1, since = Date.now();
    while (Date.now() - t0 < timeout) {
      const n = turns().length;
      if (n !== last) { last = n; since = Date.now(); }
      if (document.querySelector(SEL.editor) && Date.now() - since > 2500) return { ok: true, turns: n };
      await sleep(300);
    }
    return { ok: !!document.querySelector(SEL.editor), turns: turns().length };
  }

  // ---------- 消息 ----------
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    const reply = (p) => { Promise.resolve(p).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e && e.message || e) })); return true; };
    switch (msg && msg.type) {
      case 'cs:ping': sendResponse({ ok: true, title: title(), convId: convId(), url: location.href, generating: isGenerating() }); return;
      case 'cs:scan': return reply(scan(msg.opts || {}));
      case 'cs:export': return reply(exportCanvas(msg.key, msg.fmt, msg.quality));
      case 'cs:fetchFull': return reply(fetchFull(msg.key, msg.timeoutMs));
      case 'cs:send': return reply(sendPrompt(msg.text, msg.opts || {}));
      case 'cs:waitReady': return reply(waitReady());
      case 'cs:abort': aborted = true; sendResponse({ ok: true }); return;
    }
  });
})();
