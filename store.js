import { mkdirSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA = process.env.RONEO_DATA ?? path.join(import.meta.dirname, 'data');

mkdirSync(path.join(DATA, 'pdf'), { recursive: true });
export const db = new DatabaseSync(path.join(DATA, 'roneo.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS doc (
    id INTEGER PRIMARY KEY, url TEXT UNIQUE, source TEXT NOT NULL, title TEXT NOT NULL,
    authors TEXT NOT NULL, tags TEXT NOT NULL, lang TEXT NOT NULL DEFAULT '',
    html TEXT NOT NULL, words INTEGER NOT NULL, pdf INTEGER NOT NULL DEFAULT 0,
    added TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(title, authors, text, tokenize = 'unicode61 remove_diacritics 2');
`);

// Columns added since 1.0.
const columns = new Set(db.prepare('PRAGMA table_info(doc)').all().map(c => c.name));
for (const [name, type] of [['lists', "TEXT NOT NULL DEFAULT '[]'"], ['mark', 'REAL'], ['page', 'INTEGER']]) {
  if (!columns.has(name)) db.exec(`ALTER TABLE doc ADD COLUMN ${name} ${type}`);
}

export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export const pdfPath = id => path.join(DATA, 'pdf', `${id}.pdf`);

export const META = 'id, url, source, title, authors, tags, lang, words, pdf, added, lists, mark, page';
export const inflate = row => row && { ...row, authors: JSON.parse(row.authors), tags: JSON.parse(row.tags), lists: JSON.parse(row.lists) };
export const getDoc = (id, cols = META) => {
  const doc = inflate(db.prepare(`SELECT ${cols} FROM doc WHERE id = ?`).get(id));
  if (!doc) throw new UserError('Ce texte n’est plus dans la bibliothèque.', 404);
  return doc;
};
export const findByUrl = url => inflate(db.prepare(`SELECT ${META} FROM doc WHERE url = ?`).get(url));

export async function save({ url = null, source, title, authors, tags, lang = '', html, text }, pdf) {
  const words = text ? text.split(/\s+/).length : 0;
  db.exec('BEGIN');
  let id;
  try {
    id = Number(db.prepare('INSERT INTO doc (url, source, title, authors, tags, lang, html, words, pdf) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(url, source, title, JSON.stringify(authors), JSON.stringify(tags), lang, html, words, pdf ? 1 : 0).lastInsertRowid);
    db.prepare('INSERT INTO fts (rowid, title, authors, text) VALUES (?,?,?,?)').run(id, title, authors.join(', '), text);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  if (pdf) {
    try {
      await writeFile(pdfPath(id), pdf);
    } catch (e) {
      remove(id);
      throw e;
    }
  }
  return getDoc(id);
}

export function remove(id) {
  db.prepare('DELETE FROM fts WHERE rowid = ?').run(id);
  db.prepare('DELETE FROM doc WHERE id = ?').run(id);
}
