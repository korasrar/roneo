import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { JSDOM } from 'jsdom';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = dir;
process.env.PORT = '0';
const { server } = await import('../server.js');
const { db, save } = await import('../store.js');
if (!server.listening) await once(server, 'listening');
const base = `http://localhost:${server.address().port}/api`;
after(() => { server.closeAllConnections(); server.close(); db.close(); rmSync(dir, { recursive: true }); });

const call = async (what, method = 'GET', body) => {
  const res = await fetch(`${base}/${what}`, { method, body: body && JSON.stringify(body) });
  return [res.status, await res.json()];
};
const add = (title, html, text, more = {}) => save({ source: 's', title, authors: ['Zoé & Cie'], tags: [], lang: 'fr', html, text, ...more });

test('excerpts: found words marked, only for the texts asked, nothing for a title match', async () => {
  const a = await add('Un', '', `${'avant '.repeat(100)} la Commune de Paris ${'après '.repeat(100)}`);
  const b = await add('Deux', '', 'Les communes libres');
  const c = await add('Commune', '', 'autre chose');
  const [, found] = await call(`excerpts?q=commune&ids=${a.id},${c.id}`);
  assert.deepEqual(found.map(e => e.id), [a.id]);
  assert.match(found[0].text, /^….*la \x01Commune\x02 de Paris.*…$/);
  assert.equal((await call(`excerpts?q=commune&ids=${b.id}`))[1][0].text, 'Les \x01communes\x02 libres');
  assert.deepEqual(await call(`excerpts?q=%22&ids=${a.id}`), [200, []]);
});

test('notes: create, edit, list, delete, and removal with the text', async () => {
  const doc = await add('Annoté', '<p>Un passage</p>', 'Un passage');
  const [, late] = await call('notes', 'POST', { doc: doc.id, start: 3, end: 10, quote: 'passage' });
  const [, early] = await call('notes', 'POST', { doc: doc.id, start: 0, end: 2, quote: 'Un', body: ' début ' });
  assert.deepEqual([early.body, early.title, early.authors], ['début', 'Annoté', ['Zoé & Cie']]);
  assert.equal((await call(`notes/${late.id}`, 'PATCH', { body: 'revu' }))[1].body, 'revu');
  assert.deepEqual((await call(`notes?doc=${doc.id}`))[1].map(n => n.id), [early.id, late.id]);
  for (const bad of [{ start: 5, end: 5 }, { start: -1 }, { start: 0.5 }, { quote: ' ' }, { body: 3 }]) {
    assert.equal((await call('notes', 'POST', { doc: doc.id, start: 0, end: 2, quote: 'Un', ...bad }))[0], 400, JSON.stringify(bad));
  }
  assert.equal((await call('notes', 'POST', { doc: 9999, start: 0, end: 2, quote: 'Un' }))[0], 404);
  await call(`notes/${early.id}`, 'DELETE');
  assert.equal((await call(`notes/${early.id}`, 'PATCH', { body: 'x' }))[0], 404);
  await call(`docs/${doc.id}`, 'DELETE');
  assert.deepEqual((await call('notes'))[1], []);
});

const unzip = async (query, name) => {
  const res = await fetch(`${base}/epub?${query}`);
  assert.deepEqual([res.status, res.headers.get('content-type')], [200, 'application/epub+zip']);
  const file = path.join(dir, name);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  execFileSync('unzip', ['-tq', file]);
  return entry => {
    const content = execFileSync('unzip', ['-p', file, entry], { encoding: 'utf8' });
    if (/\.(xhtml|opf|xml)$/.test(entry)) new JSDOM(content, { contentType: 'application/xml' }); // throws if malformed
    return content;
  };
};

test('EPUB of one text: valid XML, footnotes, image replaced, headings listed', async () => {
  const doc = await add('A < B & C', '<h2>I</h2><p>Un<br>texte\x0C <a href="#d-n1">1</a><img src="https://x.example/i.png" alt="Affiche"></p><h2 id="d-deux">II</h2><p id="d-n1">Note</p><p id="d-n1">bis</p>', 'x');
  const read = await unzip(`doc=${doc.id}`, 'un.epub');
  assert.equal(read('mimetype'), 'application/epub+zip');
  read('META-INF/container.xml');
  assert.match(read('book/content.opf'), /<dc:title>A &lt; B &amp; C<[^]*<dc:language>fr<[^]*Zoé &amp; Cie/);
  const text = read('book/texte-1.xhtml');
  assert.match(text, /href="#d-n1"[^]*<a href="https:\/\/x\.example\/i\.png">\[Image : Affiche\]<\/a>/);
  assert.equal(text.match(/id="d-n1"/g).length, 1);
  assert.match(read('book/nav.xhtml'), /texte-1\.xhtml#titre-0">I<[^]*texte-1\.xhtml#d-deux">II</);
});

test('EPUB of a list: every text in order, scans announced; empty list and scan alone refused', async () => {
  const docs = [await add('Premier', '<p>1</p>', '1'), await add('Scan', '', ''), await add('Dernier', '<p>3</p>', '3', { lang: '' })];
  await call('bulk', 'POST', { ids: docs.map(d => d.id), addLists: ['À emporter'] });
  const read = await unzip(`list=${encodeURIComponent('À emporter')}`, 'liste.epub');
  assert.match(read('book/nav.xhtml'), /Premier[^]*Scan[^]*Dernier/);
  assert.match(read('book/texte-2.xhtml'), /Pages scannées/);
  assert.match(read('book/content.opf'), /<dc:language>fr<[^]*<dc:language>und</);
  assert.equal((await call('epub?list=Lu'))[0], 400);
  assert.equal((await call(`epub?doc=${docs[1].id}`))[0], 400);
});
