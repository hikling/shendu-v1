// Verify the deployed image serves actual built JS/CSS, not just a healthy API.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const base = new URL(process.argv[2] || 'http://127.0.0.1:3000');
async function resource(path, mime) {
  const url = new URL(path, base);
  assert.equal(url.origin, base.origin, 'UI assets must be served locally');
  const response = await fetch(url);
  assert.equal(response.status, 200, `${url.pathname} is missing`);
  assert.match(response.headers.get('content-type') || '', mime, `${url.pathname} has the wrong content type`);
  const body = await response.text();
  assert.ok(body.length > 0, `${url.pathname} is empty`);
  return body;
}
const health = await resource('/healthz', /application\/json/);
assert.equal(JSON.parse(health).ok, true);
const html = await resource('/', /text\/html/);
const styles = [...html.matchAll(/<link\b[^>]*href="([^"]+\.css(?:\?[^"]*)?)"/g)].map(match => match[1]);
const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+\.js(?:\?[^"]*)?)"/g)].map(match => match[1]);
assert.ok(styles.some(path => path.startsWith('/ui/')), 'HTML must load the built component styles');
assert.ok(scripts.length, 'HTML must load the app module');
for (const path of styles) await resource(path, /text\/css/);
let bridgeFound = false;
for (const path of scripts) {
  let script = await resource(path, /javascript/);
  if (path.startsWith('/desktop.js')) {
    const app = script.match(/from\s*['"](\.\/app\.js(?:\?[^'"]*)?)['"]/);
    assert.ok(app, 'Desktop entry must load the shared client');
    script = await resource(new URL(app[1], new URL(path, base)).href, /javascript/);
  }
  for (const match of script.matchAll(/from\s*['"]([^'"]*\/ui\/[^'"]+\.js(?:\?[^'"]*)?)['"]/g)) {
    const bridge=await resource(new URL(match[1], new URL(path, base)).href, /javascript/);
    assert.match(bridge,/\bdateMarkLunar\b/,'The local component bundle must include lunar date conversion');
    assert.match(bridge,/\bshowDateMarksCalendar\b/,'The local component bundle must include the date marks calendar');
    bridgeFound = true;
  }
}
assert.ok(bridgeFound, 'App must import the built component runtime');
for(const path of ['/browser-navigation.js','/finance-domain.js','/finance-ui.js','/finance-receipt-matching.js','/receipt-client.js','/daily-flow.js','/date-marks-ui.js','/date-marks-domain.js','/opening-reminder.js'])await resource(path,/javascript/);
assert.match(await resource('/date-marks',/text\/html/),/<div id="app"><\/div>/);
const calendarArt=await fetch(new URL('/assets/date-marks/calendar.webp',base),{method:'HEAD'});
assert.equal(calendarArt.status,200,'Date marks header art is missing');
assert.match(calendarArt.headers.get('content-type')||'',/image\/webp/);
const ocr=JSON.parse(await resource('/ocr/manifest.json',/json|octet-stream/));
assert.ok(ocr.files.some(file=>file.path==='worker.min.js'),'Local OCR worker must be packaged');
assert.ok(ocr.files.some(file=>file.path==='lang/chi_sim.traineddata.gz'),'Local Chinese OCR data must be packaged');
assert.ok(ocr.files.some(file=>file.path.endsWith('.wasm')),'Local OCR WASM must be packaged');
for(const file of ocr.files){
  const response=await fetch(new URL('/ocr/'+file.path,base),{method:'HEAD'});
  assert.equal(response.status,200,`Local OCR asset missing: ${file.path}`);
  assert.equal(Number(response.headers.get('content-length')),file.bytes,`Local OCR asset size differs: ${file.path}`);
}
const iphoneManifestRes=await fetch(new URL('/iphone-client/manifest.json',base));
assert.equal(iphoneManifestRes.status,200,'iPhone client manifest must be served');
assert.match(iphoneManifestRes.headers.get('cache-control')||'',/no-cache/,'iPhone client manifest must not be cached stale');
const iphoneManifest=await iphoneManifestRes.json();
assert.equal(iphoneManifest.schema,1);
assert.match(iphoneManifest.bundleSha256,/^[0-9a-f]{64}$/);
for(const name of ['Client.js','Fluid.js','GlassChrome.js','Rules.json','Viewport.js']){
  const spec=iphoneManifest.files?.[name];
  assert.ok(spec,`Missing ${name} in iPhone client manifest`);
  const res=await fetch(new URL(`/iphone-client/${name}?v=${iphoneManifest.bundleSha256}`,base));
  assert.equal(res.status,200,`Missing /iphone-client/${name}`);
  const bytes=Buffer.from(await res.arrayBuffer());
  assert.equal(bytes.byteLength,spec.bytes,`iPhone client asset size differs: ${name}`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),spec.sha256,`iPhone client asset hash differs: ${name}`);
}
const iphoneVersionRes=await fetch(new URL('/iphone-client/version.json',base));
assert.equal(iphoneVersionRes.status,200,'iPhone client v2 version.json must be served');
assert.match(iphoneVersionRes.headers.get('cache-control')||'',/no-cache/,'iPhone client version.json must not be cached stale');
const iphoneVersion=await iphoneVersionRes.json();
assert.equal(iphoneVersion.schema,2);
assert.ok(iphoneVersion.assetCount>=120,'iPhone offline pack must include all built-in illustrations');
const iphonePackRes=await fetch(new URL(`/iphone-client/${iphoneVersion.packFile}?v=${iphoneVersion.packSha256}`,base));
assert.equal(iphonePackRes.status,200,'iPhone offline bundle.pack must be served');
assert.equal(Number(iphonePackRes.headers.get('content-length')),iphoneVersion.packBytes,'iPhone bundle.pack Content-Length must match version.json');
const packBytes=Buffer.from(await iphonePackRes.arrayBuffer());
assert.equal(packBytes.byteLength,iphoneVersion.packBytes,'iPhone bundle.pack byte length must match');
assert.equal(createHash('sha256').update(packBytes).digest('hex'),iphoneVersion.packSha256,'iPhone bundle.pack sha256 must match');
console.log('Health, HTML, browser navigation, date marks, finance modules, local shadcn resources, iPhone OTA bundle and packaged OCR assets passed.');
