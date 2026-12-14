import {startApp} from '../../shendu/public/app.js';
import {installShell} from './shell.js';
import {createReviewLayout} from './review.js';
import {renderOverview} from './phone-overview.js';
import {syncPhoneArchives, restoreArchivePosition} from './phone-archive.js';

startApp({
  mount: installShell,
  overview: renderOverview,
  archive: syncPhoneArchives,
  restore: restoreArchivePosition,
  review: createReviewLayout
});
