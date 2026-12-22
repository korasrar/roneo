// Imports a folder extracted from the Anarchist Library torrent. Safe to interrupt and run again.
import { glob, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseMirrorText } from './extract.js';
import { findByUrl, save } from './store.js';

const HOSTS = { en: 'theanarchistlibrary.org', fr: 'fr.anarchistlibraries.net' };
const { values, positionals: [dir] } = parseArgs({ allowPositionals: true, options: { lang: { type: 'string', default: 'fr,en' } } });
const langs = values.lang.split(',');
if (!dir || langs.some(l => !HOSTS[l])) {
  console.error('Usage : npm run import-torrent -- <dossier> [--lang=fr,en]');
  process.exit(1);
}

const count = { importés: 0, 'déjà présents': 0, 'autre langue ou retirés': 0, 'en erreur': 0 };
for await (const file of glob('**/*.bare.html', { cwd: dir })) {
  const base = path.join(dir, file.slice(0, -'.bare.html'.length));
  try {
    const muse = await readFile(`${base}.muse`, 'utf8');
    const lang = muse.match(/^#lang\s+(\w+)/m)?.[1] ?? 'en';
    const url = langs.includes(lang) && `https://${HOSTS[lang]}/library/${path.basename(base)}`;
    if (!url) count['autre langue ou retirés']++;
    else if (findByUrl(url)) count['déjà présents']++;
    else {
      const { deleted, ...doc } = parseMirrorText(muse, await readFile(`${base}.bare.html`, 'utf8'), url);
      if (deleted || !doc.text) count['autre langue ou retirés']++;
      else {
        await save({ ...doc, url, source: HOSTS[lang] });
        if (++count.importés % 100 === 0) console.log(`${count.importés} textes importés…`);
      }
    }
  } catch (e) {
    count['en erreur']++;
    console.error(`${file} : ${e.message}`);
  }
}
console.log(Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', '));
