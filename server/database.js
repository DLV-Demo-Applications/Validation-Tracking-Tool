import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { defaultSettings } from '../shared/schema.js';

export function createDatabase(directory) {
  mkdirSync(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, 'validation.sqlite'));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS records (
      id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY, record_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL, stored_name TEXT NOT NULL, size INTEGER NOT NULL, created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS records_sr_number
      ON records(COALESCE(json_extract(data, '$.srNumber'), id));`);
  db.prepare('INSERT OR IGNORE INTO settings (id, data) VALUES (1, ?)').run(JSON.stringify(defaultSettings));
  const filesFor = db.prepare('SELECT id, original_name AS name, size, created_at AS createdAt FROM attachments WHERE record_id=?');
  function hydrate(row) {
    if (!row) return null;
    const data = JSON.parse(row.data);
    return {
      ...data, srNumber: data.srNumber ?? row.id, id: row.id, version: row.version,
      createdAt: row.created_at, updatedAt: row.updated_at, attachments: filesFor.all(row.id),
    };
  }
  const store = {
    db,
    kind: 'SQLite',
    health: () => { db.prepare('SELECT 1').get(); },
    close: () => db.close(),
    settings() {
      const saved = JSON.parse(db.prepare('SELECT data FROM settings WHERE id=1').get().data);
      // Ignore retired application, tester, and source dropdown choices.
      return Object.fromEntries(Object.entries(defaultSettings).map(([key, fallback]) => [key, saved[key] ?? fallback]));
    },
    saveSettings: (value) => db.prepare('UPDATE settings SET data=? WHERE id=1').run(JSON.stringify(value)),
    nextRecordNumber: () => db.prepare(`
      SELECT MAX(
        COALESCE((SELECT seq FROM sqlite_sequence WHERE name='records'), 0),
        COALESCE((SELECT MAX(COALESCE(json_extract(data, '$.srNumber'), id)) FROM records), 0)
      ) + 1 AS nextNumber
    `).get().nextNumber,
    list: () => db.prepare('SELECT * FROM records ORDER BY id DESC').all().map(hydrate),
    get: (id) => hydrate(db.prepare('SELECT * FROM records WHERE id=?').get(id)),
    create(data) {
      const now = new Date().toISOString();
      data = { ...data, srNumber: data.srNumber ?? this.nextRecordNumber() };
      const result = db.prepare('INSERT INTO records (data, created_at, updated_at) VALUES (?, ?, ?)').run(JSON.stringify(data), now, now);
      return this.get(Number(result.lastInsertRowid));
    },
    update(id, version, data) {
      data = { ...data, srNumber: data.srNumber ?? this.get(id)?.srNumber };
      const result = db.prepare('UPDATE records SET data=?, updated_at=?, version=version+1 WHERE id=? AND version=?')
        .run(JSON.stringify(data), new Date().toISOString(), id, version);
      return result.changes ? this.get(id) : null;
    },
    remove: (id, version) => db.prepare('DELETE FROM records WHERE id=? AND version=?').run(id, version).changes,
    attachmentsFor: (recordId) => db.prepare('SELECT * FROM attachments WHERE record_id=?').all(recordId),
    attachment(fileId, recordId) {
      return recordId === undefined
        ? db.prepare('SELECT * FROM attachments WHERE id=?').get(fileId)
        : db.prepare('SELECT * FROM attachments WHERE id=? AND record_id=?').get(fileId, recordId);
    },
    addAttachments(recordId, files) {
      return this.transaction(() => {
        for (const file of files) {
          db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?)')
            .run(file.id, recordId, file.original_name, file.stored_name, file.size, file.created_at);
        }
      });
    },
    deleteAttachment: (fileId, recordId) => db.prepare('DELETE FROM attachments WHERE id=? AND record_id=?').run(fileId, recordId).changes,
    removeWithAttachments(id, version) {
      return this.transaction(() => {
        const files = this.attachmentsFor(id);
        return this.remove(id, version) ? files : null;
      });
    },
    importRecords(records, settings) {
      return this.transaction(() => {
        this.saveSettings(settings);
        return records.map((record) => this.create(record));
      });
    },
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const result = fn(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
  return store;
}