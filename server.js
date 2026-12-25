import http from 'node:http';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { searchCatalog } from './catalog.js';
import { makeEpub } from './epub.js';
import { decodeURIComponentSafe, escapeHtml, parsePage, parsePdf } from './extract.js';
import { allLists, changeList, chooseLists, createList, db, findByUrl, getDoc, inflate, META, pdfPath, remove, save, transaction, UserError } from './store.js';

const ROOT = import.meta.dirname;
const PORT = Number(process.env.PORT ?? 4848);
const HOST = process.env.HOST ?? '127.0.0.1';
const MAX_BYTES = 200 * 1024 * 1024;
const LOCAL = 'Mes PDF';

const isPdf = buffer => buffer.subarray(0, 1024).includes('%PDF-');
function names(value) {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string')) throw new UserError('Liste de noms invalide.');
  return [...new Set(value.map(v => v.trim()).filter(Boolean))];
}

async function readAll(stream) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new UserError('Fichier trop lourd (200 Mo maximum).', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function webUrl(value) {
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol)) throw new UserError('Adresse invalide : elle doit commencer par https://');
  url.hash = '';
  return url.href;
}

// These archives are run by volunteers: at most one request per second to each.
const nextSlot = new Map();
async function download(address) {
  const url = webUrl(address);
  const { host } = new URL(url);
  const at = Math.max(Date.now(), nextSlot.get(host) ?? 0);
  nextSlot.set(host, at + 1000);
  await sleep(Math.max(0, at - Date.now()));
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Roneo/1.0)' }, signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new UserError(`${host} ne répond pas. Vérifiez l’adresse et la connexion.`, 502);
  }
  if (!res.ok) throw new UserError(`${host} a répondu ${res.status} pour cette page.`, 502);
  const buffer = await readAll(res.body ?? []);
  return { url: webUrl(res.url), buffer, type: res.headers.get('content-type') ?? 'text/html' };
}

async function readPdf(buffer) {
  try {
    return await parsePdf(buffer);
  } catch (e) {
    throw new UserError(e.name === 'PasswordException' ? 'Ce PDF est protégé par un mot de passe.' : 'Ce PDF est illisible ou endommagé.');
  }
}

const sourceOf = url => new URL(url).hostname.replace(/^(www|files)\./, '');
const fileTitle = name => name.split('/').at(-1).replace(/\.pdf$/i, '').replace(/[_+]+/g, ' ').trim() || 'Sans titre';

async function inspect({ url }) {
  const page = await download(url);
  const known = findByUrl(page.url)?.id;
  if (isPdf(page.buffer)) {
    return { url: page.url, title: fileTitle(decodeURIComponentSafe(new URL(page.url).pathname)), authors: [], tags: [], words: 0, pdf: true, known, links: [] };
  }
  const { html, text, pdfUrl, ...meta } = parsePage(page.buffer, page.type, page.url);
  const urls = new Set(db.prepare('SELECT url FROM doc WHERE url IS NOT NULL').all().map(r => r.url));
  meta.links = meta.links.map(l => ({ ...l, known: urls.has(l.url) }));
  return { ...meta, url: page.url, words: text ? text.split(/\s+/).length : 0, pdf: Boolean(pdfUrl), known };
}

async function importUrl({ url, parts = [], title, authors, tags }) {
  const existing = findByUrl(webUrl(url));
  if (existing) return { ...existing, existed: true };
  if (!Array.isArray(parts)) throw new UserError('Liste de chapitres invalide.');
  const given = { ...(title?.trim() && { title: title.trim() }), ...(authors?.length && { authors: names(authors) }) };
  const extraTags = names(tags ?? []);

  const page = await download(url);
  const moved = findByUrl(page.url);
  if (moved) return { ...moved, existed: true };
  const base = { url: page.url, source: sourceOf(page.url) };

  if (isPdf(page.buffer)) {
    const pdf = await readPdf(page.buffer);
    return save({ ...base, ...pdf, title: pdf.title || fileTitle(decodeURIComponentSafe(new URL(page.url).pathname)), ...given, tags: extraTags }, page.buffer);
  }

  const doc = { ...parsePage(page.buffer, page.type, page.url), ...base, ...given };
  doc.tags = names([...doc.tags, ...extraTags]);

  if (parts.length) {
    const chapters = [];
    for (const [i, part] of parts.entries()) {
      const p = await download(part.url);
      if (isPdf(p.buffer)) throw new UserError(`« ${part.title} » est un PDF : il ne peut pas être réuni avec des pages web.`);
      chapters.push({ title: part.title, ...(({ html, text }) => ({ html, text }))(parsePage(p.buffer, p.type, p.url, `c${i}-`)) });
    }
    doc.html = chapters.map(c => `<h2>${escapeHtml(String(c.title))}</h2>\n${c.html}`).join('\n');
    doc.text = chapters.map(c => `${c.title} ${c.text}`).join(' ');
    return save(doc);
  }

  // libcom often publishes a short presentation with the actual text attached as a PDF.
  if (doc.pdfUrl && doc.text.length < 3000) {
    const { buffer } = await download(doc.pdfUrl);
    if (isPdf(buffer)) {
      const pdf = await readPdf(buffer);
      return save({ ...doc, html: `${doc.html}<hr>${pdf.html}`, text: `${doc.text} ${pdf.text}` }, buffer);
    }
  }
  if (!doc.text) throw new UserError('Aucun texte trouvé sur cette page.');
  return save(doc);
}

