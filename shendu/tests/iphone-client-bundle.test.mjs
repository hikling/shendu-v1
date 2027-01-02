import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const bundleRoot = new URL('../public/iphone-client/', import.meta.url);
const bridgeRoot = new URL('../iphone/bridge/', import.meta.url);
const iosShenduRoot = new URL('../../ios/Shendu/', import.meta.url);
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const normalizeLf = buffer => Buffer.from(buffer.toString('utf8').replaceAll('\r\n', '\n'), 'utf8');

test('server-hosted iPhone OTA bundle has exact v1 manifest, v2 offline asset pack, font block rules, and hot-reload guard', async () => {
  const rawManifest = await readFile(new URL('manifest.json', bundleRoot), 'utf8');
  const manifest = JSON.parse(rawManifest);
  assert.equal(manifest.schema, 1);
  assert.match(manifest.bundleSha256, /^[0-9a-f]{64}$/);

  const expectedFiles = ['Client.js', 'Fluid.js', 'GlassChrome.js', 'Rules.json', 'Viewport.js'];
  assert.deepEqual(Object.keys(manifest.files).sort(), expectedFiles);

  let summary = '';
  for (const name of expectedFiles) {
    const spec = manifest.files[name];
    assert.match(spec.sha256, /^[0-9a-f]{64}$/, name);
    const data = await readFile(new URL(name, bundleRoot));
    assert.equal(data.byteLength, spec.bytes, `${name} byte size must match manifest`);
    assert.equal(sha256(data), spec.sha256, `${name} sha256 must match manifest`);
    summary += `${name}:${spec.sha256}\n`;
  }
  assert.equal(sha256(Buffer.from(summary, 'utf8')), manifest.bundleSha256);

  const clientJs = await readFile(new URL('Client.js', bundleRoot), 'utf8');
  for (const marker of [
    'shendu-client', 'shenduClient', '__shenduCanHotReload',
    'shenduCache', 'shenduAssets', 'shenduReceiptVision', 'mobile-ios-tabbar'
  ]) {
    assert.ok(clientJs.includes(marker), `Client.js missing expected marker: ${marker}`);
  }
  for (const forbidden of [
    'tap-probe.js', 'review-smoke.js', 'test_session=local',
    '/assets/fonts/great-vibes/', '/assets/fonts/pinyon-script/', '/assets/fonts/alex-brush/'
  ]) {
    assert.equal(clientJs.includes(forbidden), false, `Client.js must not include forbidden code/font: ${forbidden}`);
  }

  const rules = JSON.parse(await readFile(new URL('Rules.json', bundleRoot), 'utf8'));
  assert.ok(Array.isArray(rules) && rules.length >= 11);
  assert.ok(rules.every(rule =>
    typeof rule?.trigger?.['url-filter'] === 'string' &&
    rule.trigger['url-filter'].startsWith('^https://') &&
    rule?.action?.type === 'block'
  ), 'Rules.json may only contain HTTPS block rules');
  assert.ok(
    rules.some(rule => rule.trigger['url-filter'] === '^https://[^/]+/assets/fonts/.*'),
    'Rules.json must block external desktop WebFont slices on iPhone'
  );

  // Validate v2 single-stream offline pack (version.json + bundle.pack)
  const version = JSON.parse(await readFile(new URL('version.json', bundleRoot), 'utf8'));
  assert.equal(version.schema, 2);
  assert.equal(version.packFile, 'bundle.pack');
  assert.equal(version.scriptCount, 5);
  assert.ok(version.assetCount >= 125, `Expected >=125 mobile assets, got ${version.assetCount}`);
  assert.ok(version.packBytes < 6 * 1024 * 1024, `Offline pack should stay compact (<6 MiB), got ${version.packBytes}`);

  const pack = await readFile(new URL('bundle.pack', bundleRoot));
  assert.equal(pack.byteLength, version.packBytes);
  assert.equal(sha256(pack), version.packSha256);
  assert.equal(pack.subarray(0, 8).toString('ascii'), 'SHENDUPK');
  const headerLen = pack.readUInt32BE(8);
  assert.ok(headerLen > 64 && headerLen < 262144);
  const payloadStart = 12 + headerLen;
  const header = JSON.parse(pack.subarray(12, payloadStart).toString('utf8'));
  assert.equal(header.schema, 2);
  assert.equal(header.bundleSha256, version.bundleSha256);
  assert.equal(payloadStart + header.payloadBytes, pack.byteLength);

  let expectedOffset = 0;
  let packSummary = '';
  for (const script of header.scripts) {
    assert.equal(script.offset, expectedOffset);
    const slice = pack.subarray(payloadStart + script.offset, payloadStart + script.offset + script.bytes);
    assert.equal(slice.byteLength, script.bytes);
    assert.equal(sha256(slice), script.sha256);
    expectedOffset += script.bytes;
    packSummary += `script:${script.name}:${script.sha256}\n`;
  }
  const assetPaths = new Set();
  for (const asset of header.assets) {
    assert.ok(asset.path.startsWith('/assets/'), asset.path);
    assert.equal(asset.offset, expectedOffset);
    const slice = pack.subarray(payloadStart + asset.offset, payloadStart + asset.offset + asset.bytes);
    assert.equal(slice.byteLength, asset.bytes);
    assert.equal(sha256(slice), asset.sha256);
    expectedOffset += asset.bytes;
    packSummary += `asset:${asset.path}:${asset.sha256}\n`;
    assetPaths.add(asset.path);
  }
  assert.equal(expectedOffset, header.payloadBytes);
  assert.equal(sha256(Buffer.from(packSummary, 'utf8')), version.bundleSha256);
  for (const mustHave of [
    '/assets/daily/journal.webp',
    '/assets/extended/weekly-pattern.webp',
    '/assets/records/daily-01-morning-window.webp',
    '/assets/date-marks/calendar.webp',
    '/assets/date-marks/avatars/anniversary-01.webp',
    '/assets/finance/ledger.webp',
    '/assets/workspace/settings.webp'
  ]) {
    assert.ok(assetPaths.has(mustHave), `Offline pack missing required illustration: ${mustHave}`);
  }
});

test('server bridge scripts stay aligned with native iOS carrier fallback resources', async () => {
  for (const script of ['Viewport.js', 'GlassChrome.js', 'Fluid.js']) {
    const serverCopy = normalizeLf(await readFile(new URL(script, bridgeRoot)));
    const iosCopy = normalizeLf(await readFile(new URL(script, iosShenduRoot)));
    assert.deepEqual(serverCopy, iosCopy, `${script} must match ios/Shendu/${script}`);
  }
  const serverSeal = await readFile(new URL('Seal.png', bridgeRoot));
  const iosSeal = await readFile(new URL('Assets.xcassets/Seal.imageset/Seal.png', iosShenduRoot));
  assert.deepEqual(serverSeal, iosSeal, 'Seal.png must match iOS asset catalog');
});
