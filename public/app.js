const $ = (selector, root = document) => root.querySelector(selector);
const app = $('#app');
const PAGE = 200;

/** h('a', { href }, 'text', node): text is always inserted as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.flat().filter(c => c != null && c !== false));
  return el;
}

async function api(path, { json, ...options } = {}) {
  if (json) Object.assign(options, { body: JSON.stringify(json), headers: { 'Content-Type': 'application/json' } });
  let res;
  try {
    res = await fetch(`/api/${path}`, options);
  } catch {
    throw new Error('Le serveur Ronéo est arrêté. Relancez « npm start ».');
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

async function saveEpub(query, title) {
  const res = await fetch(`/api/epub?${new URLSearchParams(query)}`);
  if (!res.ok) throw new Error((await res.json()).error);
  const href = URL.createObjectURL(await res.blob());
  h('a', { href, download: `${title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 120).trim()}.epub` }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

let statusTimer;
function say(message, keep = false) {
  clearTimeout(statusTimer);
  $('#status').textContent = message;
  if (!keep) statusTimer = setTimeout(() => say('', true), 5000);
}

const attempt = fn => async (...args) => {
  try { await fn(...args); } catch (e) { say(e.message); }
};
const list = value => value.split(',').map(s => s.trim()).filter(Boolean);
const plain = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const count = (n, one, many = one + 's') => `${n.toLocaleString('fr')} ${n < 2 ? one : many}`;
const duration = words => {
  if (!words) return 'Pages scannées';
  const m = Math.max(1, Math.round(words / 230));
  return m < 60 ? count(m, 'minute') : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
};

/* Settings */
const DEFAULTS = { font: "'Literata Variable', serif", customFont: '', size: '19', leading: '1.6', width: '66', tracking: '0', align: 'start', paragraphs: 'space', theme: 'white' };
const form = $('#settings');
function applySettings(values) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(values)) {
    const field = form.elements[name];
    if (!field) continue;
    field.value = value;
    if (field.type === 'range') {
      root.style.setProperty(`--${name}`, value + field.dataset.unit);
      $('output', field.parentElement).textContent = `${value.replace('.', ',')} ${{ ch: 'signes', em: '' }[field.dataset.unit] ?? field.dataset.unit}`;
    }
  }
  const custom = values.customFont.replace(/["\\]/g, '').trim();
  root.style.setProperty('--font', custom ? `"${custom}", ${values.font}` : values.font);
  root.style.setProperty('--align', values.align);
  root.dataset.theme = values.theme;
  root.dataset.paragraphs = values.paragraphs;
}
applySettings({ ...DEFAULTS, ...JSON.parse(localStorage.settings ?? '{}') });
form.addEventListener('input', () => {
  const values = Object.fromEntries(new FormData(form));
  localStorage.settings = JSON.stringify(values);
  applySettings(values);
});
form.addEventListener('submit', e => e.preventDefault());
form.addEventListener('reset', e => { e.preventDefault(); delete localStorage.settings; applySettings(DEFAULTS); });

/* Library */
const view = { q: '', sort: 'added', lists: new Set(), authors: new Set(), tags: new Set(), source: new Set(), format: new Set() };
const FACETS = [
  ['lists', 'Liste', d => d.lists],
  ['authors', 'Auteur', d => d.authors.length ? d.authors : ['Sans auteur']],
  ['tags', 'Tag', d => d.tags],
  ['source', 'Source', d => [d.source]],
  ['format', 'Format', d => [d.pdf ? 'PDF' : 'Page web']],
];
const SORTS = {
  added: ['Ajout récent', (a, b) => b.id - a.id],
  title: ['Titre', (a, b) => a.title.localeCompare(b.title, 'fr')],
  author: ['Auteur', (a, b) => (a.authors[0] ?? '\uffff').localeCompare(b.authors[0] ?? '\uffff', 'fr') || a.title.localeCompare(b.title, 'fr')],
  short: ['Plus court', (a, b) => a.words - b.words],
  long: ['Plus long', (a, b) => b.words - a.words],
};
// Several tags narrow the list; several authors, sources or formats widen it.
const matches = (doc, [key, , get]) => !view[key].size || (key === 'tags' ? [...view.tags].every(t => doc.tags.includes(t)) : get(doc).some(v => view[key].has(v)));

async function library() {
  let [docs, listNames] = await Promise.all([api('docs'), api('lists')]);
  if (!docs.length) {
    return app.replaceChildren(h('div', { className: 'empty' },
      h('h1', {}, 'La bibliothèque est vide'),
      h('p', {}, 'Ajoutez un premier texte depuis une archive en ligne, ou un PDF de votre ordinateur.'),
      h('a', { href: '#/ajouter' }, 'Ajouter un texte')));
  }
  for (const [key, , get] of FACETS) {
    const existing = new Set(key === 'lists' ? listNames : docs.flatMap(get));
    for (const v of view[key]) if (!existing.has(v)) view[key].delete(v);
  }
  const stocks = [...new Set(docs.toReversed().map(d => d.source))];
  const covers = h('ul');
  const excerpts = new Map(); // text id to its best passage for the current search, null if only the title or author matches
  const facets = h('div');
  const total = h('p', { className: 'muted', role: 'status' });
  const more = h('button', { type: 'button', onclick: () => { shown += PAGE; draw(); } }, 'Afficher plus de textes');
  let hits = null, shown = PAGE, found = [];
  let picked = null; // ids chosen in selection mode, null outside of it
  const selection = h('div', { className: 'selection', hidden: true });

  const cover = d => h('li', {}, h(picked ? 'label' : 'a', { className: `cover stock-${stocks.indexOf(d.source) % 6}`, ...(!picked && { href: `#/lire/${d.id}` }) },
    picked && h('input', { type: 'checkbox', checked: picked.has(d.id), onchange: e => { picked[e.target.checked ? 'add' : 'delete'](d.id); drawSelection(); } }),
    h('strong', { lang: d.lang }, d.title), h('span', { className: 'by' }, d.authors.join(', ')),
    h('small', {}, d.source, h('br'), duration(d.words), (d.mark != null || d.page) && [h('br'), 'Marque-page posé'])));

  const result = d => h('li', {},
    h('a', { href: `#/lire/${d.id}?q=${encodeURIComponent(view.q)}` }, h('strong', { lang: d.lang }, d.title)),
    h('span', { className: 'muted' }, [d.authors.join(', '), d.source, duration(d.words)].filter(Boolean).join('. ')),
    excerpts.get(d.id) && h('p', { lang: d.lang }, excerpts.get(d.id).split('\x01').flatMap((part, i) => {
      if (!i) return part;
      const [word, after] = part.split('\x02');
      return [h('mark', {}, word), after];
    })));

  /** Passages are only computed for the texts on screen. */
  const loadExcerpts = attempt(async () => {
    const q = view.q, ids = found.slice(0, shown).map(d => d.id).filter(id => !excerpts.has(id));
    if (!hits || picked || !ids.length) return;
    const loaded = new Map((await api(`excerpts?q=${encodeURIComponent(q)}&ids=${ids}`)).map(e => [e.id, e.text]));
    if (q !== view.q) return;
    for (const id of ids) excerpts.set(id, loaded.get(id) ?? null);
    drawTexts();
  });

  function drawTexts() {
    const asResults = hits && !picked;
    covers.className = asResults ? 'results' : 'covers';
    covers.replaceChildren(...found.slice(0, shown).map(asResults ? result : cover));
  }

  function draw() {
    found = docs.filter(d => (!hits || hits.has(d.id)) && FACETS.every(f => matches(d, f))).sort(SORTS[view.sort][1]);
    drawTexts();
    loadExcerpts();
    more.hidden = found.length <= shown;
    total.textContent = found.length ? count(found.length, 'texte') : 'Aucun texte ne correspond. Retirez un filtre ou changez la recherche.';
    const scroll = Object.fromEntries([...facets.querySelectorAll('.options')].map(o => [o.dataset.key, o.scrollTop]));
    const focused = document.activeElement?.dataset.facet;
    facets.replaceChildren(...FACETS.map(([key, label, get]) => {
      const n = new Map([...(key === 'lists' ? listNames : []), ...view[key]].map(v => [v, 0]));
      const others = key === 'tags' ? found : docs.filter(d => (!hits || hits.has(d.id)) && FACETS.every(f => f[0] === key || matches(d, f)));
      for (const d of others) for (const v of get(d)) n.set(v, (n.get(v) ?? 0) + 1);
      const values = [...n].sort((a, b) => view[key].has(b[0]) - view[key].has(a[0]) || b[1] - a[1] || a[0].localeCompare(b[0], 'fr'));
      const options = h('div', { className: 'options' }, values.slice(0, PAGE).map(([v, c]) => {
        const box = h('input', { type: 'checkbox', checked: view[key].has(v), onchange: () => { view[key][box.checked ? 'add' : 'delete'](v); shown = PAGE; draw(); } });
        box.dataset.facet = `${key}:${v}`;
        return h('label', {}, box, v, h('span', {}, String(c)));
      }));
      options.dataset.key = key;
      return (values.length > 0 || key === 'lists') && h('fieldset', {}, h('legend', {}, label), options,
        key === 'lists' && h('button', { type: 'button', onclick: () => manageLists(refresh) }, 'Gérer les listes'));
    }).filter(Boolean));
    for (const o of facets.querySelectorAll('.options')) o.scrollTop = scroll[o.dataset.key] ?? 0;
    if (focused) [...facets.querySelectorAll('input')].find(i => i.dataset.facet === focused)?.focus({ preventScroll: true });
  }

  const refresh = async () => {
    [docs, listNames] = await Promise.all([api('docs'), api('lists')]);
    for (const v of view.lists) if (!listNames.includes(v)) view.lists.delete(v);
    draw();
    if (picked) drawSelection();
  };

  const selectButton = h('button', { type: 'button', onclick: () => {
    picked = picked ? null : new Set();
    selection.hidden = !picked;
    selectButton.textContent = picked ? 'Quitter la sélection' : 'Sélectionner';
    if (picked) drawSelection();
    draw();
  } }, 'Sélectionner');
  const pickedCount = h('b', { role: 'status' });
  const listChoice = h('select');
  listChoice.setAttribute('aria-label', 'Liste');
  const tagField = h('input', { placeholder: 'Tags, séparés par des virgules', autocomplete: 'off' });
  tagField.setAttribute('aria-label', 'Tags, séparés par des virgules');
  const apply = (label, change) => h('button', { type: 'button', className: 'apply', onclick: attempt(async () => {
    const { changed } = await api('bulk', { method: 'POST', json: { ids: [...picked], ...change() } });
    await refresh();
    say(`${count(changed, 'texte modifié', 'textes modifiés')}`);
  }) }, label);
  const tagChange = key => () => {
    const values = list(tagField.value);
    if (!values.length) throw new Error('Écrivez au moins un tag.');
    const all = [...new Set(docs.flatMap(d => d.tags))];
    return { [key]: values.map(v => all.find(t => plain(t) === plain(v)) ?? v) };
  };
  selection.append(
    h('div', { className: 'actions' }, pickedCount,
      h('button', { type: 'button', onclick: () => { for (const d of found) picked.add(d.id); drawSelection(); draw(); } }, 'Tout sélectionner'),
      h('button', { type: 'button', onclick: () => { picked.clear(); drawSelection(); draw(); } }, 'Tout désélectionner')),
    h('div', { className: 'actions' }, listChoice, apply('Ajouter à la liste', () => ({ addLists: [listChoice.value] })), apply('Retirer de la liste', () => ({ removeLists: [listChoice.value] }))),
    h('div', { className: 'actions' }, tagField, apply('Ajouter les tags', tagChange('addTags')), apply('Retirer les tags', tagChange('removeTags'))));
  function drawSelection() {
    pickedCount.textContent = count(picked.size, 'texte sélectionné', 'textes sélectionnés');
    for (const b of selection.querySelectorAll('.apply')) b.disabled = !picked.size;
    const chosen = listChoice.value;
    listChoice.replaceChildren(...listNames.map(value => h('option', { value }, value)));
    if (listNames.includes(chosen)) listChoice.value = chosen;
  }

  let timer, request = 0;
  const runSearch = attempt(async () => {
    const mine = ++request;
    const result = view.q.trim() ? new Set(await api(`search?q=${encodeURIComponent(view.q)}`)) : null;
    if (mine !== request) return;
    hits = result; shown = PAGE;
    excerpts.clear();
    draw();
  });
  const input = h('input', { type: 'search', value: view.q, placeholder: 'Chercher dans les titres et les textes', oninput: () => { view.q = input.value; clearTimeout(timer); timer = setTimeout(runSearch, 200); } });
  input.setAttribute('aria-label', 'Chercher dans les titres et les textes');
  const sort = h('select', { onchange: () => { view.sort = sort.value; draw(); } }, Object.entries(SORTS).map(([value, [label]]) => h('option', { value }, label)));
  sort.value = view.sort;
  sort.setAttribute('aria-label', 'Trier par');

  app.replaceChildren(h('div', { className: 'library' },
    h('details', { className: 'filters', open: matchMedia('(min-width: 761px)').matches }, h('summary', {}, 'Filtrer'), facets),
    h('div', {}, h('div', { className: 'tools' }, input, sort, selectButton), selection, total, covers, more)));
  await runSearch();
}

function manageLists(onChange) {
  const dialog = $('#lists');
  const status = $('[role=status]', dialog);
  const create = $('form.row', dialog);
  const run = async (path, options, message) => {
    try {
      draw(await api(path, options));
      status.textContent = message;
      await onChange();
    } catch (e) { status.textContent = e.message; }
  };
  const path = name => `lists/${encodeURIComponent(name)}`;
  function draw(names) {
    $('ul', dialog).replaceChildren(...names.map(name => {
      const field = h('input', { value: name, required: true, autocomplete: 'off' });
      field.setAttribute('aria-label', `Nom de la liste ${name}`);
      return h('li', {}, h('form', { className: 'row', onsubmit: e => {
        e.preventDefault();
        const next = field.value.trim();
        if (next === name || (names.includes(next) && !confirm(`« ${next} » existe déjà. Réunir les deux listes ?`))) return;
        if (view.lists.delete(name)) view.lists.add(next);
        run(path(name), { method: 'PATCH', json: { name: next } }, `« ${name} » devient « ${next} »`);
      } }, field, h('button', {}, 'Renommer'), h('button', { type: 'button', onclick: () => {
        if (confirm(`Supprimer la liste « ${name} » ? Ses textes restent dans la bibliothèque.`)) run(path(name), { method: 'DELETE' }, `« ${name} » supprimée`);
      } }, 'Supprimer'), h('button', { type: 'button', onclick: async () => {
        status.textContent = 'Préparation du livre…';
        try {
          await saveEpub({ list: name }, name);
          status.textContent = `« ${name} » exportée en EPUB`;
        } catch (e) { status.textContent = e.message; }
      } }, 'EPUB')));
    }));
  }
  create.onsubmit = e => {
    e.preventDefault();
    const name = create.elements.name.value.trim();
    run('lists', { method: 'POST', json: { name } }, `« ${name} » créée`);
    create.reset();
  };
  $('button.primary', dialog).onclick = () => dialog.close();
  status.textContent = '';
  $('ul', dialog).replaceChildren();
  dialog.showModal();
  api('lists').then(draw, e => { status.textContent = e.message; });
}

/* Add */
const SHELF = [
  ['libcom.org', [['Auteurs', 'https://libcom.org/collections/authors'], ['Tags', 'https://libcom.org/collections/all-tags'], ['Récents', 'https://libcom.org/recent']]],
  ['Marxists Internet Archive', [['Auteurs', 'https://www.marxists.org/archive/index.htm'], ['Thèmes', 'https://www.marxists.org/subject/index.htm']]],
  ['Archive des marxistes, en français', [['Auteurs', 'https://www.marxists.org/francais/authors.htm']]],
  ['Bibliothèque anarchiste, en français', [['Auteurs', 'https://fr.anarchistlibraries.net/category/author'], ['Thèmes', 'https://fr.anarchistlibraries.net/category/topic'], ['Récents', 'https://fr.anarchistlibraries.net/latest']]],
  ['The Anarchist Library', [['Auteurs', 'https://theanarchistlibrary.org/category/author'], ['Thèmes', 'https://theanarchistlibrary.org/category/topic'], ['Récents', 'https://theanarchistlibrary.org/latest']]],
  ['Infokiosques, brochures en français', [['Auteurs', 'https://infokiosques.net/spip.php?page=parauteur'], ['Titres', 'https://infokiosques.net/spip.php?page=partitre'], ['Récents', 'https://infokiosques.net/spip.php?page=pardate']]],
  ['Archives autonomes, revues et tracts', [['Sommaire', 'https://archivesautonomies.org/']]],
  ['Wikisource, en français', [['Anarchisme', 'https://fr.wikisource.org/wiki/Catégorie:Anarchisme'], ['Socialisme', 'https://fr.wikisource.org/wiki/Catégorie:Socialisme'], ['Communisme', 'https://fr.wikisource.org/wiki/Catégorie:Communisme']]],
  ['La Bataille socialiste', [['Brochures', 'https://bataillesocialiste.wordpress.com/brochures/']]],
  ['Troploin', [['Textes', 'https://www.troploin.fr/textes?page=0']]],
  ['CrimethInc.', [['En français', 'https://fr.crimethinc.com/languages/francais'], ['Tout', 'https://crimethinc.com/library']]],
  ['lundimatin', [['Récents', 'https://lundi.am/']]],
  ['Tendance communiste internationaliste', [['En français', 'https://www.leftcom.org/fr']]],
  ['Viewpoint Magazine, en anglais', [['Récents', 'https://viewpointmag.com/']]],
  ['Endnotes, en anglais', [['Dossiers', 'https://endnotes.org.uk/dossiers']]],
  ['Libertarian Labyrinth, en anglais', [['Récents', 'https://www.libertarian-labyrinth.org/blog/']]],
];
const exploreHref = url => `#/ajouter?url=${encodeURIComponent(url)}`;

const KINDS = { author: 'Auteur', theme: 'Thème' };
const MAX_LISTS = 30, MAX_PAGES = 8; // volunteers run these sites: do not walk through everything at once

/** Search form for all archives at once, shown on top of the Add page. */
function catalogForm(kind, q) {
  const input = h('input', { type: 'search', name: 'q', value: q, required: true, placeholder: 'Malatesta, féminisme…' });
  input.setAttribute('aria-label', 'Nom ou thème à chercher dans toutes les archives');
  return h('form', { onsubmit: e => {
    e.preventDefault();
    const target = `#/ajouter?${new URLSearchParams({ [new FormData(e.target).get('kind')]: input.value.trim() })}`;
    if (location.hash === target) route(); else location.hash = target;
  } }, input, h('span', { className: 'kinds' }, Object.entries(KINDS).map(([value, label]) =>
    h('label', {}, h('input', { type: 'radio', name: 'kind', value, checked: value === kind }), label))),
    h('button', { className: 'primary' }, 'Chercher partout'));
}

async function catalog(kind, q, result, isCurrent) {
  const skipped = new Set(); // addresses the reader unticked
  const status = h('p', { role: 'status' });
  const gatherButton = h('button', { type: 'button', className: 'primary' });
  const groups = h('div');
  result.replaceChildren(h('h2', {}, `${KINDS[kind]} : ${q}`), status, gatherButton, groups);
  let sources = [];
  const picked = () => sources.flatMap(s => s.results.map(r => ({ ...r, source: s.name }))).filter(r => !skipped.has(r.url));
  const refresh = () => {
    const entries = picked(), lists = entries.filter(e => !e.text).length;
    gatherButton.hidden = !entries.length;
    gatherButton.disabled = lists > MAX_LISTS;
    gatherButton.textContent = lists > MAX_LISTS ? `Décochez des résultats pour rassembler les textes (${lists} listes, ${MAX_LISTS} au maximum)` : 'Rassembler les textes des résultats cochés';
  };
  gatherButton.onclick = () => gather(`${KINDS[kind]} : ${q}`, picked(), result, isCurrent);

  let drawn = '';
  for (;;) {
    sources = await api(`catalog?${new URLSearchParams({ kind, q })}`);
    if (!isCurrent() || !groups.isConnected) return;
    const loading = sources.filter(s => s.state === 'loading').length;
    const failed = sources.filter(s => s.state === 'failed').map(s => s.name);
    const total = sources.reduce((n, s) => n + s.results.length, 0);
    status.textContent = [
      total || !loading ? `${count(total, 'résultat')} dans ${count(sources.filter(s => s.results.length).length, 'source')}.` : '',
      loading ? `Première lecture des index : encore ${count(loading, 'source')}…` : '',
      failed.length ? `Sans réponse : ${failed.join(', ')}. Relancez la recherche dans une minute.` : '',
      !total && !loading ? 'Essayez un seul mot, ou le nom de famille.' : '',
    ].filter(Boolean).join(' ');
    // Redraw only when something arrived, so focus and scrolling stay put.
    const now = JSON.stringify(sources.map(s => s.results.length));
    if (now !== drawn) {
      drawn = now;
      groups.replaceChildren(...sources.filter(s => s.results.length).map(s => {
        const items = h('ul', { className: 'links' });
        const show = n => items.replaceChildren(...s.results.slice(0, n).map(r => {
          const box = h('input', { type: 'checkbox', checked: !skipped.has(r.url), onchange: () => { skipped[box.checked ? 'delete' : 'add'](r.url); refresh(); } });
          const open = h('a', { href: exploreHref(r.url) }, 'Ouvrir');
          open.setAttribute('aria-label', `Ouvrir ${r.title}`);
          return h('li', {}, h('label', {}, box, r.title), open);
        }));
        show(10);
        const toggleAll = h('button', { type: 'button', onclick: () => {
          const off = s.results.some(r => !skipped.has(r.url));
          for (const r of s.results) skipped[off ? 'add' : 'delete'](r.url);
          show(items.children.length);
          refresh();
        } }, 'Tout cocher ou décocher');
        const more = s.results.length > 10 && h('button', { type: 'button', onclick: () => { show(PAGE); more.remove(); } }, `Voir les ${Math.min(PAGE, s.results.length)} premiers`);
        return h('section', { className: 'source' }, h('h3', {}, `${s.name} (${s.results.length.toLocaleString('fr')})`), items, h('div', { className: 'actions' }, toggleAll, more || []));
      }));
    }
    refresh();
    if (!loading) return;
    await new Promise(r => setTimeout(r, 1500));
  }
}

const pageNumber = url => Number(url.match(/[?&/]page[=/](\d+)/)?.[1] ?? 0);
const withoutPage = url => url.replace(/([?&/])page[=/]\d+\/?/, '$1').replace(/[?&/]+$/, '');

/** Opens every chosen author or theme page and shows all their texts in one list. */
async function gather(title, entries, result, isCurrent) {
  const texts = new Map();
  const notes = [];
  const add = (link, source) => { if (!texts.has(link.url)) texts.set(link.url, { ...link, source }); };
  for (const e of entries.filter(e => e.text)) add({ url: e.url, title: e.title, text: true }, e.source);
  const lists = entries.filter(e => !e.text);
  const status = h('p', { role: 'status' });
  result.replaceChildren(h('h2', {}, title), status);
  let done = 0;
  const progress = () => { status.textContent = `Lecture des listes : ${done} sur ${lists.length}, ${count(texts.size, 'texte')}…`; };
  progress();
  const readList = async entry => {
    let url = entry.url;
    try {
      for (let n = 0; url && isCurrent(); n++) {
        if (n === MAX_PAGES) { notes.push(`${entry.source}, ${entry.title} : seules les ${MAX_PAGES} premières pages sont lues.`); break; }
        const page = await api('inspect', { method: 'POST', json: { url } });
        for (const l of page.links) if (l.text && !l.menu && withoutPage(l.url) !== withoutPage(entry.url)) add(l, entry.source);
        url = page.links.filter(l => withoutPage(l.url) === withoutPage(entry.url) && pageNumber(l.url) > pageNumber(url))
          .sort((a, b) => pageNumber(a.url) - pageNumber(b.url))[0]?.url;
        progress();
      }
    } catch (e) { notes.push(`${entry.source}, ${entry.title} : ${e.message}`); }
    done++;
    progress();
  };
  // Archives are read side by side, each one page at a time.
  await Promise.all([...Map.groupBy(lists, e => new URL(e.url).host).values()].map(async group => { for (const e of group) await readList(e); }));
  if (!isCurrent()) return;
  status.textContent = notes.join(' ');
  if (texts.size) result.append(picker({ links: [...texts.values()] }));
  else status.textContent ||= 'Aucun texte trouvé dans ces listes.';
}

async function add(params, isCurrent) {
  const url = params.get('url') ?? '';
  const kind = Object.keys(KINDS).find(k => params.get(k));
  const q = params.get(kind) ?? '';
  const result = h('section');
  const address = h('input', { type: 'text', inputMode: 'url', value: url, required: true, placeholder: 'https://libcom.org/article/…' });
  address.setAttribute('aria-label', 'Adresse de la page ou du PDF');
  const files = h('input', { type: 'file', accept: 'application/pdf,.pdf', multiple: true, onchange: attempt(async () => {
    const failed = [];
    for (const [i, file] of [...files.files].entries()) {
      say(`Ajout de ${file.name} (${i + 1} sur ${files.files.length})`, true);
      try {
        await api(`pdf?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/pdf' } });
      } catch (e) { failed.push(`${file.name} : ${e.message}`); }
    }
    say(failed.join(' ') || 'PDF ajoutés');
    if (!failed.length) location.hash = '#/';
  }) });
  app.replaceChildren(h('div', { className: 'add' },
    h('h1', {}, 'Ajouter des textes'),
    h('section', {}, h('h2', {}, 'Chercher dans toutes les archives'), catalogForm(kind ?? 'author', q)),
    !kind && h('section', {}, h('h2', {}, 'Ouvrir une adresse'), h('form', { onsubmit: e => {
      e.preventDefault();
      const value = address.value.trim();
      const target = exploreHref(/^https?:\/\//.test(value) ? value : `https://${value}`);
      if (location.hash === target) route(); else location.hash = target;
    } }, address, h('button', { className: 'primary' }, 'Ouvrir l’adresse'))),
    result,
    !url && !kind && h('section', {}, h('h2', {}, 'Parcourir une archive'), h('ul', { className: 'shelf' }, SHELF.map(([name, links]) =>
      h('li', {}, h('b', {}, name), links.map(([label, href]) => h('a', { href: exploreHref(href) }, label)))))),
    !url && !kind && h('section', {}, h('h2', {}, 'Depuis cet ordinateur'), h('label', {}, 'Choisir un ou plusieurs PDF', files))));
  if (kind) return catalog(kind, q, result, isCurrent);
  if (!url) return;
  result.append(h('p', { role: 'status' }, 'Ouverture de la page…'));
  try {
    const page = await api('inspect', { method: 'POST', json: { url } });
    if (isCurrent()) result.replaceChildren(...explored(page));
  } catch (e) {
    result.replaceChildren(h('p', { role: 'alert' }, e.message));
  }
}

function explored(page) {
  const title = h('input', { value: page.title, required: true });
  const authors = h('input', { value: page.authors.join(', ') });
  const tags = h('input', { value: page.tags.join(', ') });
  const sheet = h('form', { className: 'sheet', onsubmit: attempt(async e => {
    e.preventDefault();
    const button = $('button', sheet);
    button.disabled = true;
    say('Ajout en cours…', true);
    try {
      const doc = await api('import', { method: 'POST', json: { url: page.url, title: title.value, authors: list(authors.value) } });
      await api(`docs/${doc.id}`, { method: 'PATCH', json: { title: title.value, authors: list(authors.value).length ? list(authors.value) : doc.authors, tags: list(tags.value) } });
      say('Texte ajouté');
      location.hash = `#/lire/${doc.id}`;
    } finally { button.disabled = false; }
  }) },
    h('h2', {}, page.title),
    h('p', { className: 'muted' }, page.words ? count(page.words, 'mot') : '', page.pdf ? (page.words ? ', avec un PDF' : 'Document PDF') : ''),
    page.known ? h('p', {}, 'Déjà dans la bibliothèque. ', h('a', { href: `#/lire/${page.known}` }, 'Lire'))
      : [h('label', {}, 'Titre', title), h('label', {}, 'Auteurs, séparés par des virgules', authors), h('label', {}, 'Tags, séparés par des virgules', tags),
        h('div', {}, h('button', { className: 'primary' }, 'Ajouter cette page'))]);
  if (!page.words && !page.pdf) { // a pure index page has nothing to read
    const heading = h('h2', {}, page.title);
    return page.links.length ? [heading, picker(page, { title, authors, tags })] : [heading, h('p', {}, 'Aucun texte ni lien trouvé sur cette page.')];
  }
  return page.links.length ? [sheet, picker(page, { title, authors, tags })] : [sheet];
}

function picker(page, fields) {
  const chosen = new Map();
  const items = h('ul', { className: 'links' });
  const note = h('p', { className: 'muted' });
  const filter = h('input', { type: 'search', placeholder: 'Filtrer les liens', oninput: () => draw() });
  filter.setAttribute('aria-label', 'Filtrer les liens');
  const visible = () => page.links.filter(l => plain(`${l.title} ${l.source ?? ''}`).includes(plain(filter.value)));
  const importAll = h('button', { type: 'button', className: 'primary' });
  const merge = h('button', { type: 'button' }, 'Réunir en un seul livre');
  const refresh = () => {
    importAll.textContent = chosen.size ? `Ajouter ${count(chosen.size, 'texte')}` : 'Ajouter les textes cochés';
    importAll.disabled = !chosen.size;
    merge.disabled = chosen.size < 2 || Boolean(page.known);
  };
  function draw() {
    const links = visible();
    note.textContent = links.length > PAGE ? `${PAGE} liens affichés sur ${links.length.toLocaleString('fr')}. Filtrez pour voir les autres.` : count(links.length, 'lien');
    items.replaceChildren(...links.slice(0, PAGE).map(l => {
      const open = h('a', { href: exploreHref(l.url) }, l.text ? 'Ouvrir' : l.title);
      if (!l.text) return h('li', {}, open);
      open.setAttribute('aria-label', `Ouvrir ${l.title}`);
      const box = h('input', { type: 'checkbox', checked: chosen.has(l.url), disabled: l.known, onchange: () => { box.checked ? chosen.set(l.url, l) : chosen.delete(l.url); refresh(); } });
      return h('li', {}, h('label', {}, box, l.title, l.source && h('span', { className: 'muted' }, l.source), l.known && h('span', { className: 'muted' }, 'déjà ajouté')), open);
    }));
    refresh();
  }
  importAll.onclick = async () => {
    importAll.disabled = merge.disabled = true;
    const failed = [];
    let n = 0;
    for (const l of [...chosen.values()]) {
      say(`Ajout ${++n} sur ${chosen.size + n - 1 - failed.length} : ${l.title}`, true);
      try {
        await api('import', { method: 'POST', json: { url: l.url } });
        l.known = true;
        chosen.delete(l.url);
      } catch (e) { failed.push(`${l.title} (${e.message})`); }
    }
    say(failed.length ? `Non ajoutés, toujours cochés : ${failed.join(' ; ')}` : 'Textes ajoutés');
    draw();
  };
  merge.onclick = attempt(async () => {
    importAll.disabled = merge.disabled = true;
    say(`Réunion de ${count(chosen.size, 'chapitre')}…`, true);
    try {
      // Page order, not click order.
      const parts = page.links.filter(l => chosen.has(l.url)).map(({ url, title }) => ({ url, title }));
      const doc = await api('import', { method: 'POST', json: { url: page.url, parts, title: fields.title.value, authors: list(fields.authors.value), tags: list(fields.tags.value) } });
      say('Livre ajouté');
      location.hash = `#/lire/${doc.id}`;
    } finally { refresh(); }
  });
  draw();
  const all = h('button', { type: 'button', onclick: () => { for (const l of visible().slice(0, PAGE)) if (l.text && !l.known) chosen.set(l.url, l); draw(); } }, 'Tout cocher');
  const none = h('button', { type: 'button', onclick: () => { chosen.clear(); draw(); } }, 'Tout décocher');
  return h('section', {}, h('h2', {}, page.url ? 'Liens de cette page' : 'Textes trouvés'), h('div', { className: 'links-tools' }, filter, all, none, importAll, page.url ? merge : []), note, items);
}

/* Reader */
const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, dd, pre, blockquote, td, div';
const BAR = 80; // height hidden behind the top bar

/** Lists and tags of one text, saved as soon as they change. */
async function shelving(doc) {
  const [docs, listNames] = await Promise.all([api('docs'), api('lists')]);
  const all = { lists: new Set(listNames), tags: new Set(docs.flatMap(d => d.tags)) };
  const box = h('div', { className: 'shelving' });
  const known = key => [...all[key]];
  const change = (key, values, focus) => attempt(async () => {
    try {
      Object.assign(doc, await api(`docs/${doc.id}`, { method: 'PATCH', json: { [key]: values } }));
      for (const v of doc[key]) all[key].add(v);
    } finally {
      draw();
      $(focus, box)?.focus();
    }
  })();
  // Reuse the existing spelling, so "a lire" does not create a second "À lire".
  const adder = (key, label, button) => {
    const input = h('input', { name: key, required: true, placeholder: label, autocomplete: 'off' });
    input.setAttribute('aria-label', label);
    input.setAttribute('list', `known-${key}`);
    return h('form', { onsubmit: e => {
      e.preventDefault();
      const values = list(input.value).map(v => known(key).find(k => plain(k) === plain(v)) ?? v);
      if (values.length) change(key, [...doc[key], ...values], `input[name=${key}]`);
    } }, input, h('datalist', { id: `known-${key}` }, known(key).map(value => h('option', { value }))), h('button', {}, button));
  };
  function draw() {
    const lists = known('lists');
    box.replaceChildren(
      h('fieldset', {}, h('legend', {}, 'Listes'), lists.map((name, i) => {
        const check = h('input', { id: `list-${i}`, type: 'checkbox', checked: doc.lists.includes(name), onchange: () =>
          change('lists', check.checked ? [...doc.lists, name] : doc.lists.filter(l => l !== name), `#list-${i}`) });
        return h('label', {}, check, name);
      }), adder('lists', 'Nouvelle liste', 'Créer la liste')),
      h('fieldset', {}, h('legend', {}, 'Tags'), doc.tags.map(tag => {
        const drop = h('button', { type: 'button', className: 'tag', onclick: () => change('tags', doc.tags.filter(t => t !== tag), 'input[name=tags]') }, `${tag} ×`);
        drop.setAttribute('aria-label', `Retirer le tag ${tag}`);
        return drop;
      }), adder('tags', 'Nouveau tag', 'Ajouter le tag')));
  }
  draw();
  return box;
}

/** Bookmark = index of a block in the text + how far into it, so it does not depend on font or window size. */
function bookmarking(doc, text) {
  const blocks = [...text.querySelectorAll(BLOCKS)];
  const bar = h('div', { className: 'bookmark' });
  const store = json => api(`docs/${doc.id}`, { method: 'PATCH', json }).then(d => Object.assign(doc, d));
  const go = () => {
    const el = blocks[Math.floor(doc.mark)];
    if (!el) return;
    const rect = el.getBoundingClientRect();
    scrollTo(0, scrollY + rect.top + (doc.mark % 1) * rect.height - BAR);
  };
  const set = attempt(async () => {
    const i = Math.max(0, blocks.findLastIndex(el => { const r = el.getBoundingClientRect(); return r.height && r.top <= BAR + 1; }));
    const rect = blocks[i]?.getBoundingClientRect();
    if (!rect) return;
    await store({ mark: i + Math.min(0.999, Math.max(0, (BAR - rect.top) / (rect.height || 1))) });
    draw();
    say('Marque-page posé');
  });
  function draw() {
    for (const el of text.querySelectorAll('.marked')) el.classList.remove('marked');
    const marked = doc.mark != null;
    if (marked) blocks[Math.floor(doc.mark)]?.classList.add('marked');
    bar.replaceChildren(...[
      h('button', { type: 'button', className: 'primary', onclick: set }, marked ? 'Déplacer le marque-page ici' : 'Poser un marque-page ici'),
      marked && h('button', { type: 'button', onclick: go }, 'Y aller'),
      marked && h('button', { type: 'button', onclick: attempt(async () => { await store({ mark: null }); draw(); say('Marque-page retiré'); }) }, 'Retirer'),
    ].filter(Boolean));
  }
  draw();
  return { bar, go, store };
}

/** Converts between positions in the text (characters) and what is on screen. */
function textMap(root) {
  const nodes = [], starts = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let content = '';
  while (walker.nextNode()) { nodes.push(walker.currentNode); starts.push(content.length); content += walker.currentNode.data; }
  // Last node starting before the position; "after" picks the next node when the position falls between two.
  const locate = (position, after) => {
    let low = 0, high = nodes.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (after ? starts[middle] <= position : starts[middle] < position) low = middle; else high = middle - 1;
    }
    return [nodes[low], Math.min(position - starts[low], nodes[low].length)];
  };
  const offset = (node, inside) => {
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEnd(node, inside);
    return range.toString().length;
  };
  return {
    content,
    range(start, end) {
      const range = document.createRange();
      range.setStart(...locate(start, true));
      range.setEnd(...locate(end, false));
      return range;
    },
    /** The selected passage without surrounding spaces, or null outside of the text. */
    selected() {
      const selection = getSelection();
      if (!selection.rangeCount || selection.isCollapsed) return null;
      const range = selection.getRangeAt(0);
      if (!range.intersectsNode(root)) return null;
      const inside = [range.startContainer, range.endContainer].map(n => root.contains(n));
      let start = inside[0] ? offset(range.startContainer, range.startOffset) : 0;
      let end = inside[1] ? offset(range.endContainer, range.endOffset) : content.length;
      while (start < end && /\s/.test(content[start])) start++;
      while (end > start && /\s/.test(content[end - 1])) end--;
      if (start === end) return null;
      // The browser's version puts spaces between paragraphs.
      return { start, end, quote: (inside[0] && inside[1] ? selection.toString() : content.slice(start, end)).replace(/\s+/g, ' ').trim() };
    },
  };
}

function paint(name, ranges) {
  if (ranges.length) CSS.highlights?.set(name, new Highlight(...ranges));
  else CSS.highlights?.delete(name);
}
const show = range => scrollTo({ top: scrollY + range.getBoundingClientRect().top - innerHeight / 3 });

const citation = ({ quote, authors, title, source, url }) => `« ${quote} » (${[authors.join(', '), title, url ? source : '', url].filter(Boolean).join(', ')})`;
const cite = attempt(async note => {
  await navigator.clipboard.writeText(citation(note));
  say('Citation copiée');
});

/** Resolves to 'save', 'delete' or 'cancel', and the text typed. */
function askNote(note) {
  const dialog = $('#note');
  const { body, cite: citeButton } = $('form', dialog).elements;
  $('h2', dialog).textContent = note.id ? 'Note' : 'Nouvelle note';
  $('blockquote', dialog).textContent = note.quote;
  $('[value=delete]', dialog).hidden = !note.id;
  body.value = note.body ?? '';
  citeButton.onclick = () => cite(note);
  dialog.returnValue = '';
  dialog.showModal();
  body.focus();
  return new Promise(resolve => { dialog.onclose = () => resolve([dialog.returnValue || 'cancel', body.value]); });
}

/** Opens a saved note; changed() runs after an edit or a deletion. */
const openNote = (note, changed) => attempt(async () => {
  const [choice, body] = await askNote(note);
  if (choice === 'cancel') return;
  if (choice === 'delete') await api(`notes/${note.id}`, { method: 'DELETE' });
  else await api(`notes/${note.id}`, { method: 'PATCH', json: { body } });
  await changed();
  say(choice === 'delete' ? 'Note supprimée' : 'Note enregistrée');
})();

/** Highlights, notes and quotations of one text. */
function annotating(doc, text, map, notes) {
  const panel = h('details', { className: 'toc' });
  const bar = h('div', { className: 'bookmark passage', hidden: true });
  bar.onpointerdown = e => e.preventDefault(); // keeps the selection
  let passage = null;
  const reload = async () => { notes = await api(`notes?doc=${doc.id}`); draw(); };
  const add = body => api('notes', { method: 'POST', json: { doc: doc.id, ...passage, body } });
  const done = async message => { getSelection().removeAllRanges(); await reload(); say(message); };
  bar.append(
    h('button', { type: 'button', className: 'primary', onclick: attempt(async () => { await add(''); await done('Passage surligné'); }) }, 'Surligner'),
    h('button', { type: 'button', onclick: attempt(async () => {
      const chosen = passage; // the dialog may clear the selection
      const [choice, body] = await askNote({ ...doc, id: null, ...chosen });
      if (choice !== 'save') return;
      passage = chosen;
      await add(body);
      await done('Note enregistrée');
    }) }, 'Annoter'),
    h('button', { type: 'button', onclick: () => cite({ ...doc, ...passage }) }, 'Citer'));
  const goTo = note => show(map.range(note.start, note.end));
  function draw() {
    paint('notes', notes.map(n => map.range(n.start, n.end)));
    panel.hidden = !notes.length;
    panel.replaceChildren(h('summary', {}, `Notes (${notes.length})`), h('ol', {}, notes.map(n => h('li', {},
      h('a', { href: location.hash, onclick: e => { e.preventDefault(); goTo(n); } }, n.quote.length > 160 ? `${n.quote.slice(0, 160)}…` : n.quote),
      n.body && h('p', { className: 'note-body' }, n.body),
      h('button', { type: 'button', className: 'tag', onclick: () => openNote(n, reload) }, 'Ouvrir')))));
  }
  text.addEventListener('click', e => {
    if (e.target.closest('a') || !getSelection().isCollapsed) return;
    const note = notes.findLast(n => [...map.range(n.start, n.end).getClientRects()].some(r => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom));
    if (note) openNote(note, reload);
  });
  draw();
  return { bar, panel, goTo, find: id => notes.find(n => n.id === id), count: () => notes.length,
    select() { passage = text.hidden ? null : map.selected(); bar.hidden = !passage; } };
}

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const NEAR = 300; // characters: words of a search this close make one passage

/** Marks the searched words and steps through the passages holding the most of them. */
function finding(q, map, excerpt) {
  const wanted = [...new Set((plain(q).match(WORD) ?? []))];
  const found = [];
  for (const m of map.content.matchAll(WORD)) {
    const word = plain(m[0]);
    const which = wanted.filter(w => word.startsWith(w));
    if (which.length) found.push({ start: m.index, end: m.index + m[0].length, which });
  }
  const bar = h('div', { className: 'bookmark' });
  const close = h('button', { type: 'button', onclick: () => { paint('found', []); bar.remove(); } }, 'Fermer la recherche');
  if (!found.length) {
    bar.append(`« ${q} » n’est pas dans le texte lui-même.`, close);
    return { bar, go() {} };
  }
  paint('found', found.map(f => map.range(f.start, f.end)));
  const groups = [];
  for (let i = 0; i < found.length;) {
    const first = i, words = new Set();
    while (i < found.length && found[i].start - found[first].start < NEAR) for (const w of found[i++].which) words.add(w);
    groups.push({ start: found[first].start, end: found[i - 1].end, words: words.size });
  }
  const best = Math.max(...groups.map(g => g.words));
  const passages = groups.filter(g => g.words === best);
  let current = nearest();
  /** Starts at the passage shown in the results. Only letters are compared: the stored text has other spaces and hyphens. */
  function nearest() {
    if (!excerpt) return 0;
    const letters = s => s.replace(/[^\p{L}\p{N}]/gu, '');
    const at = letters(map.content).indexOf(letters(excerpt));
    if (at < 0) return 0;
    let left = at + letters(excerpt.split('\x01')[0]).length, position = 0;
    for (const m of map.content.matchAll(/[\p{L}\p{N}]/gu)) if ((left -= m[0].length) < 0) { position = m.index; break; }
    return passages.reduce((a, p, i) => Math.abs(p.start - position) < Math.abs(passages[a].start - position) ? i : a, 0);
  }
  const position = h('span', { role: 'status' });
  const go = () => {
    position.textContent = `Passage ${current + 1} sur ${passages.length}`;
    show(map.range(passages[current].start, passages[current].end));
  };
  const step = by => () => { current = (current + by + passages.length) % passages.length; go(); };
  bar.append(h('button', { type: 'button', onclick: step(-1) }, 'Précédent'), position, h('button', { type: 'button', onclick: step(1) }, 'Suivant'), close);
  return { bar, go };
}

let onSelection;
document.addEventListener('selectionchange', () => onSelection?.());

let savePosition;
addEventListener('scroll', () => savePosition?.(), { passive: true });

async function read(id, isCurrent, params) {
  const q = params.get('q')?.trim();
  const [doc, notes, [excerpt]] = await Promise.all([api(`docs/${id}`), api(`notes?doc=${id}`), q ? api(`excerpts?q=${encodeURIComponent(q)}&ids=${id}`) : []]);
  if (!isCurrent()) return;
  document.title = `${doc.title} | Ronéo`;
  const text = h('div', { className: 'text', lang: doc.lang });
  text.innerHTML = doc.html; // sanitised by the server with DOMPurify
  text.addEventListener('click', e => {
    const href = e.target.closest('a')?.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    if (href.startsWith('#')) document.getElementById(href.slice(1))?.scrollIntoView();
    else window.open(href, '_blank', 'noopener');
  });
  const headings = [...text.querySelectorAll('h1, h2, h3')].filter(el => el.textContent.trim());
  const toc = headings.length > 2 && h('details', { className: 'toc' }, h('summary', {}, 'Sommaire'), h('ol', {}, headings.map(el =>
    h('li', { className: el.tagName === 'H3' ? 'sub' : '' }, h('a', { href: location.hash, onclick: e => { e.preventDefault(); el.scrollIntoView(); } }, el.textContent)))));
  const shelves = await shelving(doc);
  if (!isCurrent()) return;
  const { bar, go, store } = bookmarking(doc, text);
  const map = textMap(text);
  const passages = annotating(doc, text, map, notes);
  const search = q && finding(q, map, excerpt?.text);
  const dock = h('div', { className: 'dock' }, search && search.bar, passages.bar, bar);
  // The browser's PDF viewer does not reveal its current page, so the reader types it.
  const pageField = h('input', { type: 'number', min: 1, step: 1, value: doc.page ?? '' });
  const pages = doc.pdf ? h('div', { hidden: true },
    h('form', { className: 'actions page-mark', onsubmit: attempt(async e => {
      e.preventDefault();
      await store({ page: pageField.value ? Number(pageField.value) : null });
      say(doc.page ? `Marque-page posé à la page ${doc.page}` : 'Marque-page retiré');
    }) }, h('label', {}, 'Je me suis arrêté à la page', pageField), h('button', {}, 'Enregistrer')),
    h('iframe', { className: 'pages', title: `Pages de ${doc.title}` })) : null;
  const toggle = pages && h('button', { type: 'button', onclick: () => {
    savePosition = null;
    pages.hidden = !pages.hidden;
    const frame = $('iframe', pages); // loaded once visible: a hidden viewer ignores #page
    if (!frame.src) frame.src = `/pdf/${doc.id}${doc.page ? `#page=${doc.page}` : ''}`;
    text.hidden = dock.hidden = !pages.hidden;
    toggle.textContent = pages.hidden ? 'Voir les pages d’origine' : 'Voir le texte';
    if (pages.hidden) track();
  } }, 'Voir les pages d’origine');
  const remove = h('button', { type: 'button', onclick: attempt(async () => {
    const n = passages.count();
    if (!confirm(`Supprimer « ${doc.title} » de la bibliothèque${n ? `, avec ${count(n, 'note')}` : ''} ?`)) return;
    await api(`docs/${id}`, { method: 'DELETE' });
    localStorage.removeItem(`position:${id}`);
    say('Texte supprimé');
    location.hash = '#/';
  }) }, 'Supprimer');
  const article = h('article', { className: 'reader' }, h('header', {},
    h('h1', { lang: doc.lang }, doc.title),
    h('p', {}, doc.authors.join(', ')),
    h('p', { className: 'muted' }, [doc.source, duration(doc.words)].filter(Boolean).join('. ')),
    h('div', { className: 'actions' }, toggle, h('button', { type: 'button', onclick: () => edit(doc) }, 'Modifier la fiche'),
      doc.words > 0 && h('button', { type: 'button', onclick: attempt(() => saveEpub({ doc: id }, doc.title)) }, 'Exporter en EPUB'), remove,
      doc.url && h('a', { href: doc.url, target: '_blank', rel: 'noopener' }, 'Page d’origine')), shelves, toc, passages.panel), text);
  app.replaceChildren(article, ...(pages ? [pages] : []), dock);
  onSelection = passages.select;

  // Position is stored relative to the text height, so it survives a change of font or size.
  const key = `position:${id}`;
  const track = () => {
    let timer;
    savePosition = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (isCurrent() && !text.hidden) localStorage[key] = -text.getBoundingClientRect().top / text.offsetHeight; }, 300);
    };
  };
  await document.fonts.ready;
  if (!isCurrent()) return;
  const saved = Number(localStorage[key]);
  const note = passages.find(Number(params.get('note')));
  if (note) passages.goTo(note);
  else if (search) search.go();
  else if (saved > 0) scrollTo(0, text.offsetTop + saved * text.offsetHeight);
  else if (doc.mark != null) go();
  track();
  if (pages && !doc.words) toggle.click();
}

