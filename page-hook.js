// 运行在页面主世界（world: MAIN）。
// Gemini 点"下载完整尺寸"时会 fetch 原图（URL 含 -d / =d），这里在"已布防"时截获原图 Blob，
// 交给 content.js 由扩展自己保存。未布防时什么都不做。
(() => {
  if (window.__gihHooked) return;
  window.__gihHooked = true;
  const origFetch = window.fetch;
  const armed = () => document.documentElement && document.documentElement.dataset.gihArmed === '1';
  const isPreview = (u) => /=s\d+-rw/.test(u); // 页面展示用的缩略尺寸

  window.fetch = async function (...args) {
    const res = await origFetch.apply(this, args);
    try {
      if (armed()) {
        const url = res.url || String((args[0] && args[0].url) || args[0] || '');
        const ct = res.headers.get('content-type') || '';
        if (/googleusercontent\.com|lh3\.google\.com/.test(url) && ct.startsWith('image/') && !isPreview(url)) {
          res.clone().blob().then((blob) => {
            window.postMessage({ __gih: 'fullsize', blob, url }, location.origin);
          }).catch(() => {});
        }
      }
    } catch (e) { /* ignore */ }
    return res;
  };
})();
