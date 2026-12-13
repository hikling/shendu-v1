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
  review: createReviewLayout,
  saveButton: '<button type="button" class="mobile-review-top-save" id="save-draft" aria-label="保存草稿">保存</button>'
});
