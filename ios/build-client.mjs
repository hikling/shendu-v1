// Compile the shared journal and the iPhone-only presentation into a single
// first-party WKUserScript. Nothing generated here belongs to the web server.
import {readFile, writeFile, mkdir, copyFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const site = join(here, '../shendu/public');
const out = join(here, 'build/Client');
const require = createRequire(new URL('../shendu/package.json', import.meta.url));
const {rolldown} = await import(pathToFileURL(require.resolve('rolldown')));
const read = async file => (await readFile(file, 'utf8')).replaceAll('\r\n', '\n');
await mkdir(out, {recursive:true});

const app = await rolldown({
  input: join(here, 'Web/entry.js'),
  // The deployment retains the local, on-demand OCR engine and models.
  external: ['/ocr/tesseract.esm.min.js'],
  plugins: [{
    name: 'shared-client-module-identity',
    resolveId(id, parent) {
      if (parent && id.startsWith('.') && id.includes('?v=')) {
        const file = resolve(dirname(parent), id.split('?')[0]);
        if (file === join(site, 'browser-navigation.js')) return join(here, 'Web/client-navigation.js');
        if (file === join(site, 'ui/shadcn.js')) return join(here, 'Web/client-ui.js');
        return file;
      }
    }
  }]
});
const {output} = await app.generate({format:'iife', codeSplitting:false, minify:true});
await app.close();
if (output.length !== 1 || output[0].type !== 'chunk') throw Error('Expected a single client script');

const html = await read(join(site, 'index.html'));
const shared = Array.from(html.matchAll(/<link rel="stylesheet" href="\/([^"?]+\.css)/g), m => m[1])
  .filter(path => !path.startsWith('assets/fonts/'));
if (!shared.includes('ui/shadcn.css') || !shared.includes('styles.css')) throw Error('Missing shared styles');
const own = ['compact.css', 'mobile-ui.css', 'phone-reviews.css', 'phone-pages.css', 'phone-finance.css', 'phone-palettes.css', 'appearance.css', 'card-glass.css', 'native-glass.css', 'phone-fields.css', 'category-picker.css'];
const sheets = await Promise.all([
  ...shared.map(f => read(join(site, f))),
  ...own.map(f => read(join(here, 'Web', f)))
]);
const mist = Buffer.from(await read(join(here, 'Web/mist.svg'))).toString('base64');
const mountain = (await readFile(join(here, 'Shendu/Assets.xcassets/Seal.imageset/Seal.png'))).toString('base64');
const css = sheets.join('\n')
  .replaceAll('/assets/phone/mist.svg', 'data:image/svg+xml;base64,' + mist)
  .replaceAll('/iphone/mountain.png', 'data:image/png;base64,' + mountain);
if (!css.includes(mist) || !css.includes(mountain)) throw Error('Missing bundled artwork');

// Keep the actual trusted HTTPS document, first-party API, session, fonts,
// illustrations and downloads. Exclude just the current and previous entry
// assets before navigation so the website cannot bind a second set of controls.
const blocked = new Set(['app.js', 'desktop.js', 'glass-motion.js', ...shared, ...own.filter(name => /^(mobile-|phone-)/.test(name))]);
const rules = [...blocked].map(file => ({
  trigger: {'url-filter': '^https://[^/]+/' + file.replaceAll('.', '[.]') + '([?].*)?$'},
  action: {type: 'block'}
}));
const client = `(() => {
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
})();\n`;
await Promise.all([
  writeFile(join(out, 'Client.js'), client),
  writeFile(join(out, 'Rules.json'), JSON.stringify(rules)),
  copyFile(join(here, 'Shendu/Viewport.js'), join(out, 'Viewport.js')),
  copyFile(join(here, 'Shendu/GlassChrome.js'), join(out, 'GlassChrome.js')),
  copyFile(join(site, 'ui/licenses.txt'), join(out, 'licenses.txt'))
]);
console.log('Bundled the iPhone client and', sheets.length, 'stylesheets.');
