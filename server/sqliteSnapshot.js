import { DatabaseSync } from 'node:sqlite';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

export function readSqliteSnapshot(directory) {
  const filename = path.join(directory, 'validation.sqlite');
  if (!existsSync(filename)) throw new Error('The source SQLite database does not exist.');
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('BEGIN');
    const records = db.prepare('SELECT * FROM records ORDER BY id').all()
      .map((row) => ({ ...row, data: JSON.parse(row.data) }));
    const attachments = db.prepare('SELECT * FROM attachments').all();
    const settings = JSON.parse(db.prepare('SELECT data FROM settings WHERE id=1').get().data);
    const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='records'").get()?.seq || 0;
    for (const file of attachments) {
      const target = path.join(directory, 'uploads', file.stored_name);
      if (/[\\/]/.test(file.stored_name) || ['.', '..'].includes(file.stored_name) || !existsSync(target) || !statSync(target).isFile()) {
        throw new Error('A source evidence file is missing or has an invalid path. Restore it before migration.');
      }
    }
    db.exec('COMMIT');
    return { records, attachments, settings, sequence };
  } finally { db.close(); }
}