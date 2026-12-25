// Writes EPUB 3 books: one text, or several with one chapter each.
import { crc32, deflateRawSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { escapeHtml } from './extract.js';

/** entries: [name, content]. The first one is stored as is: EPUB wants a readable "mimetype" at the start of the file. */
function zip(entries) {
  const files = [], directory = [];
  let offset = 0;
  for (const [i, [name, content]] of entries.entries()) {
    const raw = Buffer.from(content), path = Buffer.from(name);
    const data = i ? deflateRawSync(raw) : raw;
    const common = Buffer.alloc(26); // fields shared by the local header and the directory
    common.writeUInt16LE(20, 0); // version needed
    common.writeUInt16LE(0x0800, 2); // UTF-8 names
    common.writeUInt16LE(i ? 8 : 0, 4);
    common.writeUInt16LE(0x21, 8); // 1 January 1980
    common.writeUInt32LE(crc32(raw), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(raw.length, 18);
    common.writeUInt16LE(path.length, 22);
    files.push(Buffer.from('PK\x03\x04'), common, path, data);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\0', 'latin1'), common, rest, path);
    offset += 30 + path.length + data.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, index, end]);
}

// Control characters are found in some PDF texts and forbidden in XML, even escaped.
const xml = s => escapeHtml(String(s)).replace(/[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '');
const language = lang => /^[a-z]{2,3}(-[a-z\d]{2,8})*$/i.test(lang) ? lang : 'und';
const xhtml = (title, lang, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><title>${xml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
${body}
</html>`;

const STYLE = `body { line-height: 1.5; }
h1, h2, h3 { line-height: 1.2; text-align: left; hyphens: manual; }
p { margin: 0 0 .8em; }
blockquote { margin: 1em 0 1em 1.4em; }
pre { white-space: pre-wrap; }
.source { font-size: .85em; }`;

/** shortcut: one file per text, cut long texts at their headings if e-readers become slow on them. */
function chapter(doc, name) {
  const { window } = new JSDOM(doc.html);
  const { document } = window;
  const { body } = document;
  // E-readers do not load remote images: keep the description and a link.
  for (const img of body.querySelectorAll('img')) {
    const label = `[Image${img.alt ? ` : ${img.alt}` : ''}]`;
    const link = /^https?:/.test(img.src) && !img.closest('a') ? Object.assign(document.createElement('a'), { href: img.src, textContent: label }) : label;
    (img.closest('picture') ?? img).replaceWith(link);
  }
  const ids = new Set();
  for (const el of body.querySelectorAll('[id]')) {
    if (ids.has(el.id) || !/^[^\s\d.-]\S*$/.test(el.id)) el.removeAttribute('id');
    else ids.add(el.id);
  }
  const headings = [...body.querySelectorAll('h1, h2')].filter(el => el.textContent.trim());
  headings.forEach((el, i) => { el.id ||= `titre-${i}`; });
  const header = document.createElement('header');
  header.innerHTML = `<h1>${escapeHtml(doc.title)}</h1><p>${escapeHtml(doc.authors.join(', '))}</p>`
    + (doc.url ? `<p class="source"><a href="${escapeHtml(doc.url)}">${escapeHtml(doc.source)}</a></p>` : '')
    + (doc.words ? '' : '<p>Pages scannées : ce texte ne peut être lu que dans son PDF.</p>');
  body.prepend(header);
  const content = new window.XMLSerializer().serializeToString(body).replace(/[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '');
  window.close();
  return {
    name, title: doc.title, file: xhtml(doc.title, language(doc.lang), content),
    headings: headings.length > 1 ? headings.map(el => ({ title: el.textContent.replace(/\s+/g, ' ').trim(), href: `${name}#${encodeURIComponent(el.id)}` })) : [],
  };
}

export function makeEpub({ id, title, docs }) {
  const chapters = docs.map((doc, i) => chapter(doc, `texte-${i + 1}.xhtml`));
  const langs = [...new Set(docs.map(d => language(d.lang)))];
  const authors = [...new Set(docs.flatMap(d => d.authors))];
  const link = (href, text) => `<a href="${xml(href)}">${xml(text)}</a>`;
  const toc = chapters.map(c => `<li>${link(c.name, c.title)}${c.headings.length ? `<ol>${c.headings.map(t => `<li>${link(t.href, t.title)}</li>`).join('')}</ol>` : ''}</li>`).join('\n');
  return zip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`],
    ['book/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">${xml(id)}</dc:identifier>
<dc:title>${xml(title)}</dc:title>
${langs.map(l => `<dc:language>${l}</dc:language>`).join('\n')}
${authors.map(a => `<dc:creator>${xml(a)}</dc:creator>`).join('\n')}
<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="style" href="style.css" media-type="text/css"/>
${chapters.map((c, i) => `<item id="t${i}" href="${c.name}" media-type="application/xhtml+xml"/>`).join('\n')}
</manifest>
<spine>${chapters.length > 1 ? '<itemref idref="nav"/>' : ''}${chapters.map((_, i) => `<itemref idref="t${i}"/>`).join('')}</spine>
</package>`],
    ['book/style.css', STYLE],
    ['book/nav.xhtml', xhtml(title, 'fr', `<body><nav epub:type="toc"><h1>${xml(title)}</h1><ol>${toc}</ol></nav></body>`)],
    ...chapters.map(c => [`book/${c.name}`, c.file]),
  ]);
}
