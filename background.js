// Gemini 图片助手 - background service worker

const enablePanel = () => chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener(enablePanel);
chrome.runtime.onStartup.addListener(enablePanel);

// ---------- 完整尺寸模式：原图由扩展自己保存，Gemini 自己触发的那份下载取消掉，避免重复 ----------
let suppressUntil = 0;

function fromGemini(item) {
  const s = [item.url, item.finalUrl, item.referrer].join(' ');
  return /gemini\.google\.com|googleusercontent\.com|lh3\.google\.com/.test(s);
}

chrome.downloads.onCreated.addListener((item) => {
  if (Date.now() > suppressUntil) return;
  if (item.byExtensionId === chrome.runtime.id) return;
  if (!fromGemini(item)) return;
  chrome.downloads.cancel(item.id)
    .then(() => chrome.downloads.erase({ id: item.id }))
    .catch(() => {});
});

// ---------- 扩展自己下载（dataURL） ----------
function waitDownloadDone(id, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(onChanged);
      resolve({ ok: true, note: 'not-confirmed' });
    }, timeoutMs);
    function onChanged(delta) {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete' || delta.state.current === 'interrupted') {
        clearTimeout(timer);
        chrome.downloads.onChanged.removeListener(onChanged);
        resolve(delta.state.current === 'complete'
          ? { ok: true, id }
          : { ok: false, error: (delta.error && delta.error.current) || 'interrupted' });
      }
    }
    chrome.downloads.onChanged.addListener(onChanged);
  });
}

async function downloadData(url, filename) {
  try {
    const id = await chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false });
    return await waitDownloadDone(id);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === 'bg:download') {
    downloadData(msg.url, msg.filename).then(sendResponse);
    return true;
  }
  if (msg.type === 'bg:suppress') {
    suppressUntil = Date.now() + (msg.ms || 0);
    sendResponse({ ok: true });
  }
});
