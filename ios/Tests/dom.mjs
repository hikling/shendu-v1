import {createRequire} from 'node:module';

const require = createRequire(new URL('../../shendu/package.json', import.meta.url));
export const {JSDOM} = require('jsdom');
