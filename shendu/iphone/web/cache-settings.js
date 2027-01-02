import {MiB} from './cache.js';

export function mountCacheSettings(link,cache) {
  const panel=link.ownerDocument.createElement('details');
  panel.className='iphone-cache';
  panel.innerHTML=`
    <summary class="settings-menu-item">
      <span class="workspace-setting-copy"><strong>存储与缓存</strong>
        <small>本机截图、复盘和账本</small><span class="workspace-setting-enter" aria-hidden="true"></span>
      </span>
      <span class="workspace-setting-art" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
          <path d="M3 14 6 5h12l3 9v5H3zM3 14h18m-4 2.5h1m-4 0h1"/>
        </svg>
      </span>
    </summary>
    <div class="cache-options">
      <progress max="1" value="0" aria-label="缓存空间用量"></progress>
      <label>自动下载截图<input type="checkbox" data-pref="enabled" role="switch"></label>
      <label>仅在 Wi-Fi 下下载<input type="checkbox" data-pref="wifiOnly" role="switch"></label>
      <label>自动下载范围<select data-pref="days">
        <option value="7">最近 7 天</option><option value="30">最近 30 天</option><option value="90">最近 90 天</option>
      </select></label>
      <label>本机缓存上限<select data-limit>
        <option value="100">100 MB</option><option value="250">250 MB</option>
        <option value="500">500 MB</option><option value="1024">1 GB</option>
      </select></label>
      <p>查看或上传成功的截图会自动保留。批量下载在应用打开时进行。空间不足时优先清理较久未用的内容。</p>
      <div><button type="button" data-download></button><button type="button" data-clear>清除本机缓存</button></div>
      <p>清除后可重新下载，不会删除云端资料。缓存不能替代备份。</p>
      <p role="status" aria-live="polite"></p>
    </div>`;
  link.after(panel);
  const find=selector=>panel.querySelector(selector);
  const status=find('[role=status]'),download=find('[data-download]'),clear=find('[data-clear]'),limit=find('[data-limit]');
  const progress=find('progress'),summary=find('small');
  let running=false;
  const label=()=>{download.textContent=running?'停止下载':cache.indexed?'下载全部截图':'下载近 90 天'};
  function paint() {
    for (const input of panel.querySelectorAll('[data-pref]')) {
      const value=cache.prefs[input.dataset.pref];
      if (input.type==='checkbox') input.checked=value;
      else {input.value=String(value);input.disabled=!cache.prefs.enabled}
    }
    label();
  }
  async function refresh() {
    const stats=await cache.stats();
    if (!panel.isConnected) return;
    if (!stats) {
      summary.textContent='本机缓存暂不可用';
      clear.disabled=download.disabled=limit.disabled=true;
      return;
    }
    clear.disabled=download.disabled=limit.disabled=false;
    progress.value=stats.bytes/stats.limit;
    limit.value=String(stats.limit/MiB);
    summary.textContent=stats.images+' 张截图 · '+(stats.bytes/MiB).toFixed(1)+' / '+stats.limit/MiB+' MB';
    label();
  }
  panel.addEventListener('toggle',()=>{if (panel.open) void refresh()});
  panel.addEventListener('change',async event=>{
    const input=event.target;
    if (input===limit) {
      if (!await cache.limit(Number(input.value)*MiB)) status.textContent='暂时无法设置上限';
      await refresh();
    } else if (input.dataset.pref) {
      cache.configure({[input.dataset.pref]:input.type==='checkbox'?input.checked:Number(input.value)});
      paint();
      status.textContent=cache.prefs.enabled?'已更新，下一次同步时生效':'已关闭自动下载';
    }
  });
  const report=({message,saved,existing,failed})=>{
    status.textContent=message+' · 新增 '+saved+'，已有 '+existing+'，失败 '+failed;
  };
  download.addEventListener('click',async()=>{
    if (running) {cache.cancel();return}
    running=true;
    label();
    status.textContent='正在检查本机截图…';
    try {report(await cache.download(report))}
    finally {running=false;await refresh()}
  });
  clear.addEventListener('click',async()=>{
    clear.disabled=true;
    const cleared=await cache.clear({manual:true});
    status.textContent=cleared?'已清除本机缓存':'清除失败，请稍后重试';
    await refresh();
  });
  paint();
  void refresh();
}
