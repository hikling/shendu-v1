// Compile the shared journal, iPhone-only presentation and built-in mobile
// illustrations into verified first-party OTA artifacts under /iphone-client/
// so the iPhone carrier app can download everything once with a progress bar
// and launch offline from local disk without reinstalling the IPA.
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readFile, readdir, writeFile, mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptsDir, '..');
const siteDir = join(appRoot, 'public');
const iphoneDir = join(appRoot, 'iphone');
const webDir = join(iphoneDir, 'web');
const bridgeDir = join(iphoneDir, 'bridge');
const mobileAssetsDir = join(iphoneDir, 'assets');
const publicAssetsDir = join(siteDir, 'assets');
const defaultOut = join(siteDir, 'iphone-client');

const PACK_MAGIC = Buffer.from('SHENDUPK', 'ascii');
const ASSET_GROUPS = [
  'actions', 'archive', 'daily', 'date-marks', 'extended',
  'finance', 'history', 'icons', 'records', 'workspace'
];

const require = createRequire(new URL('../package.json', import.meta.url));
const readText = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
const sha256Hex = buffer => createHash('sha256').update(buffer).digest('hex');

async function walkAssetRelPaths(baseDir, prefix = '') {
  const entries = await readdir(join(baseDir, prefix), {withFileTypes: true});
  const paths = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      paths.push(...await walkAssetRelPaths(baseDir, rel));
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (ext === '.webp' || ext === '.svg') paths.push(rel);
    }
  }
  return paths;
}

async function collectMobileAssets() {
  const relPaths = [];
  for (const group of ASSET_GROUPS) {
    const found = await walkAssetRelPaths(publicAssetsDir, group);
    relPaths.push(...found);
  }
  relPaths.sort();
  const assets = [];
  for (const rel of relPaths) {
    const parts = rel.split('/');
    const overridePath = join(mobileAssetsDir, ...parts);
    const sourcePath = existsSync(overridePath) ? overridePath : join(publicAssetsDir, ...parts);
    const buffer = await readFile(sourcePath);
    const ext = extname(rel).toLowerCase();
    const mime = ext === '.svg' ? 'image/svg+xml' : 'image/webp';
    assets.push({
      path: `/assets/${rel}`,
      mime,
      bytes: buffer.byteLength,
      sha256: sha256Hex(buffer),
      buffer
    });
  }
  return assets;
}

