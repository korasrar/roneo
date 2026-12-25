import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import createDOMPurify from 'dompurify';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const purify = createDOMPurify(new JSDOM('').window);
const ALLOWED = {
  ALLOWED_TAGS: ('p br hr h1 h2 h3 h4 h5 h6 a em i strong b u s sup sub small blockquote q cite pre code ul ol li dl dt dd ' +
    'table thead tbody tfoot tr th td caption figure figcaption picture img div span section').split(' '),
  ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'id', 'colspan', 'rowspan', 'start', 'lang', 'dir'],
};

const clean = s => (s ?? '').replace(/\s+/g, ' ').trim();
const texts = nodes => [...new Set([...nodes].map(n => clean(n.textContent)).filter(Boolean))];
const noHash = url => url.split('#')[0];
const escapeHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// marxists.org/francais puts the maintainer's e-mail in <meta author>, so the author comes from the path.
const MIA_AUTHORS = { marx: 'Karl Marx', engels: 'Friedrich Engels', lenin: 'Lénine', trotsky: 'Léon Trotsky', luxembur: 'Rosa Luxemburg' };

function miaAuthors(doc, url) {
  const meta = clean(doc.querySelector('meta[name="author" i]')?.content);
  if (meta && !meta.includes('@')) return meta.split(/\s*(?:,|;|&|\band\b|\bet\b)\s*/).filter(Boolean);
  const slug = url.pathname.match(/^\/(?:archive|francais)\/([^/.]+)\//)?.[1];
  return slug ? [MIA_AUTHORS[slug] ?? slug[0].toUpperCase() + slug.slice(1)] : [];
}

const SITES = [
  {
    test: (doc, url) => /(^|\.)libcom\.org$/.test(url.hostname),
    title: doc => doc.querySelector('h1.page-title'),
    authors: doc => texts(doc.querySelectorAll('.field--name-field-author a')),
    tags: doc => texts(doc.querySelectorAll('.field--name-field-tags a')).filter(t => t !== 'PDF'),
    body: doc => doc.querySelectorAll('.node--view-mode-full .field--name-field-introduction, .node--view-mode-full .field--name-field-body'),
    pdf: doc => doc.querySelector('.field--name-field-files a[href$=".pdf" i]')?.href,
    linkRoot: doc => doc.querySelector('main'),
    isText: u => /^\/(article|library|history|blog|book|news)\/./.test(u.pathname),
    isList: u => /^\/(tags|collections|recent)(\/|$)/.test(u.pathname),
  },
  {
    // AmuseWiki powers theanarchistlibrary.org and its sister sites in every language.
    test: doc => doc.querySelector('#amw-main-layout-column'),
    title: doc => doc.querySelector('#text-title'),
    authors: doc => texts(doc.querySelectorAll('#authors a')),
    tags: doc => texts(doc.querySelectorAll('#topics a')),
    body: doc => doc.querySelectorAll('#thework'),
    linkRoot: doc => doc.querySelector('#amw-main-layout-column'),
    isText: u => /^\/library\/[^/.]+$/.test(u.pathname),
    isList: u => /^\/(category|latest)\/./.test(u.pathname),
  },
  {
    test: (doc, url) => /(^|\.)marxists\.org$/.test(url.hostname),
    authors: miaAuthors,
    tags: doc => clean(doc.querySelector('meta[name="classification" i]')?.content).toLowerCase().split(/\s*[,;]\s*/).filter(Boolean),
    body: doc => {
      doc.querySelectorAll('p.title, p.footer, p.link, p.updat, a:has(> img)').forEach(n => n.remove());
      doc.querySelectorAll('table').forEach(t => clean(t.textContent) || t.remove());
      doc.querySelectorAll('body > blockquote').forEach(b => b.replaceWith(...b.childNodes)); // page margin, not a quotation
      return [doc.body];
    },
    linkRoot: doc => doc.body,
    skipLink: (a, u) => a.closest('p.title, p.footer') || /^\/(\w+\/)?(admin|glossary|css|img)\//i.test(u.pathname),
  },
  {
    test: (doc, url) => /(^|\.)infokiosques\.net$/.test(url.hostname),
    title: doc => doc.querySelector('main h1') ?? doc.querySelector('main h3') ?? doc.querySelector('main .rubrique'),
    authors: doc => texts(doc.querySelectorAll('.cadre-informations a[href*="?auteur"]')),
    tags: doc => texts(doc.querySelectorAll('.cadre-informations a:not([href*="spip.php"]) strong')),
    body: doc => doc.querySelector('.cadre-informations') || !doc.querySelector('main h3 a') ? doc.querySelectorAll('main .texte') : [],
    // The booklet version has its pages shuffled for folding: only "page par page" can be read on screen.
    pdf: doc => [...doc.querySelectorAll('.cadre-consulter a[href$=".pdf" i]')].sort((a, b) => /page par page/i.test(b.textContent) - /page par page/i.test(a.textContent))[0]?.href,
    linkRoot: doc => doc.querySelector('main'),
    skipLink: a => /^\s*·/.test(a.textContent) || Boolean(a.closest('.cadre-consulter') && !/\.pdf$/i.test(a.pathname)),
    canonical: u => {
      const id = u.search.match(/^\?article(\d+)$/)?.[1];
      if (id) u.search = `?page=article&id_article=${id}`;
    },
    isText: u => /[?&]id_article=\d/.test(u.search),
    isList: u => !/id_article=|page=(backend|recherche)/.test(u.search) && !u.pathname.startsWith('/IMG/'),
  },
  {
    test: (doc, url) => /(^|\.)wikisource\.org$/.test(url.hostname),
    title: doc => doc.querySelector('#firstHeading'),
    authors: doc => texts(doc.querySelectorAll('.headertemplate-author a')),
    tags: doc => texts(doc.querySelectorAll('#mw-normal-catlinks li a')).filter(t => !/^(Textes? |Bon pour export|Pages? )|^(Articles|Livres) de \d/.test(t)),
    body: doc => {
      doc.querySelectorAll('.ws-noexport, .mw-editsection, .pagenum, .ws-pagenum').forEach(n => n.remove());
      if (doc.querySelector('.mw-category')) return [];
      const pages = doc.querySelectorAll('.prp-pages-output');
      return pages.length ? pages : doc.querySelectorAll('.mw-parser-output');
    },
    linkRoot: doc => doc.querySelector('#mw-content-text'),
    isText: u => /^\/wiki\/[^:]+$/.test(decodeURIComponentSafe(u.pathname)),
    isList: u => /^\/wiki\/(Catégorie|Category|Auteur|Author|Portail|Portal):/.test(decodeURIComponentSafe(u.pathname)) || u.searchParams.has('pagefrom'),
  },
];

function genericTitle(doc) {
  const og = name => clean(doc.querySelector(`meta[property="og:${name}"]`)?.content);
  const title = og('title') || clean(doc.title);
  const site = og('site_name');
  if (site && title.startsWith(`${site} : `)) return title.slice(site.length + 3);
  // "Text - Site", "Text | Site", "Text - [Site]"
  return (site && title.endsWith(site) ? title.slice(0, -site.length).replace(/\s*[-–—|:•]\s*$/, '') : title)
    .replace(/\s+(\||- (?=\[))[^|]*$/, '') || title;
}

const GENERIC = {
  authors: doc => {
    const a = clean(doc.querySelector('meta[name="author" i]')?.content);
    return a && !/@|https?:/.test(a) ? [a] : texts(doc.querySelectorAll('a[rel~="author"], .field-name-field-auteurs a'));
  },
  tags: doc => {
    const tags = texts(doc.querySelectorAll('a[rel~="tag"]'));
    return tags.length <= 15 ? tags : []; // more means an index page listing the tags of many texts
  },
  body: doc => {
    const article = new Readability(doc).parse();
    if (!article?.content) return [];
    const div = doc.createElement('div');
    div.innerHTML = article.content;
    return [div];
  },
  linkRoot: doc => doc.querySelector('main') ?? doc.body,
  // Author, tag, date and page-number addresses used by WordPress and similar sites.
  isText: u => !/^\/(author|category|categories|tags?|page|languages)\/|^\/\d{4}(\/\d{2}){0,2}\/?$/.test(u.pathname),
  isList: () => true,
};

/** Links only, optionally from one part of the page. */
export function parseLinks(buffer, contentType, pageUrl, rootSelector) {
  const { document: doc } = new JSDOM(buffer, { url: pageUrl, contentType }).window;
  const url = new URL(pageUrl);
  const site = SITES.find(s => s.test(doc, url)) ?? GENERIC;
  return linkMap(doc, url, rootSelector ? { ...site, linkRoot: () => doc.querySelector(rootSelector) } : site);
}

const collectLinks = (doc, url, site) => linkMap(doc, url, site).map(({ names, ...link }) => link);

/** names: every wording used for the same address, such as Marx and Engels sharing one page. */
function linkMap(doc, url, site) {
  const found = new Map();
  for (const a of site.linkRoot(doc)?.querySelectorAll('a[href], area[href]') ?? []) {
    for (const n of a.querySelectorAll('.badge')) n.textContent = `(${clean(n.textContent)})`;
    const title = clean((a.querySelector('h2') ?? a).textContent) || clean(a.getAttribute('alt')) || clean(a.querySelector('img')?.alt);
    const u = URL.parse(a.href);
    if (!title || !/^https?:$/.test(u?.protocol) || u.searchParams.has('share')) continue;
    u.hash = '';
    site.canonical?.(u);
    const href = u.href;
    if (href === noHash(url.href)) continue;
    if (found.has(href)) { found.get(href).names.add(title); continue; }
    const pdf = /\.pdf$/i.test(u.pathname);
    if (/\.(jpe?g|png|gif|epub|mobi|prc|docx?|zip|mp3|muse|tex)$/i.test(u.pathname)) continue;
    if (u.hostname !== url.hostname && !pdf) continue;
    if (site.skipLink?.(a, u)) continue;
    const text = pdf || !site.isText || site.isText(u);
    const list = !pdf && (!site.isList || site.isList(u));
    if (text || list) found.set(href, { url: href, title, names: new Set([title]), text, list, menu: Boolean(a.closest('nav, aside, footer, [role=navigation]')) });
  }
  return [...found.values()];
}

/** Keeps footnote jumps working inside the reader; the prefix avoids id clashes between merged chapters. */
function rewriteUrls(root, pageUrl, prefix) {
  for (const el of root.querySelectorAll('[id], a[name]')) el.id = prefix + (el.id || el.getAttribute('name'));
  for (const a of root.querySelectorAll('a[href]')) {
    const [base, hash] = a.href.split('#');
    a.setAttribute('href', hash !== undefined && base === noHash(pageUrl) ? '#' + prefix + decodeURIComponentSafe(hash) : a.href);
  }
  for (const img of root.querySelectorAll('img[src]')) img.setAttribute('src', img.src.replace(/^http:/, 'https:'));
}

/** Old sites encode accents in Latin-1 (%E9), which decodeURIComponent rejects and unescape reads. */
export function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return unescape(s); }
}

