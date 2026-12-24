// Brings sw.js up to date with the files: run it after changing anything the app loads.
//   node tools/build-sw.mjs
// New scripts are added to what is kept for offline use; VERSION follows from the contents, so that open copies notice.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const sw = readFileSync(root + 'sw.js', 'utf8');
const list = JSON.parse(/^const FILES = (\[.*\]);$/m.exec(sw)[1]);
const kept = list.filter((f) => f === './' || existsSync(root + f));
const scripts = readdirSync(root + 'js').filter((f) => f.endsWith('.js')).sort().map((f) => `js/${f}`);
const at = kept.findIndex((f) => f.startsWith('js/'));
const files = [...new Set([...kept.slice(0, at), ...scripts, ...kept.slice(at)])];

const plain = sw.replace(/^const VERSION = .*$/m, '').replace(/^const FILES = .*$/m, '');
const hash = createHash('sha256').update(plain);
for (const f of files) if (f !== './') hash.update(f).update(readFileSync(root + f));
const version = hash.digest('hex').slice(0, 12);
writeFileSync(
  root + 'sw.js',
  sw.replace(/^const VERSION = .*$/m, `const VERSION = '${version}';`).replace(/^const FILES = .*$/m, () => `const FILES = ${JSON.stringify(files)};`),
);
console.log(`sw.js: ${files.length} files, version ${version}`);
