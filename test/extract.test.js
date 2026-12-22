import assert from 'node:assert/strict';
import test from 'node:test';
import { linesToHtml, parseMirrorText, parsePage } from '../extract.js';

const page = (html, url, prefix) => parsePage(Buffer.from(html), 'text/html; charset=utf-8', url, prefix);

test('libcom: metadata, body only, links sorted by kind', () => {
  const p = page(`<main><h1 class="page-title">Titre</h1><div class="node--view-mode-full">
    <div class="field--name-field-author"><a href="/tags/x">Gilles Dauvé</a></div>
    <div class="field--name-field-body"><p>Corps</p><script>alert(1)</script><p onclick="x()"><a href="javascript:x()">l</a></p></div></div>
    <div class="field--name-field-tags"><a href="/tags/si">SI</a><a href="/tags/pdf">PDF</a></div>
    <a href="/article/b">B</a><a href="/user/login">Login</a><div class="comment">Commentaire</div></main>`, 'https://libcom.org/article/a');
  assert.deepEqual([p.title, p.authors, p.tags], ['Titre', ['Gilles Dauvé'], ['SI']]);
  assert.match(p.html, /Corps/);
  assert.doesNotMatch(p.html, /script|onclick|Commentaire/);
  assert.deepEqual(p.links.map(l => [l.title, l.text]), [['Gilles Dauvé', false], ['SI', false], ['PDF', false], ['B', true]]);
});

test('marxists.org: splits authors, ignores maintainer e-mail, keeps footnote jumps', () => {
  const html = author => `<head><meta name="author" content="${author}"><title>T</title></head><p class="title"><a href="/">MIA</a></p>
    <p>Texte<a href="#n1" name="r1">1</a></p><p><a name="n1">Note</a></p>`;
  const p = page(html('Karl Marx and Frederick Engels'), 'https://www.marxists.org/archive/marx/a.htm', 'c1-');
  assert.deepEqual(p.authors, ['Karl Marx', 'Frederick Engels']);
  assert.match(p.html, /href="#c1-n1"/);
  assert.match(p.html, /id="c1-n1"/);
  assert.doesNotMatch(p.html, /MIA/);
  assert.deepEqual(page(html('x@marxists.org'), 'https://www.marxists.org/francais/lenin/a.htm').authors, ['Lénine']);
});

test('mirror text: header and body', () => {
  const t = parseMirrorText('#title A <em>B</em>\n#author X\n#SORTauthors X, Y\n#SORTtopics t1; t2\n#lang fr\n\n#title not me\n', '<div id="thework"><p>Bonjour</p></div>', 'https://fr.anarchistlibraries.net/library/a-b');
  assert.deepEqual([t.title, t.authors, t.tags, t.lang, t.text, t.deleted], ['A B', ['X', 'Y'], ['t1', 't2'], 'fr', 'Bonjour', false]);
});

test('PDF lines: joins paragraphs across pages, drops headers and page numbers, escapes HTML', () => {
  const line = (text, y, o = {}) => ({ text, x: 50, y, right: 400, h: 10, ...o });
  const pages = [1, 2, 3].map(n => [
    line(`Revue ${n}`, 700),
    ...(n === 1 ? [line('Grand titre', 680, { h: 16 })] : []),
    line(`début ${n} de la révolu-`, 660), line('tion <b> sociale', 648), line('et encore', 636),
    line(String(n), 40),
  ]);
  const html = linesToHtml(pages);
  assert.match(html, /<h2>Grand titre<\/h2>/);
  assert.match(html, /révolution &lt;b&gt; sociale et encore début 2/);
  assert.doesNotMatch(html, /Revue/);
  assert.equal(linesToHtml([[line('Un ........ 3', 90), line('Deux ........ 4', 78)]]), '<p>Un … 3</p>\n<p>Deux … 4</p>');
});

test('infokiosques: metadata, readable PDF, one link per booklet', () => {
  const url = 'https://infokiosques.net/spip.php?page=article&id_article=1';
  const p = page(`<main><div class="cadre-informations"><a href="spip.php?auteur2">Anonyme</a><a href="queer"><strong>Queer</strong> (3)</a></div>
    <h1>Titre</h1><div class="texte"><p>Résumé</p></div><div class="cadre-consulter"><a href="IMG/a.pdf">version cahier</a><a href="IMG/b.pdf">version page par page</a></div></main>`, url);
  assert.deepEqual([p.title, p.authors, p.tags, p.pdfUrl, p.text], ['Titre', ['Anonyme'], ['Queer'], 'https://infokiosques.net/IMG/b.pdf', 'Résumé']);
  const index = page('<main><h1>X</h1><h3><a href="./spip.php?article1">Titre</a></h3><a href="spip.php?page=article&id_article=1">· HTML</a><a href="IMG/a.pdf">· PDF</a><div class="texte">r</div></main>', 'https://infokiosques.net/spip.php?auteur2');
  assert.deepEqual(index.links.map(l => [l.title, l.url]), [['Titre', url]]);
  assert.equal(index.text, '');
});

test('other sites: author, tag and date pages are lists, not texts', () => {
  const p = page('<main><a href="/author/x/">X</a><a href="/2026/08/">Août</a><a href="/2026/08/01/titre/">Titre</a></main>', 'https://a.example/');
  assert.deepEqual(p.links.map(l => l.text), [false, false, true]);
});

test('other sites: site name removed from the title', () => {
  const title = (t, site) => page(`<head><title>${t}</title><meta property="og:site_name" content="${site}"></head><p>x</p>`, 'https://a.example/').title;
  assert.equal(title('Texte - Partie 2 - Le Site', 'Le Site'), 'Texte - Partie 2');
  assert.equal(title('Site : Texte', 'Site'), 'Texte');
  assert.equal(title('Texte - [Fragments]', ''), 'Texte');
});
