import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = dir;
process.env.PORT = '0';
const { server } = await import('../server.js');
const { db } = await import('../store.js');
if (!server.listening) await once(server, 'listening');
const base = `http://localhost:${server.address().port}`;

// The archives are replaced by these pages. One host per page: requests to the same host are a second apart.
const web = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (url.startsWith(base)) return realFetch(url, options);
  if (!web.has(url)) throw new TypeError('fetch failed');
  const { body, status = 200, type = 'text/html; charset=utf-8', finalUrl = url } = web.get(url);
  return Object.defineProperty(new Response(body, { status, headers: { 'Content-Type': type } }), 'url', { value: finalUrl });
};
after(() => {
  globalThis.fetch = realFetch;
  server.closeAllConnections();
  server.close();
  db.close();
  rmSync(dir, { recursive: true });
});

const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 43>>stream
BT /F 12 Tf 20 200 Td (Bonjour camarade) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`);
const pdf = { body: PDF, type: 'application/pdf' };
const page = (title, body) => ({ body: `<html lang="fr"><title>${title}</title><body><article>${body}</article></body></html>` });
const post = async (what, body) => {
  const res = await fetch(`${base}/api/${what}`, { method: 'POST', body: JSON.stringify(body) });
  return [res.status, await res.json()];
};
const get = async what => (await fetch(`${base}/api/${what}`)).json();

test('online PDF: file names encoded in UTF-8 or Latin-1', async () => {
  for (const [url, title] of [['https://utf.example/th%C3%A9orie.pdf', 'théorie'], ['https://latin.example/th%E9orie_1.pdf', 'théorie 1']]) {
    web.set(url, pdf);
    const [status, doc] = await post('import', { url });
    assert.deepEqual([status, doc.title, doc.pdf], [200, title, 1]);
  }
  web.set('https://apercu.example/%E9t%E9.pdf', pdf);
  const [status, seen] = await post('inspect', { url: 'https://apercu.example/%E9t%E9.pdf' });
  assert.deepEqual([status, seen.title, seen.pdf], [200, 'été', true]);
});

test('chapters: merged in order, footnotes kept apart, extra tags and given title', async () => {
  web.set('https://livre.example/', page('Sommaire', '<p>Présentation du livre.</p>'));
  web.set('https://un.example/', page('Un', '<p>Premier chapitre <a href="#n1">1</a></p><p id="n1">Note une.</p>'));
  web.set('https://deux.example/', page('Deux', '<p>Second chapitre <a href="#n1">1</a></p><p id="n1">Note deux.</p>'));
  const [status, doc] = await post('import', {
    url: 'https://livre.example/', title: 'Le livre', authors: ['Zoé'], tags: ['lot'],
    parts: [{ url: 'https://un.example/', title: 'I & II' }, { url: 'https://deux.example/', title: 'III' }],
  });
  assert.deepEqual([status, doc.title, doc.authors, doc.tags, doc.source], [200, 'Le livre', ['Zoé'], ['lot'], 'livre.example']);
  const { html } = await get(`docs/${doc.id}`);
  assert.match(html, /<h2>I &amp; II<\/h2>[^]*Premier[^]*<h2>III<\/h2>[^]*Second/);
  assert.match(html, /href="#c0-n1"[^]*id="c0-n1"[^]*href="#c1-n1"[^]*id="c1-n1"/);
  assert.doesNotMatch(html, /Présentation/);
  assert.deepEqual(await get('search?q=second'), [doc.id]);
});

test('chapters: a PDF is refused and nothing is saved', async () => {
  web.set('https://mixte.example/', page('Mixte', '<p>Texte.</p>'));
  web.set('https://annexe.example/a.pdf', pdf);
  const before = (await get('docs')).length;
  const [status, { error }] = await post('import', { url: 'https://mixte.example/', parts: [{ url: 'https://annexe.example/a.pdf', title: 'Annexe' }] });
  assert.equal(status, 400);
  assert.match(error, /Annexe.*PDF/);
  assert.equal((await get('docs')).length, before);
});

test('libcom: short presentation completed by the attached PDF', async () => {
  web.set('https://libcom.org/article/tract', { body: `<main><h1 class="page-title">Tract</h1><div class="node--view-mode-full">
    <div class="field--name-field-body"><p>Présentation.</p></div>
    <div class="field--name-field-files"><a href="https://files.libcom.org/tract.pdf">PDF</a></div></div></main>` });
  web.set('https://files.libcom.org/tract.pdf', pdf);
  const [, doc] = await post('import', { url: 'https://libcom.org/article/tract' });
  assert.deepEqual([doc.title, doc.pdf], ['Tract', 1]);
  assert.match((await get(`docs/${doc.id}`)).html, /Présentation\.[^]*Bonjour camarade/);
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/pdf/${doc.id}`)).arrayBuffer()), PDF);
});

test('a redirect to a known text returns that text', async () => {
  web.set('https://final.example/', page('Final', '<p>Texte final.</p>'));
  web.set('https://ancien.example/', { ...page('Final', '<p>Texte final.</p>'), finalUrl: 'https://final.example/' });
  const [, first] = await post('import', { url: 'https://final.example/' });
  const [, again] = await post('import', { url: 'https://ancien.example/' });
  assert.deepEqual([again.id, again.existed], [first.id, true]);
});

test('unreachable site, error page and empty page give a clear message', async () => {
  web.set('https://perdu.example/', { body: 'x', status: 404 });
  web.set('https://vide.example/', { body: '<title>Vide</title>' });
  for (const [url, code, message] of [['https://absent.example/', 502, /ne répond pas/], ['https://perdu.example/', 502, /404/], ['https://vide.example/', 400, /Aucun texte/]]) {
    const [status, { error }] = await post('import', { url });
    assert.equal(status, code);
    assert.match(error, message);
  }
});