export async function buildIphoneClient({extraClientDir = null} = {}) {
  const {rolldown} = await import(pathToFileURL(require.resolve('rolldown')));
  const app = await rolldown({
    input: join(webDir, 'entry.js'),
    // The deployment retains the local, on-demand OCR engine and models.
    external: ['/ocr/tesseract.esm.min.js'],
    plugins: [{
      name: 'shared-client-module-identity',
      resolveId(id, parent) {
        if (parent && id.startsWith('.') && id.includes('?v=')) {
          const file = resolve(dirname(parent), id.split('?')[0]);
          if (file === join(siteDir, 'browser-navigation.js')) return join(webDir, 'client-navigation.js');
          if (file === join(siteDir, 'ui/shadcn.js')) return join(webDir, 'client-ui.js');
          return file;
        }
      }
    }]
  });
  const {output} = await app.generate({format: 'iife', codeSplitting: false, minify: true});
  await app.close();
  if (output.length !== 1 || output[0].type !== 'chunk') throw new Error('Expected a single iPhone client script');

  const html = await readText(join(siteDir, 'index.html'));
  const shared = Array.from(html.matchAll(/<link rel="stylesheet" href="\/([^"?]+\.css)/g), m => m[1])
    .filter(path => !path.startsWith('assets/fonts/'));
  if (!shared.includes('ui/shadcn.css') || !shared.includes('styles.css')) throw new Error('Missing shared styles');
  const own = [
    'compact.css', 'mobile-ui.css', 'phone-reviews.css', 'phone-pages.css',
    'phone-finance.css', 'phone-palettes.css', 'appearance.css', 'card-glass.css',
    'native-glass.css', 'phone-fields.css', 'category-picker.css'
  ];
  const sheets = await Promise.all([
    ...shared.map(f => readText(join(siteDir, f))),
    ...own.map(f => readText(join(webDir, f)))
  ]);
  const mist = Buffer.from(await readText(join(webDir, 'mist.svg')), 'utf8').toString('base64');
  const arrowUpRight = Buffer.from(await readText(join(publicAssetsDir, 'icons/arrow-up-right.svg')), 'utf8').toString('base64');
  const mountain = (await readFile(join(bridgeDir, 'Seal.png'))).toString('base64');
  // Strip desktop decorative TTF @font-face declarations; iOS uses built-in system Songti & SF Pro.
  const css = sheets.join('\n')
    .replace(/@font-face\s*\{[^}]*\/assets\/fonts\/[^}]*\}\s*/g, '')
    .replaceAll('/assets/phone/mist.svg', 'data:image/svg+xml;base64,' + mist)
    .replaceAll('/assets/icons/arrow-up-right.svg', 'data:image/svg+xml;base64,' + arrowUpRight)
    .replaceAll('/iphone/mountain.png', 'data:image/png;base64,' + mountain);
  if (!css.includes(mist) || !css.includes(mountain)) throw new Error('Missing bundled artwork');

  // Exclude desktop entry scripts, external stylesheets and desktop WebFont slices
  // before navigation so iOS neither binds duplicate controls nor downloads 108 font slices.
  const blocked = new Set(['app.js', 'desktop.js', 'glass-motion.js', ...shared, ...own.filter(name => /^(mobile-|phone-)/.test(name))]);
  const rules = [
    ...[...blocked].map(file => ({
      trigger: {'url-filter': '^https://[^/]+/' + file.replaceAll('.', '[.]') + '([?].*)?$'},
      action: {type: 'block'}
    })),
    {
      trigger: {'url-filter': '^https://[^/]+/assets/fonts/.*'},
      action: {type: 'block'}
    }
  ];

  const clientJs = Buffer.from(`(() => {
  if (window !== window.top || location.protocol !== 'https:' ||
      !document.querySelector('body.sd-surface > #app') ||
      !document.getElementById('modal-root') || !document.getElementById('toast-root') ||
      document.getElementById('shendu-client')) return;
  const style = document.createElement('style');
  style.id = 'shendu-client';
  style.textContent = ${JSON.stringify(css)};
  document.head.append(style);
  ${output[0].code}
  document.documentElement.dataset.shenduClient = 'iphone';
})();\n`, 'utf8');
  const rulesJson = Buffer.from(JSON.stringify(rules), 'utf8');
  const viewportJs = await readFile(join(bridgeDir, 'Viewport.js'));
  const chromeJs = await readFile(join(bridgeDir, 'GlassChrome.js'));
  const fluidJs = await readFile(join(bridgeDir, 'Fluid.js'));
  const licensesTxt = await readFile(join(siteDir, 'ui/licenses.txt'));

  const tracked = {
    'Client.js': clientJs,
    'Fluid.js': fluidJs,
    'GlassChrome.js': chromeJs,
    'Rules.json': rulesJson,
    'Viewport.js': viewportJs
  };
  const files = {};
  const sortedNames = Object.keys(tracked).sort();
  for (const name of sortedNames) {
    const bytes = tracked[name];
    files[name] = {bytes: bytes.byteLength, sha256: sha256Hex(bytes)};
  }
  const summary = sortedNames.map(name => `${name}:${files[name].sha256}\n`).join('');
  const bundleSha256 = sha256Hex(Buffer.from(summary, 'utf8'));
  const manifest = {schema: 1, bundleSha256, files};
  const manifestJson = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // Build v2 single-stream binary offline pack (scripts + all mobile illustrations).
  const mobileAssets = await collectMobileAssets();
  const payloadChunks = [];
  let offset = 0;
  const scriptEntries = [];
  for (const name of sortedNames) {
    const buf = tracked[name];
    scriptEntries.push({name, offset, bytes: buf.byteLength, sha256: files[name].sha256});
    payloadChunks.push(buf);
    offset += buf.byteLength;
  }
  const assetEntries = [];
  for (const item of mobileAssets) {
    assetEntries.push({path: item.path, mime: item.mime, offset, bytes: item.bytes, sha256: item.sha256});
    payloadChunks.push(item.buffer);
    offset += item.bytes;
  }
  const packSummary = [
    ...scriptEntries.map(s => `script:${s.name}:${s.sha256}\n`),
    ...assetEntries.map(a => `asset:${a.path}:${a.sha256}\n`)
  ].join('');
  const packBundleSha256 = sha256Hex(Buffer.from(packSummary, 'utf8'));
  const headerBytes = Buffer.from(JSON.stringify({
    schema: 2,
    bundleSha256: packBundleSha256,
    payloadBytes: offset,
    scripts: scriptEntries,
    assets: assetEntries
  }), 'utf8');
  const headerLen = Buffer.alloc(4);
  headerLen.writeUInt32BE(headerBytes.byteLength, 0);
  const packBuffer = Buffer.concat([PACK_MAGIC, headerLen, headerBytes, ...payloadChunks]);
  const packSha256 = sha256Hex(packBuffer);
  const versionInfo = {
    schema: 2,
    bundleSha256: packBundleSha256,
    packFile: 'bundle.pack',
    packBytes: packBuffer.byteLength,
    packSha256,
    scriptCount: scriptEntries.length,
    assetCount: assetEntries.length
  };
  const versionJson = Buffer.from(JSON.stringify(versionInfo, null, 2) + '\n', 'utf8');

  await mkdir(defaultOut, {recursive: true});
  await Promise.all([
    ...sortedNames.map(name => writeFile(join(defaultOut, name), tracked[name])),
    writeFile(join(defaultOut, 'licenses.txt'), licensesTxt),
    writeFile(join(defaultOut, 'manifest.json'), manifestJson),
    writeFile(join(defaultOut, 'version.json'), versionJson),
    writeFile(join(defaultOut, 'bundle.pack'), packBuffer)
  ]);

  if (extraClientDir) {
    await mkdir(extraClientDir, {recursive: true});
    await Promise.all([
      writeFile(join(extraClientDir, 'Client.js'), clientJs),
      writeFile(join(extraClientDir, 'Rules.json'), rulesJson),
      writeFile(join(extraClientDir, 'Viewport.js'), viewportJs),
      writeFile(join(extraClientDir, 'GlassChrome.js'), chromeJs),
      writeFile(join(extraClientDir, 'licenses.txt'), licensesTxt)
    ]);
  }

  console.log(
    `Bundled iPhone client (${sheets.length} stylesheets, ${assetEntries.length} offline assets, ${(packBuffer.byteLength / 1048576).toFixed(2)} MiB pack).`
  );
  return versionInfo;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildIphoneClient();
}
