import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const bundleRoot = new URL('../public/iphone-client/', import.meta.url);
const bridgeRoot = new URL('../iphone/bridge/', import.meta.url);
const iosShenduRoot = new URL('../../ios/Shendu/', import.meta.url);
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const normalizeLf = buffer => Buffer.from(buffer.toString('utf8').replaceAll('\r\n', '\n'), 'utf8');

test('server-hosted iPhone OTA bundle has exact SHA-256 manifest, safe block rules, and hot-reload guard', async () => {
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
    'shenduCache', 'shenduReceiptVision', 'mobile-ios-tabbar'
  ]) {
    assert.ok(clientJs.includes(marker), `Client.js missing expected marker: ${marker}`);
  }
  for (const forbidden of ['tap-probe.js', 'review-smoke.js', 'test_session=local']) {
    assert.equal(clientJs.includes(forbidden), false, `Client.js must not include test code: ${forbidden}`);
  }

  const rules = JSON.parse(await readFile(new URL('Rules.json', bundleRoot), 'utf8'));
  assert.ok(Array.isArray(rules) && rules.length >= 10);
  assert.ok(rules.every(rule =>
    typeof rule?.trigger?.['url-filter'] === 'string' &&
    rule.trigger['url-filter'].startsWith('^https://') &&
    rule?.action?.type === 'block'
  ), 'Rules.json may only contain HTTPS block rules');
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
