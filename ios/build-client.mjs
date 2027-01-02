// Build both the server-hosted /iphone-client/ bundle and the IPA's embedded
// fallback Client/ folder from the single shared iPhone client source.
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildIphoneClient} from '../shendu/scripts/build-iphone-client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
await buildIphoneClient({extraClientDir: join(here, 'build/Client')});
