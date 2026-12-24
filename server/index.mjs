// Serves Folio, and beside it a small read-only window on a Zotero library (zotero.mjs):
//
//   GET /zotero/library      its collections and PDFs, with their titles and authors
//   GET /zotero/file/<key>   one PDF
//
// No sign-in of its own: whoever reaches this can read the library. Keep it behind a proxy that asks who is there.

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { Zotero } from './zotero.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// (only the app itself: not the server, nor what else lies in a working copy)
const PUBLIC = /^(index\.html|sw\.js|manifest\.webmanifest|(assets|css|fonts|icons|js|vendor)\/.+)$/;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.md': 'text/plain; charset=utf-8',
};

const env = process.env;
const zotero = env.ZOTERO_API_KEY
  ? new Zotero({
      key: env.ZOTERO_API_KEY.trim(),
      group: env.ZOTERO_GROUP_ID,
      api: env.ZOTERO_API_URL || undefined,
      webdav: { url: env.ZOTERO_WEBDAV_URL, user: env.ZOTERO_WEBDAV_USER, password: env.ZOTERO_WEBDAV_PASSWORD },
      storage: env.ZOTERO_STORAGE_DIR,
    })
  : null;

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function fromZotero(path, res) {
  if (!zotero) return json(res, 404, { error: 'Zotero is not set up' });
  if (path === 'library') return json(res, 200, await zotero.library());
  const key = /^file\/(\w+)$/.exec(path);
  if (!key) return json(res, 404, { error: 'Not found' });
  const { stream, size } = await zotero.file(key[1]);
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', ...(size ? { 'Content-Length': size } : {}) });
  await pipeline(stream, res);
}

async function fromApp(path, req, res) {
  const name = normalize(path || 'index.html').split(sep).join('/');
  const file = join(ROOT, name);
  const s = PUBLIC.test(name) ? await stat(file).catch(() => null) : null;
  if (!s || !s.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const etag = `"${s.size.toString(36)}-${Math.floor(s.mtimeMs).toString(36)}"`;
  // (asked after every time: the app keeps its own copy, and has to see when there is a new version)
  const head = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, head);
    return res.end();
  }
  res.writeHead(200, { ...head, 'Content-Type': TYPES[extname(name)] || 'application/octet-stream', 'Content-Length': s.size });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file), res);
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Read only' });
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://folio').pathname).slice(1);
    } catch {
      return json(res, 400, { error: 'Bad address' });
    }
    if (path === 'healthz') return json(res, 200, { ok: true, zotero: !!zotero });
    if (path.startsWith('zotero/')) await fromZotero(path.slice(7), res);
    else await fromApp(path, req, res);
  } catch (err) {
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error(new Date().toISOString(), req.url, err.message);
    if (res.headersSent) res.destroy();
    else json(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong' });
  }
});

const port = parseInt(env.PORT || '8080', 10);
server.listen(port, () => console.log(`Folio on :${port}, Zotero ${zotero ? 'connected' : 'not set up'}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => (server.close(() => process.exit(0)), server.closeAllConnections()));
