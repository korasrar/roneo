// Copies the library to a dated folder. Safe while the application is running.
import { cp, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { db, pdfPath } from './store.js';

const dir = process.argv[2];
if (!dir) {
  console.error('Usage : npm run backup -- <dossier>');
  process.exit(1);
}

const target = path.resolve(dir, `roneo-${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}`);
const partial = `${target}.partiel`; // renamed at the end, so that an interrupted copy is never taken for a backup
await mkdir(partial, { recursive: true });
db.prepare('VACUUM INTO ?').run(path.join(partial, 'roneo.db'));
await cp(path.dirname(pdfPath(0)), path.join(partial, 'pdf'), { recursive: true });
await rename(partial, target);
console.log(`${db.prepare('SELECT count(*) AS n FROM doc').get().n} textes sauvegardés dans ${target}`);
