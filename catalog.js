// Searches the author and theme indexes published by the archives. Each index is fetched once, then kept for a week.
import { parseLinks } from './extract.js';
import { db, transaction } from './store.js';

const WEEK = 7 * 24 * 3600 * 1000;
const RETRY = 60 * 1000;
const MAX_PAGES = 60;

db.exec(`
  CREATE TABLE IF NOT EXISTS catalog (source TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, text INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS catalog_state (source TEXT NOT NULL, kind TEXT NOT NULL, fetched INTEGER NOT NULL, PRIMARY KEY (source, kind));
`);

const path = pattern => link => pattern.test(new URL(link.url).pathname);
const wikisource = 'https://fr.wikisource.org/wiki/Catégorie:';

/** pages: one address per index page; with a function, pages are read until one brings nothing new. next: wording of the link to the following page. text: entries are texts, not lists of texts. */
export const SOURCES = [
  // libcom keeps authors and themes in the same list of tags.
  { name: 'libcom.org', kinds: ['author', 'theme'], pages: n => `https://libcom.org/collections/all-tags?page=${n}`, keep: path(/^\/tags\//) },
  { name: 'Marxists Internet Archive', kinds: ['author'], pages: ['https://www.marxists.org/archive/index.htm'] },
  { name: 'Marxists Internet Archive', kinds: ['theme'], pages: ['https://www.marxists.org/subject/index.htm'] },
  { name: 'Archive des marxistes, en français', kinds: ['author'], pages: ['https://www.marxists.org/francais/authors.htm'] },
  { name: 'Bibliothèque anarchiste, en français', kinds: ['author'], pages: ['https://fr.anarchistlibraries.net/category/author'], keep: path(/^\/category\/author\/./) },
  { name: 'Bibliothèque anarchiste, en français', kinds: ['theme'], pages: ['https://fr.anarchistlibraries.net/category/topic'], keep: path(/^\/category\/topic\/./) },
  { name: 'The Anarchist Library', kinds: ['author'], pages: ['https://theanarchistlibrary.org/category/author'], keep: path(/^\/category\/author\/./) },
  { name: 'The Anarchist Library', kinds: ['theme'], pages: ['https://theanarchistlibrary.org/category/topic'], keep: path(/^\/category\/topic\/./) },
  { name: 'Infokiosques', kinds: ['author'], pages: n => `https://infokiosques.net/spip.php?page=parauteur&debut_auteurs=${n * 50}`, keep: l => /\?auteur\d/.test(l.url) },
  { name: 'Infokiosques', kinds: ['theme'], pages: ['https://infokiosques.net/spip.php?page=parauteur'], root: 'li.dropdown:has(a[href="anarchie"])' },
  { name: 'Wikisource', kinds: ['author'], pages: ['Anarchistes', 'Socialistes', 'Révolutionnaires', 'Féministes', 'Philosophes', 'Économistes'].map(c => wikisource + c), keep: l => l.title.startsWith('Auteur:'), next: 'page suivante' },
  { name: 'Wikisource', kinds: ['theme'], pages: ['Politique', 'Sociologie', 'Économie', 'Philosophie', 'Féminisme', 'Socialisme'].map(c => wikisource + c), keep: l => !l.text && decodeURIComponent(l.url).includes('/wiki/Catégorie:') },
  { name: 'Archives autonomes, dans les titres', kinds: ['author', 'theme'], pages: ['https://archivesautonomies.org/'], keep: l => /\?article\d/.test(l.url), text: true },
  { name: 'CrimethInc.', kinds: ['theme'], pages: ['https://crimethinc.com/categories'], keep: path(/^\/categories\/./) },
  { name: 'La Bataille socialiste', kinds: ['theme'], pages: ['https://bataillesocialiste.wordpress.com/'], keep: path(/^\/category\//) },
  { name: 'Viewpoint Magazine', kinds: ['theme'], pages: ['https://viewpointmag.com/'], keep: path(/^\/category\//) },
];

/** Case, accents and the usual French or English spellings do not matter: Bakounine = Bakunin, anarchisme = anarchism. */
export function words(text) {
  return (text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .map(w => w.length < 4 ? w : w.replace(/ou/g, 'u').replace(/isme(s?)$/, 'ism$1').replace(/ine$/, 'in').replace(/sky$/, 'ski'));
}

/** 0: no match. Every query word must start a word of the title; "R." also stands for "Rosa" if another word matches in full. */
export function score(query, title) {
  let exact = 0, full = 0;
  for (const q of query) {
    if (title.includes(q)) { exact++; full++; }
    else if (title.some(t => t.startsWith(q))) full++;
    else if (!title.some(t => t.length === 1 && q.startsWith(t))) return 0;
  }
  return full && 1 + exact / query.length + 1 / (1 + title.length);
}

const keyOf = source => source.name + source.kinds[0];
const running = new Map();
const failed = new Map();
let memory = null; // entries with their words already split

export async function readIndex(source, download) {
  const found = new Map();
  const queue = Array.isArray(source.pages) ? [...source.pages] : null;
  for (let n = 0; n < (queue ? Math.min(queue.length, MAX_PAGES) : MAX_PAGES); n++) {
    const page = await download(queue ? queue[n] : source.pages(n));
    const before = found.size;
    for (const link of parseLinks(page.buffer, page.type, page.url, source.root)) {
      if (source.next && link.names.has(source.next)) queue.push(link.url);
      if (!source.keep || source.keep(link)) found.set(link.url, [...link.names].slice(0, 4).join(' / ').replace(/^(Auteur|Catégorie):/, ''));
    }
    if (!queue && found.size === before) break;
  }
  if (!found.size) throw new Error(`Index vide : ${source.name}`);
  return found;
}

async function build(source, download) {
  const found = await readIndex(source, download);
  transaction(() => {
    for (const kind of source.kinds) {
      db.prepare('DELETE FROM catalog WHERE source = ? AND kind = ?').run(source.name, kind);
      const add = db.prepare('INSERT INTO catalog (source, kind, title, url, text) VALUES (?,?,?,?,?)');
      for (const [url, title] of found) add.run(source.name, kind, title, url, source.text ? 1 : 0);
      db.prepare('INSERT OR REPLACE INTO catalog_state (source, kind, fetched) VALUES (?,?,?)').run(source.name, kind, Date.now());
    }
  });
  memory = null;
}

export function searchCatalog(kind, q, download) {
  const sources = SOURCES.filter(s => s.kinds.includes(kind));
  const fetched = new Map(db.prepare('SELECT source, fetched FROM catalog_state WHERE kind = ?').all(kind).map(r => [r.source, r.fetched]));
  for (const source of sources) {
    const key = keyOf(source);
    if (running.has(key) || Date.now() - (fetched.get(source.name) ?? 0) < WEEK || Date.now() - (failed.get(key) ?? 0) < RETRY) continue;
    failed.delete(key);
    running.set(key, build(source, download)
      .catch(e => { failed.set(key, Date.now()); console.error(`${source.name} : ${e.message}`); })
      .finally(() => running.delete(key)));
  }
  memory ??= db.prepare('SELECT * FROM catalog').all().map(e => ({ ...e, text: Boolean(e.text), words: words(e.title) }));
  const query = words(q);
  const results = Map.groupBy(!query.length ? [] : memory.filter(e => e.kind === kind)
    .map(e => ({ source: e.source, title: e.title, url: e.url, text: e.text, score: score(query, e.words) }))
    .filter(e => e.score)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'fr')), e => e.source);
  return sources.map(s => ({
    name: s.name,
    // An outdated index still answers while its replacement is being fetched.
    state: fetched.has(s.name) ? 'ready' : running.has(keyOf(s)) ? 'loading' : 'failed',
    results: results.get(s.name) ?? [],
  }));
}
