import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = dir;
process.env.PORT = '0';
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
