import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDatabase } from '../server/sqliteDatabase.js';
import { readSqliteSnapshot } from '../server/sqliteSnapshot.js';
import { emptyRecord } from '../shared/recordSchema.js';

test('read-only migration snapshot preserves evidence, record data, and deleted ID sequence', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-snapshot-'));
  const source = createDatabase(directory);
  try {
    const record = source.create({ ...emptyRecord(), srNumber: 48, application: 'Snapshot application' });
    source.update(record.id, record.version, { ...emptyRecord(), srNumber: 48, description: 'Updated snapshot' });
    const removed = source.create(emptyRecord());
    source.remove(removed.id, removed.version);
    mkdirSync(path.join(directory, 'uploads'));
    writeFileSync(path.join(directory, 'uploads', 'evidence-file'), 'example');
    source.addAttachments(record.id, [{ id: 'snapshot-file', name: 'example.txt', storedName: 'evidence-file', size: 7, createdAt: record.createdAt }]);
    source.close();
    const filename = path.join(directory, 'validation.sqlite');
    const original = readFileSync(filename);
    const snapshot = readSqliteSnapshot(directory);
    assert.equal(snapshot.records[0].id, record.id);
    assert.equal(snapshot.records[0].data.srNumber, 48);
    assert.equal(snapshot.records[0].version, 2);
    assert.equal(snapshot.records[0].data.description, 'Updated snapshot');
    assert.equal(snapshot.sequence, removed.id);
    assert.equal(snapshot.attachments[0].stored_name, 'evidence-file');
    assert.deepEqual(readFileSync(filename), original);
    unlinkSync(path.join(directory, 'uploads', 'evidence-file'));
    assert.throws(() => readSqliteSnapshot(directory), /evidence file is missing/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('missing SQLite source is refused rather than creating a new empty database', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-no-source-'));
  try { assert.throws(() => readSqliteSnapshot(directory), /does not exist/); }
  finally { rmSync(directory, { recursive: true, force: true }); }
});