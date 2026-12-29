// Folio behind a sign-in, as Caddy does it, for the test of the Mac app; and the books it opens.
//   node mac/Tests/server.mjs <folder to work in>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts } from '../../vendor/pdf-lib/pdf-lib.esm.min.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = process.argv[2];
for (const d of ['nas', 'data', 'files']) mkdirSync(`${dir}/${d}`, { recursive: true });
copyFileSync(`${root}tests/books/klein-old.mobi`, `${dir}/files/klein-old.mobi`);

const make = async (title, pages) => {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setAuthor('Folio');
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  for (let p = 1; p <= pages; p++) {
    const page = doc.addPage([420, 595]);
    page.drawText(p === 1 ? title : `Bladzijde ${p}`, { x: 50, y: 500, size: p === 1 ? 30 : 18, font });
    if (p > 1) for (let i = 0; i < 24; i++) page.drawText('Een regel tekst om te lezen, te zoeken en te markeren.', { x: 50, y: 460 - i * 16, size: 11, font });
  }
  return doc.save();
};
writeFileSync(`${dir}/files/Proefboek.pdf`, await make('Proefboek', 24));
writeFileSync(`${dir}/files/Tweede.pdf`, await make('Tweede boek', 12));
for (const n of ['Een', 'Twee', 'Drie', 'Vier', 'Vijf']) writeFileSync(`${dir}/nas/${n}.pdf`, await make(`Boek ${n}`, 10 + n.length * 20));

const folio = spawn(process.execPath, [`${root}server/index.mjs`], { env: { ...process.env, PORT: '8098', BOOKS_DIR: `${dir}/nas`, CACHE_DIR: `${dir}/data`, NOTES_DIR: `${dir}/data` }, stdio: 'inherit' });
process.on('exit', () => folio.kill());
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));

const who = 'Basic ' + Buffer.from('lezer:geheim').toString('base64');
createServer((req, res) => {
  if (req.headers.authorization !== who) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="restricted"' });
    return res.end();
  }
  const on = request({ port: 8098, path: req.url, method: req.method, headers: req.headers }, (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res)));
  on.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
  req.pipe(on);
}).listen(8099, () => console.log('ready'));