async function upload(req, params) {
  const buffer = await readAll(req);
  if (!isPdf(buffer)) throw new UserError('Ce fichier n’est pas un PDF.');
  const pdf = await readPdf(buffer);
  return save({ source: LOCAL, ...pdf, title: pdf.title || fileTitle(params.get('name') ?? ''), tags: [] }, buffer);
}

const ftsQuery = q => (q.match(/[\p{L}\p{N}]+/gu) ?? []).map(t => `"${t}"*`).join(' ');

function search(q) {
  const query = ftsQuery(q);
  return query ? db.prepare('SELECT rowid AS id FROM fts WHERE fts MATCH ? ORDER BY rank').all(query).map(r => r.id) : [];
}

/** Best passage of each text, found words between \x01 and \x02. Texts found by title or author only are left out. */
function excerpts(q, ids) {
  const query = ftsQuery(q);
  if (!query) return [];
  return db.prepare(`SELECT rowid AS id, snippet(fts, 2, char(1), char(2), '…', 40) AS text FROM fts
    WHERE fts MATCH ? AND rowid IN (SELECT value FROM json_each(?))`).all(query, JSON.stringify(ids)).filter(e => e.text.includes('\x01'));
}

const NOTE = 'SELECT note.*, doc.title, doc.authors, doc.source, doc.url FROM note JOIN doc ON doc.id = note.doc';
const inflateNote = row => ({ ...row, authors: JSON.parse(row.authors) });
const allNotes = doc => (doc
  ? db.prepare(`${NOTE} WHERE note.doc = ? ORDER BY note.start, note.id`).all(doc)
  : db.prepare(`${NOTE} ORDER BY note.doc DESC, note.start, note.id`).all()).map(inflateNote);
function getNote(id) {
  const row = db.prepare(`${NOTE} WHERE note.id = ?`).get(id);
  if (!row) throw new UserError('Cette note n’existe plus.', 404);
  return inflateNote(row);
}
function noteBody(value) {
  if (typeof value !== 'string') throw new UserError('Note invalide.');
  return value.trim();
}

function createNote({ doc, start, end, quote, body = '' }) {
  if (![doc, start, end].every(Number.isSafeInteger) || start < 0 || end <= start || typeof quote !== 'string' || !quote.trim()) throw new UserError('Passage invalide.');
  getDoc(doc);
  const { lastInsertRowid } = db.prepare('INSERT INTO note (doc, start, end, quote, body) VALUES (?,?,?,?,?)').run(doc, start, end, quote.trim(), noteBody(body));
  return getNote(lastInsertRowid);
}

function epub(params) {
  const list = params.get('list');
  if (list === null) {
    const doc = getDoc(Number(params.get('doc')), `${META}, html`);
    if (!doc.words) throw new UserError('Ce PDF ne contient que des pages scannées : il n’y a pas de texte à exporter.');
    return makeEpub({ id: doc.url ?? `urn:roneo:texte:${doc.id}`, title: doc.title, docs: [doc] });
  }
  const docs = db.prepare(`SELECT ${META}, html FROM doc WHERE EXISTS (SELECT 1 FROM json_each(doc.lists) WHERE value = ?) ORDER BY id`).all(list).map(inflate);
  if (!docs.length) throw new UserError(`La liste « ${list} » est vide.`);
  return makeEpub({ id: `urn:roneo:liste:${encodeURIComponent(list)}`, title: list, docs });
}

function position(value, valid) {
  if (value !== null && !(valid(value) && value >= 0)) throw new UserError('Marque-page invalide.');
  return value;
}

/** Only the fields present in body change. */
function update(id, body) {
  const before = getDoc(id);
  const doc = { ...before, ...body };
  const title = typeof doc.title === 'string' && doc.title.trim();
  if (!title) throw new UserError('Le titre est obligatoire.');
  const authors = names(doc.authors), tags = names(doc.tags), lists = chooseLists(before.lists, names(doc.lists));
  db.prepare('UPDATE doc SET title = ?, authors = ?, tags = ?, lists = ?, mark = ?, page = ? WHERE id = ?')
    .run(title, JSON.stringify(authors), JSON.stringify(tags), JSON.stringify(lists), position(doc.mark, Number.isFinite), position(doc.page, Number.isSafeInteger), id);
  if ('title' in body || 'authors' in body) db.prepare('UPDATE fts SET title = ?, authors = ? WHERE rowid = ?').run(title, authors.join(', '), id);
  return getDoc(id);
}

