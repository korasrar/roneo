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

// Added in 1.2: lists exist on their own. A text is in at most one "exclusive" list (À lire, Lu), whatever its name becomes.
if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'list'").get()) {
  db.exec(`
    BEGIN;
    CREATE TABLE list (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, exclusive INTEGER NOT NULL DEFAULT 0);
    INSERT INTO list (name, exclusive) VALUES ('À lire', 1), ('Lu', 1);
    INSERT OR IGNORE INTO list (name) SELECT DISTINCT value FROM doc, json_each(doc.lists);
    COMMIT;
  `);
}

// Added in 1.5. start and end count characters in the text, whose HTML never changes once saved.
db.exec(`
  CREATE TABLE IF NOT EXISTS note (
    id INTEGER PRIMARY KEY, doc INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
    quote TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', added TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS note_doc ON note (doc, start);
`);

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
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
  const id = transaction(() => {
    const id = Number(db.prepare('INSERT INTO doc (url, source, title, authors, tags, lang, html, words, pdf) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(url, source, title, JSON.stringify(authors), JSON.stringify(tags), lang, html, words, pdf ? 1 : 0).lastInsertRowid);
    db.prepare('INSERT INTO fts (rowid, title, authors, text) VALUES (?,?,?,?)').run(id, title, authors.join(', '), text);
    return id;
  });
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
  db.prepare('DELETE FROM note WHERE doc = ?').run(id);
  db.prepare('DELETE FROM fts WHERE rowid = ?').run(id);
  db.prepare('DELETE FROM doc WHERE id = ?').run(id);
}

export const allLists = () => db.prepare('SELECT name FROM list ORDER BY id').all().map(l => l.name);
export const createList = name => db.prepare('INSERT OR IGNORE INTO list (name) VALUES (?)').run(name);

/** Creates missing lists and keeps only the newly chosen exclusive one. */
export function chooseLists(before, after) {
  after.forEach(createList);
  const exclusive = db.prepare('SELECT name FROM list WHERE exclusive = 1').all().map(l => l.name);
  const winner = after.findLast(name => exclusive.includes(name) && !before.includes(name));
  return winner ? after.filter(name => name === winner || !exclusive.includes(name)) : after;
}

/** Renames a list in every text; without a new name, deletes it. Renaming to an existing name merges the two. */
export function changeList(name, newName) {
  if (!db.prepare('SELECT 1 FROM list WHERE name = ?').get(name)) throw new UserError('Cette liste n’existe plus.', 404);
  if (name === newName) return;
  transaction(() => {
    if (newName && !db.prepare('SELECT 1 FROM list WHERE name = ?').get(newName)) db.prepare('UPDATE list SET name = ? WHERE name = ?').run(newName, name);
    else db.prepare('DELETE FROM list WHERE name = ?').run(name);
    const write = db.prepare('UPDATE doc SET lists = ? WHERE id = ?');
    for (const doc of db.prepare("SELECT id, lists FROM doc WHERE lists <> '[]'").all()) {
      const lists = JSON.parse(doc.lists);
      if (!lists.includes(name)) continue;
      const rest = lists.filter(l => l !== name);
      write.run(JSON.stringify(newName ? chooseLists(rest, [...new Set([...rest, newName])]) : rest), doc.id);
    }
  });
}
