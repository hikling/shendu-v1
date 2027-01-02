import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {interpretReceipt} from '../../shendu/iphone/web/receipt-vision.js';
import {parseReceiptText} from '../../shendu/public/finance-domain.js';

const scans = JSON.parse(readFileSync(0,'utf8'));
assert.equal(scans.length,2);
for (const [i,expression] of ['23.50','68.20'].entries()) {
  const {full,detail} = scans[i];
  const result = await interpretReceipt(full,async () => detail);
  const drafts = parseReceiptText(result?.text);
  assert.deepEqual(drafts.map(row => row.expression),[expression],
    'Synthetic OCR fixture ' + i + ': ' + JSON.stringify(full.lines));
}
console.log('Vision recognized the generated light and dark payment screenshots.');