export function parsePage(buffer, contentType, pageUrl, prefix = 'd-') {
  const { document: doc } = new JSDOM(buffer, { url: pageUrl, contentType }).window;
  const url = new URL(pageUrl);
  const site = SITES.find(s => s.test(doc, url)) ?? GENERIC;
  const page = {
    title: clean(site.title?.(doc)?.textContent) || genericTitle(doc) || pageUrl,
    authors: site.authors(doc, url),
    tags: site.tags(doc),
    lang: doc.documentElement.lang || (url.pathname.startsWith('/francais/') ? 'fr' : ''),
    pdfUrl: site.pdf?.(doc),
    links: collectLinks(doc, url, site),
  };
  const root = doc.createElement('div');
  root.append(...site.body(doc));
  return { ...page, ...finish(root, page.title, pageUrl, prefix) };
}

function finish(root, title, pageUrl, prefix) {
  const h1 = root.querySelector('h1');
  if (h1 && clean(h1.textContent) === title) h1.remove();
  root.querySelectorAll('script, style, noscript').forEach(n => n.remove());
  rewriteUrls(root, pageUrl, prefix);
  return { html: purify.sanitize(root.innerHTML, ALLOWED), text: clean(root.textContent) };
}

/** An AmuseWiki mirror stores each text as a .muse source (metadata header) next to a .bare.html rendering. */
export function parseMirrorText(muse, bareHtml, pageUrl) {
  const header = {};
  for (const line of muse.split(/\r?\n/)) {
    const m = line.match(/^#(\w+)\s*(.*)$/);
    if (m) header[m[1].toLowerCase()] ??= m[2].replace(/<[^>]+>/g, '').trim();
    else if (line.trim()) break;
  }
  const list = v => (v ?? '').split(/\s*[,;]\s*/).filter(Boolean);
  const title = clean(header.title) || pageUrl.split('/').at(-1);
  const { document: doc } = new JSDOM(bareHtml, { url: pageUrl }).window;
  return {
    title,
    authors: list(header.sortauthors ?? header.authors ?? header.author),
    tags: list(header.sorttopics ?? header.topics),
    lang: header.lang ?? '',
    deleted: 'deleted' in header,
    ...finish(doc.body, title, pageUrl, 'd-'),
  };
}

const median = list => list.toSorted((a, b) => a - b)[list.length >> 1] ?? 0;

/** Turns positioned PDF lines ({text, x, y, right, h} per page) into flowing paragraphs. */
export function linesToHtml(pages) {
  // Running headers and page numbers: the same first or last line, ignoring digits, on several pages.
  const key = l => l.text.replace(/[\divxlc]+/gi, '').replace(/\W+/g, ' ').trim() || '#';
  const counts = new Map();
  for (const p of pages) for (const l of new Set([p[0], p.at(-1)])) if (l) counts.set(key(l), (counts.get(key(l)) ?? 0) + 1);
  const isFurniture = l => l && (/^\W*\d+\W*$/.test(l.text) || counts.get(key(l)) >= 3);
  pages = pages.map(p => {
    p = [...p];
    if (isFurniture(p[0])) p.shift();
    if (isFurniture(p.at(-1))) p.pop();
    // Dotted leaders mark a table of contents entry, which always stands alone.
    return p.map(l => {
      const text = l.text.replace(/(\s*[.…]){5,}\s*/g, ' … ');
      return { ...l, text, leader: text !== l.text };
    });
  });

  const all = pages.flat();
  const size = median(all.map(l => l.h));
  const right = median(all.map(l => l.right));
  const gap = median(pages.flatMap(p => p.slice(1).map((l, i) => p[i].y - l.y)).filter(g => g > 0));
  const blocks = [];
  let prev;
  for (const page of pages) {
    page.forEach((line, i) => {
      const heading = line.h > size * 1.2;
      const last = blocks.at(-1);
      const ended = prev && /[.!?:…»”"]\s*\d*$/.test(prev.text);
      const jump = i === 0 || prev.y - line.y < 0; // new page or column: vertical distance means nothing
      const breaks = !last || heading !== last.heading || prev.leader
        || (!jump && prev.y - line.y > gap * 1.4)
        || (!heading && !jump && line.x > prev.x + size * 0.8 && ended)
        || (!heading && ended && prev.right < right - size * 3);
      if (breaks) blocks.push({ heading, text: line.text });
      else if (/\p{L}[-\u00AD]$/u.test(last.text) && /^\p{Ll}/u.test(line.text)) last.text = last.text.slice(0, -1) + line.text;
      else last.text += ' ' + line.text;
      prev = line;
    });
  }
  return blocks.map(b => b.heading ? `<h2>${escapeHtml(b.text)}</h2>` : `<p>${escapeHtml(b.text)}</p>`).join('\n');
}

export async function parsePdf(buffer) {
  const task = getDocument({ data: new Uint8Array(buffer), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const { info } = await pdf.getMetadata();
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const lines = [];
      let line;
      for (const it of (await page.getTextContent()).items) {
        if (it.str.trim()) {
          line ??= { text: '', x: it.transform[4], y: it.transform[5], h: 0 };
          line.h = Math.max(line.h, it.height);
          line.right = it.transform[4] + it.width;
        }
        if (line) line.text += it.str;
        if (it.hasEOL && line) { lines.push({ ...line, text: clean(line.text) }); line = undefined; }
      }
      if (line) lines.push({ ...line, text: clean(line.text) });
      pages.push(lines);
      page.cleanup();
    }
    const html = linesToHtml(pages);
    const title = clean(info.Title);
    return {
      // Word processors often leave a file name here.
      title: /^$|untitled|microsoft word|\.\w{2,5}$/i.test(title) ? '' : title,
      authors: clean(info.Author) ? [clean(info.Author)] : [],
      html,
      text: clean(pages.flat().map(l => l.text).join(' ')),
    };
  } finally {
    await task.destroy();
  }
}

export { escapeHtml };
