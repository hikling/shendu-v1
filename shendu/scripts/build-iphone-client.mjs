// Compile the shared journal and the iPhone-only presentation into a verified
// first-party bundle served from /iphone-client/ so the iPhone carrier app can
// pull and cache updates from the user's server without reinstalling the IPA.
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(scriptsDir, '..');
const siteDir = join(appRoot, 'public');
const iphoneDir = join(appRoot, 'iphone');
const webDir = join(iphoneDir, 'web');
const bridgeDir = join(iphoneDir, 'bridge');
const defaultOut = join(siteDir, 'iphone-client');

const require = createRequire(new URL('../package.json', import.meta.url));
const readText = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
const sha256Hex = buffer => createHash('sha256').update(buffer).digest('hex');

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
  const mountain = (await readFile(join(bridgeDir, 'Seal.png'))).toString('base64');
  const css = sheets.join('\n')
    .replaceAll('/assets/phone/mist.svg', 'data:image/svg+xml;base64,' + mist)
    .replaceAll('/iphone/mountain.png', 'data:image/png;base64,' + mountain);
  if (!css.includes(mist) || !css.includes(mountain)) throw new Error('Missing bundled artwork');

  // Keep the actual trusted HTTPS document, first-party API, session, fonts,
  // illustrations and downloads. Exclude just the current and previous entry
  // assets before navigation so the website cannot bind a second set of controls.
  const blocked = new Set(['app.js', 'desktop.js', 'glass-motion.js', ...shared, ...own.filter(name => /^(mobile-|phone-)/.test(name))]);
  const rules = [...blocked].map(file => ({
    trigger: {'url-filter': '^https://[^/]+/' + file.replaceAll('.', '[.]') + '([?].*)?$'},
    action: {type: 'block'}
  }));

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

  await mkdir(defaultOut, {recursive: true});
  await Promise.all([
    ...sortedNames.map(name => writeFile(join(defaultOut, name), tracked[name])),
    writeFile(join(defaultOut, 'licenses.txt'), licensesTxt),
    writeFile(join(defaultOut, 'manifest.json'), manifestJson)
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

  console.log('Bundled the iPhone client and', sheets.length, 'stylesheets.');
  return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildIphoneClient();
}
