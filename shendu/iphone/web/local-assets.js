// Hydrates built-in /assets/* illustrations directly from the iPhone carrier's
// verified local offline pack into same-origin Blob ObjectURLs so pages render
// with zero /assets/* network requests after initial server setup.
const blobUrls = new Map();

function base64ToBlob(base64, mime) {
  const bytes = typeof Uint8Array.fromBase64 === 'function'
    ? Uint8Array.fromBase64(base64)
    : Uint8Array.from(atob(base64), ch => ch.charCodeAt(0));
  return new Blob([bytes], {type: mime});
}

function cleanAssetPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/assets/')) return '';
  const query = rawUrl.indexOf('?');
  return query === -1 ? rawUrl : rawUrl.slice(0, query);
}

export function hasLocalAsset(rawUrl) {
  const clean = cleanAssetPath(rawUrl);
  return Boolean(clean) && blobUrls.has(clean);
}

export function resolveLocalAsset(rawUrl) {
  const clean = cleanAssetPath(rawUrl);
  return (clean && blobUrls.get(clean)) || rawUrl;
}

export function initLocalAssets(bridge = globalThis.webkit?.messageHandlers?.shenduAssets) {
  if (!bridge || typeof URL?.createObjectURL !== 'function') return null;
  try {
    return Promise.resolve(bridge.postMessage({op: 'all'})).then(entries => {
      if (!entries || typeof entries !== 'object') return;
      for (const [path, item] of Object.entries(entries)) {
        if (!path.startsWith('/assets/') || typeof item?.base64 !== 'string') continue;
        try {
          const blob = base64ToBlob(item.base64, item.mime || 'image/webp');
          const previous = blobUrls.get(path);
          if (previous) URL.revokeObjectURL(previous);
          blobUrls.set(path, URL.createObjectURL(blob));
        } catch {}
      }
    }).catch(() => {});
  } catch {
    return null;
  }
}

export function showBundleUpdateBanner({canApply} = {}) {
  const doc = globalThis.document;
  if (!doc?.body || doc.getElementById('shendu-ota-banner')) return;
  const bar = doc.createElement('aside');
  bar.id = 'shendu-ota-banner';
  bar.setAttribute('role', 'status');
  bar.style.cssText = [
    'position:fixed',
    'left:50%',
    'top:calc(env(safe-area-inset-top, 12px) + 10px)',
    'transform:translateX(-50%)',
    'z-index:2147483000',
    'display:flex',
    'align-items:center',
    'gap:10px',
    'max-width:calc(100vw - 28px)',
    'padding:8px 10px 8px 14px',
    'border-radius:999px',
    'background:rgba(20,54,61,0.92)',
    'color:#f4fbfa',
    'box-shadow:0 10px 28px rgba(8,24,30,0.24)',
    'font:500 13px/1.3 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
    '-webkit-backdrop-filter:blur(14px)',
    'backdrop-filter:blur(14px)'
  ].join(';');

  const defaultCopy = '云端界面已更新到本地';
  const text = doc.createElement('span');
  text.textContent = defaultCopy;
  text.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis';

  let hintTimer = 0;
  const apply = doc.createElement('button');
  apply.type = 'button';
  apply.textContent = '立即生效';
  apply.style.cssText = [
    'border:0',
    'border-radius:999px',
    'padding:5px 11px',
    'min-height:28px',
    'background:#80dfcd',
    'color:#092e2c',
    'font:600 12.5px/1 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
    'white-space:nowrap',
    'cursor:pointer'
  ].join(';');
  apply.addEventListener('click', () => {
    if (typeof canApply === 'function' && !canApply()) {
      text.textContent = '请先保存当前编辑内容后再刷新';
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => { text.textContent = defaultCopy; }, 3200);
      return;
    }
    const control = globalThis.webkit?.messageHandlers?.shenduBundle;
    if (control) {
      Promise.resolve(control.postMessage('apply')).catch(() => location.reload());
    } else {
      location.reload();
    }
  });

  const dismiss = doc.createElement('button');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', '稍后生效');
  dismiss.textContent = '×';
  dismiss.style.cssText = [
    'border:0',
    'background:transparent',
    'color:rgba(244,251,250,0.75)',
    'font:600 16px/1 -apple-system,sans-serif',
    'padding:2px 6px',
    'min-height:28px',
    'cursor:pointer'
  ].join(';');
  dismiss.addEventListener('click', () => bar.remove());

  bar.append(text, apply, dismiss);
  doc.body.append(bar);
}
