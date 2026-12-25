import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';

const dir = mkdtempSync(path.join(os.tmpdir(), 'roneo-'));
process.env.RONEO_DATA = path.join(dir, 'data');
const { db, save } = await import('../store.js');
after(() => { db.close(); rmSync(dir, { recursive: true }); });

test('backup: complete copy while the library is open', async () => {
  const doc = await save({ source: 's', title: 'Été', authors: [], tags: [], html: '<p>x</p>', text: 'camarade' }, Buffer.from('%PDF-'));
  const dest = path.join(dir, 'copies');
  execFileSync(process.execPath, [path.join(import.meta.dirname, '../backup.js'), dest]);
  const [name, ...others] = readdirSync(dest);
  assert.match(name, /^roneo-[\dT-]+$/);
  assert.deepEqual(others, []);
  assert.equal(readFileSync(path.join(dest, name, 'pdf', `${doc.id}.pdf`), 'utf8'), '%PDF-');
  const copy = new DatabaseSync(path.join(dest, name, 'roneo.db'), { readOnly: true });
  assert.equal(copy.prepare('SELECT title FROM doc').get().title, 'Été');
  assert.equal(copy.prepare("SELECT rowid AS id FROM fts WHERE fts MATCH 'camarade'").get().id, doc.id);
  copy.close();
});