/** Adds or removes lists and tags on many texts at once: all of them change, or none. */
function bulk({ ids, addLists = [], removeLists = [], addTags = [], removeTags = [] }) {
  if (!Array.isArray(ids) || !ids.every(Number.isSafeInteger)) throw new UserError('Sélection invalide.');
  const edit = (current, add, drop) => [...current.filter(v => !names(drop).includes(v)), ...names(add)];
  transaction(() => {
    for (const id of ids) {
      const doc = getDoc(id);
      update(id, { lists: edit(doc.lists, addLists, removeLists), tags: edit(doc.tags, addTags, removeTags) });
    }
  });
  return { changed: ids.length };
}

function listName(value) {
  const name = typeof value === 'string' && value.trim();
  if (!name) throw new UserError('Donnez un nom à la liste.');
  return name;
}

async function readJson(req) {
  try {
    const body = JSON.parse(await readAll(req));
    if (body && typeof body === 'object') return body;
  } catch (e) {
    if (e instanceof UserError) throw e;
  }
  throw new UserError('Requête invalide.');
}

async function api(req, url) {
  const [, , resource, rawId] = url.pathname.split('/');
  const id = Number(rawId);
  const list = resource === 'lists' && rawId ? decodeURIComponentSafe(rawId) : null;
  switch (`${req.method} ${resource}${rawId ? '/:id' : ''}`) {
    case 'GET docs': return db.prepare(`SELECT ${META} FROM doc ORDER BY id DESC`).all().map(inflate);
    case 'GET docs/:id': return getDoc(id, `${META}, html`);
    case 'PATCH docs/:id': return update(id, await readJson(req));
    case 'DELETE docs/:id':
      getDoc(id);
      remove(id);
      await rm(pdfPath(id), { force: true });
      return {};
    case 'GET lists': return allLists();
    case 'POST lists': createList(listName((await readJson(req)).name)); return allLists();
    case 'PATCH lists/:id': changeList(list, listName((await readJson(req)).name)); return allLists();
    case 'DELETE lists/:id': changeList(list); return allLists();
    case 'POST bulk': return bulk(await readJson(req));
    case 'GET search': return search(url.searchParams.get('q') ?? '');
    case 'GET excerpts': return excerpts(url.searchParams.get('q') ?? '', (url.searchParams.get('ids') ?? '').split(',').map(Number));
    case 'GET notes': return allNotes(Number(url.searchParams.get('doc')));
    case 'POST notes': return createNote(await readJson(req));
    case 'PATCH notes/:id': {
      const { body } = await readJson(req);
      getNote(id);
      db.prepare('UPDATE note SET body = ? WHERE id = ?').run(noteBody(body), id);
      return getNote(id);
    }
    case 'DELETE notes/:id': db.prepare('DELETE FROM note WHERE id = ?').run(id); return {};
    case 'GET epub': return epub(url.searchParams);
    case 'GET catalog': {
      const kind = url.searchParams.get('kind');
      if (!['author', 'theme'].includes(kind)) throw new UserError('Recherche invalide.');
      return searchCatalog(kind, url.searchParams.get('q') ?? '', download);
    }
    case 'POST inspect': return inspect(await readJson(req));
    case 'POST import': return importUrl(await readJson(req));
    case 'POST pdf': return upload(req, url.searchParams);
    default: throw new UserError('Introuvable.', 404);
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.woff': 'font/woff', '.svg': 'image/svg+xml', '.pdf': 'application/pdf' };

function sendFile(res, file) {
  const stream = createReadStream(file);
  stream.on('open', () => {
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    stream.pipe(res);
  });
  stream.on('error', () => res.writeHead(404).end());
}

function sendStatic(res, pathname) {
  const pdf = pathname.match(/^\/pdf\/(\d+)$/);
  if (pdf) return sendFile(res, pdfPath(pdf[1]));
  const font = pathname.match(/^\/fonts(\/@fontsource(?:-variable)?\/.+)$/);
  const base = path.join(ROOT, font ? 'node_modules' : 'public');
  const file = path.join(base, font ? font[1] : pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(base + path.sep)) return res.writeHead(404).end();
  sendFile(res, file);
}

export const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    // There is no login, so refuse other websites (CSRF) and foreign host names (DNS rebinding).
    const { host, origin } = req.headers;
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host ?? '') || (origin && origin !== `http://${host}`)) throw new UserError('Accès refusé.', 403);
    const url = new URL(req.url, `http://${host}`);
    if (!url.pathname.startsWith('/api/')) return sendStatic(res, decodeURIComponentSafe(url.pathname));
    const result = await api(req, url);
    if (Buffer.isBuffer(result)) return res.writeHead(200, { 'Content-Type': 'application/epub+zip' }).end(result);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    if (res.headersSent) return res.destroy();
    res.writeHead(e.status ?? 500, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: e instanceof UserError ? e.message : 'Erreur interne : voir le terminal du serveur.' }));
  }
});

server.listen(PORT, HOST, () => console.log(`Ronéo : http://localhost:${server.address().port}`));
