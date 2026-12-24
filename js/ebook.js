// A book without pages of its own, of either kind: an EPUB (epub.js) or a Kindle book (mobi.js). Which one it is, its first
// bytes say, not its name. Used by the app and by the server alike.

import { openEpub } from './epub.js';
import { isMobi, openMobi } from './mobi.js';

/** The names such files have. */
export const EBOOK = /\.(epub|mobi|azw3?)$/i;
/** Of one book in several kinds, the first of these is read: as printed, then the one that kept most of how it was set. */
export const KINDS = ['pdf', 'epub', 'azw3', 'azw', 'mobi'];

const TYPES = { epub: 'application/epub+zip', mobi: 'application/x-mobipocket-ebook', azw: 'application/vnd.amazon.ebook', azw3: 'application/vnd.amazon.mobi8-ebook' };
/** What a server calls a file with this name. */
export const typeOf = (name) => TYPES[(EBOOK.exec(name) || ['', ''])[1].toLowerCase()] || 'application/pdf';
export const isEbookType = (type) => /epub|mobipocket|vnd\.amazon\./i.test(type || '');

/** Open one: see openEpub. */
export async function openEbook(file) {
  const head = new Uint8Array(await file.slice(0, 68).arrayBuffer());
  return isMobi(head) ? openMobi(file) : openEpub(file);
}
