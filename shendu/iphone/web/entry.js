import {startApp} from '../../public/app.js';
import {installShell} from './shell.js';
import {createReviewLayout} from './review.js';
import {renderOverview} from './phone-overview.js';
import {syncPhoneArchives, restoreArchivePosition} from './phone-archive.js';
import {installReceiptCache} from '../../public/receipt-client.js';
import {installReceiptRecognition} from './receipt-vision.js';
import {createCache} from './cache.js';
import {createSavedData} from './saved-data.js';
import {mountCacheSettings} from './cache-settings.js';

const cache=createCache();
installReceiptCache(cache.receipts);
installReceiptRecognition();
document.addEventListener('visibilitychange',()=>{if (document.hidden) cache.cancel()});

startApp({
  cache,
  savedData: createSavedData(cache),
  mount(hooks) {
    cache.setRequest(hooks.request);
    if (typeof hooks.canHotReload === 'function') globalThis.__shenduCanHotReload = hooks.canHotReload;
    installShell({...hooks, mountCache:link=>mountCacheSettings(link,cache)});
  },
  overview: renderOverview,
  archive: syncPhoneArchives,
  restore: restoreArchivePosition,
  review: createReviewLayout
});