async function edit(doc) {
  const dialog = $('#edit');
  const fields = $('form', dialog).elements;
  fields.title.value = doc.title;
  fields.authors.value = doc.authors.join(', ');
  fields.tags.value = doc.tags.join(', ');
  dialog.returnValue = '';
  dialog.onclose = attempt(async () => {
    if (dialog.returnValue !== 'save') return;
    await api(`docs/${doc.id}`, { method: 'PATCH', json: { title: fields.title.value, authors: list(fields.authors.value), tags: list(fields.tags.value) } });
    say('Fiche enregistrée');
    route();
  });
  dialog.showModal();
  const docs = await api('docs').catch(() => []);
  $('#all-authors').replaceChildren(...[...new Set(docs.flatMap(d => d.authors))].map(value => h('option', { value })));
}

/* Notes */
async function notesPage(isCurrent) {
  const notes = await api('notes');
  if (!isCurrent()) return;
  if (!notes.length) {
    return app.replaceChildren(h('div', { className: 'empty' }, h('h1', {}, 'Aucune note'),
      h('p', {}, 'Dans un texte, sélectionnez un passage puis choisissez « Surligner » ou « Annoter ».')));
  }
  const total = h('p', { className: 'muted', role: 'status' });
  const items = h('div');
  const input = h('input', { type: 'search', placeholder: 'Chercher dans les notes', oninput: draw });
  input.setAttribute('aria-label', 'Chercher dans les notes');
  function draw() {
    const words = plain(input.value).split(/\s+/);
    const found = notes.filter(n => { const all = plain([n.quote, n.body, n.title, ...n.authors].join(' ')); return words.every(w => all.includes(w)); });
    total.textContent = found.length ? count(found.length, 'note') : 'Aucune note ne correspond.';
    items.replaceChildren(...[...Map.groupBy(found, n => n.doc)].map(([doc, group]) => h('section', {},
      h('h2', {}, h('a', { href: `#/lire/${doc}` }, group[0].title)), h('p', { className: 'muted' }, group[0].authors.join(', ')),
      group.map(n => h('article', {}, h('blockquote', {}, n.quote), n.body && h('p', { className: 'note-body' }, n.body),
        h('div', { className: 'actions' }, h('a', { href: `#/lire/${doc}?note=${n.id}` }, 'Lire dans le texte'),
          h('button', { type: 'button', className: 'tag', onclick: () => openNote(n, route) }, 'Ouvrir'),
          h('button', { type: 'button', className: 'tag', onclick: () => cite(n) }, 'Copier la citation')))))));
  }
  draw();
  app.replaceChildren(h('div', { className: 'notes' }, h('h1', {}, 'Notes'), h('div', { className: 'tools' }, input), total, items));
}

/* Routing */
let visit = 0;
async function route() {
  const mine = ++visit;
  const isCurrent = () => mine === visit;
  savePosition = onSelection = null;
  paint('notes', []);
  paint('found', []);
  if (form.matches(':popover-open')) form.hidePopover();
  document.title = 'Ronéo';
  const [path, query] = location.hash.slice(1).split('?');
  const id = path.match(/^\/lire\/(\d+)$/)?.[1];
  const adding = path === '/ajouter';
  for (const a of document.querySelectorAll('.bar nav a')) a.ariaCurrent = a.hash === (id ? '' : `#${path || '/'}`) ? 'page' : null;
  scrollTo(0, 0);
  try {
    if (id) await read(id, isCurrent, new URLSearchParams(query));
    else if (path === '/notes') await notesPage(isCurrent);
    else if (adding) await add(new URLSearchParams(query), isCurrent);
    else await library();
  } catch (e) {
    if (isCurrent()) app.replaceChildren(h('p', { role: 'alert' }, e.message));
  }
}
addEventListener('hashchange', route);
route();
