import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = dir;
const { readIndex, score, searchCatalog, words } = await import('../catalog.js');
const { db } = await import('../store.js');
after(() => { db.close(); rmSync(dir, { recursive: true }); });

const match = (q, title) => score(words(q), words(title)) > 0;

test('matches words whatever the case, accents, order, spelling or initials', () => {
  for (const [q, title] of [['MALATESTA', 'Errico Malatesta (45)'], ['lenine', 'Lénine'], ['Lénine', 'Vladimir Lenin'], ['bakounine', 'Mikhail Bakunin'],
    ['Trotsky', 'Léon Trotski'], ['luxemburg rosa', 'Rosa Luxemburg'], ['Rosa Luxemburg', 'R. Luxemburg'], ['anarchisme', 'Anarchism'], ['femin', 'anarcha-féminisme']]) assert.ok(match(q, title), `${q} / ${title}`);
  for (const [q, title] of [['Rosa', 'R. Lefeuvre'], ['Rosa Luxemburg', 'Rosa Parks'], ['marx', 'Démarxisation'], ['', 'x']]) assert.ok(!match(q, title), `${q} / ${title}`);
  assert.ok(score(words('marx'), words('Karl Marx')) > score(words('marx'), words('Karl Marxhausen')));
});

test('paged index: stops when a page brings nothing new', async () => {
  const asked = [];
  const source = { name: 's', kinds: ['author'], pages: n => `https://a.example/?page=${n}`, keep: l => l.url.includes('/tags/') };
  const found = await readIndex(source, async url => {
    asked.push(url);
    const n = Math.min(asked.length, 2);
    return { url, type: 'text/html', buffer: Buffer.from(`<main><a href="/tags/${n}">Nom ${n}</a><a href="/tags/${n}">Alias</a><a href="/autre">x</a></main>`) };
  });
  assert.deepEqual([[...found.values()], asked.length], [['Nom 1 / Alias', 'Nom 2 / Alias'], 3]);
});

test('categories cut into several pages: follows the link to the next one', async () => {
  const source = { name: 's', kinds: ['author'], pages: ['https://a.example/A', 'https://a.example/B'], keep: l => l.title.startsWith('Auteur:'), next: 'page suivante' };
  const pages = {
    'https://a.example/A': '<a href="/1">Auteur:Un</a><a href="/A?from=M">page suivante</a>',
    'https://a.example/B': '<a href="/3">Auteur:Trois</a>',
    'https://a.example/A?from=M': '<a href="/A">page précédente</a><a href="/2">Auteur:Deux</a>',
  };
  const found = await readIndex(source, async url => ({ url, type: 'text/html', buffer: Buffer.from(`<main>${pages[url]}</main>`) }));
  assert.deepEqual([...found.values()], ['Un', 'Trois', 'Deux']);
});

test('one unreachable archive does not hide the others', async () => {
  const download = async url => {
    if (!url.includes('fr.anarchistlibraries.net')) throw new Error('hors ligne');
    return { url, type: 'text/html', buffer: Buffer.from('<div id="amw-main-layout-column"><a href="/category/author/m">Errico Malatesta <span class="badge">3</span></a></div>') };
  };
  const log = console.error;
  console.error = () => {};
  assert.ok(searchCatalog('author', 'malatesta', download).every(s => s.state === 'loading'));
  await new Promise(r => setTimeout(r, 200));
  const sources = searchCatalog('author', 'malatesta', download);
  console.error = log;
  assert.deepEqual(sources.filter(s => s.state === 'ready').map(s => s.results.map(r => r.title)), [['Errico Malatesta (3)']]);
  assert.ok(sources.filter(s => s.state !== 'ready').every(s => s.state === 'failed'));
});
