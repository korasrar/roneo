import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import test, { after } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = dir;
process.env.PORT = '0';
// A 1.0 library must open unchanged: columns are added on start.
const old = new DatabaseSync(path.join(dir, 'roneo.db'));
old.exec(`CREATE TABLE doc (id INTEGER PRIMARY KEY, url TEXT UNIQUE, source TEXT NOT NULL, title TEXT NOT NULL, authors TEXT NOT NULL, tags TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT '', html TEXT NOT NULL, words INTEGER NOT NULL, pdf INTEGER NOT NULL DEFAULT 0, added TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
  INSERT INTO doc (id, source, title, authors, tags, html, words) VALUES (100, 's', 'Ancien', '["A"]', '["t"]', '<p>x</p>', 1)`);
old.close();
const { server } = await import('../server.js');
const { db, save } = await import('../store.js');
if (!server.listening) await once(server, 'listening');
const { port } = server.address();
const base = `http://localhost:${port}`;
after(() => { server.closeAllConnections(); server.close(); db.close(); rmSync(dir, { recursive: true }); });

const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 300]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 43>>stream
BT /F 12 Tf 20 200 Td (Bonjour camarade) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>`);

test('PDF: upload, search, edit, read back, delete', async () => {
  const doc = await (await fetch(`${base}/api/pdf?name=Mon_tract.pdf`, { method: 'POST', body: PDF })).json();
  assert.equal(doc.title, 'Mon tract');
  assert.deepEqual(await (await fetch(`${base}/api/search?q=camar`)).json(), [doc.id]);
  const patch = await fetch(`${base}/api/docs/${doc.id}`, { method: 'PATCH', body: JSON.stringify({ title: 'Été', authors: ['Zoé'], tags: ['a', 'a'] }) });
  assert.deepEqual((await patch.json()).tags, ['a']);
  assert.deepEqual(await (await fetch(`${base}/api/search?q=ete+zoe`)).json(), [doc.id]);
  assert.deepEqual(Buffer.from(await (await fetch(`${base}/pdf/${doc.id}`)).arrayBuffer()), PDF);
  await fetch(`${base}/api/docs/${doc.id}`, { method: 'DELETE' });
  assert.equal((await fetch(`${base}/pdf/${doc.id}`)).status, 404);
  assert.deepEqual(await (await fetch(`${base}/api/search?q=camarade`)).json(), []);
});

test('rejects non-PDF files, bad addresses and foreign sites', async () => {
  assert.equal((await fetch(`${base}/api/pdf`, { method: 'POST', body: 'x' })).status, 400);
  assert.equal((await fetch(`${base}/api/inspect`, { method: 'POST', body: '{"url":"file:///etc/passwd"}' })).status, 400);
  assert.equal((await fetch(`${base}/api/docs`, { headers: { Origin: 'https://evil.example' } })).status, 403);
  const [res] = await once(request({ port, path: '/api/docs', headers: { Host: 'evil.example' } }).end(), 'response');
  assert.equal(res.resume().statusCode, 403);
  const [escape] = await once(request({ port, path: '/..%2fpackage.json', headers: { Host: `localhost:${port}` } }).end(), 'response');
  assert.equal(escape.resume().statusCode, 404);
});

test('a text already imported is returned, not fetched again', async () => {
  const doc = await save({ url: 'https://example.invalid/a', source: 'example.invalid', title: 'A', authors: [], tags: [], html: '', text: 'x' });
  const res = await fetch(`${base}/api/import`, { method: 'POST', body: '{"url":"https://example.invalid/a#note"}' });
  assert.deepEqual([(await res.json()).id, res.status], [doc.id, 200]);
});

test('1.0 library: lists, extra tags and bookmark, without touching other fields', async () => {
  const patch = async body => {
    const res = await fetch(`${base}/api/docs/100`, { method: 'PATCH', body: JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  await patch({ lists: ['À lire', 'À lire'] });
  await patch({ tags: ['t', 'u'] });
  const [, doc] = await patch({ mark: 12.5, page: 3 });
  assert.deepEqual([doc.title, doc.authors, doc.tags, doc.lists, doc.mark, doc.page], ['Ancien', ['A'], ['t', 'u'], ['À lire'], 12.5, 3]);
  assert.equal((await patch({ mark: null }))[1].mark, null);
  assert.equal((await patch({ mark: 'x' }))[0], 400);
  assert.equal((await patch({ page: 1.5 }))[0], 400);
});

test('lists: exclusive pair, empty lists stay, rename, merge, delete, bulk', async () => {
  const call = async (path, method = 'GET', body) => (await fetch(`${base}/api/${path}`, { method, body: body && JSON.stringify(body) })).json();
  const other = await save({ source: 's', title: 'B', authors: [], tags: [], html: '', text: 'x' });
  const listsOf = async id => (await call(`docs/${id}`)).lists;
  const set = lists => call('docs/100', 'PATCH', { lists });

  await set(['À lire', 'Groupe']);
  assert.deepEqual((await set(['À lire', 'Groupe', 'Lu'])).lists, ['Groupe', 'Lu']);
  await set([]);
  assert.deepEqual(await call('lists'), ['À lire', 'Lu', 'Groupe']);

  await call(`lists/${encodeURIComponent('Lu')}`, 'PATCH', { name: 'Fini / 2026' });
  await call('bulk', 'POST', { ids: [100, other.id], addLists: ['À lire'], addTags: ['lot'] });
  assert.deepEqual(await listsOf(other.id), ['À lire']);
  await call('bulk', 'POST', { ids: [100, other.id], addLists: ['Fini / 2026'] });
  assert.deepEqual([await listsOf(100), await listsOf(other.id)], [['Fini / 2026'], ['Fini / 2026']]);

  await call(`lists/${encodeURIComponent('Fini / 2026')}`, 'PATCH', { name: 'Groupe' });
  assert.deepEqual([await listsOf(100), await call('lists')], [['Groupe'], ['À lire', 'Groupe']]);
  await call('lists/Groupe', 'DELETE');
  assert.deepEqual([await listsOf(100), await call('lists')], [[], ['À lire']]);

  assert.ok((await call('bulk', 'POST', { ids: [100, 9999], addTags: ['annulé'] })).error);
  assert.ok(!(await call('docs/100')).tags.includes('annulé'));
});
