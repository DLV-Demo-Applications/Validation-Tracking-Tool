import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDatabase } from '../server/sqliteDatabase.js';
import { createPostgresDatabase } from '../server/postgresDatabase.js';
import { readSqliteSnapshot } from '../server/sqliteSnapshot.js';
import { defaultSettings, emptyRecord } from '../shared/recordSchema.js';
import { createPostgresFixture } from './postgres-fixture.js';

let fixture, store;
const directory = mkdtempSync(path.join(tmpdir(), 'validation-migration-'));
before(async () => {
  fixture = await createPostgresFixture();
  store = await createPostgresDatabase(fixture.options);
});
after(async () => {
  if (store) await store.close();
  if (fixture) await fixture.close();
  rmSync(directory, { recursive: true, force: true });
});

test('migration preserves records, legacy IDs, evidence, versions, timestamps and deleted-ID sequence', async () => {
  const source = createDatabase(directory);
  const first = source.create({ ...emptyRecord(), description: 'Preserved record', srNumber: 70 });
  source.update(first.id, first.version, { ...first, description: 'Updated before migration' });
  const deleted = source.create(emptyRecord());
  source.remove(deleted.id, deleted.version);
  // Simulate older record JSON without a separate SR field.
  source.db.prepare('UPDATE records SET data=? WHERE id=?').run(JSON.stringify({ ...emptyRecord(), description: 'Legacy record' }), first.id);
  mkdirSync(path.join(directory, 'uploads'));
  writeFileSync(path.join(directory, 'uploads', 'evidence-uuid'), 'preserved evidence');
  source.addAttachments(first.id, [{ id: 'file-1', name: 'evidence.txt', storedName: 'evidence-uuid', size: 18, createdAt: first.createdAt }]);
  source.saveSettings({ ...defaultSettings, priority: [...defaultSettings.priority, 'Migration priority'] });
  const expected = JSON.parse(JSON.stringify(source.list()));
  source.close();
  const original = readFileSync(path.join(directory, 'validation.sqlite'));
  const snapshot = readSqliteSnapshot(directory);
  await assert.rejects(() => store.restoreSnapshot({ ...snapshot, records: [...snapshot.records, ...snapshot.records] }), { code: '23505' });
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.nextRecordNumber(), 1);
  assert.deepEqual(await store.settings(), defaultSettings);
  const result = await store.restoreSnapshot(snapshot);
  assert.deepEqual(result, { records: 1, attachments: 1 });
  assert.deepEqual(await store.list(), expected);
  assert.equal((await store.attachment('file-1')).stored_name, 'evidence-uuid');
  assert.ok((await store.settings()).priority.includes('Migration priority'));
  assert.equal((await store.create(emptyRecord())).id, deleted.id + 1);
  assert.deepEqual(readFileSync(path.join(directory, 'validation.sqlite')), original);
  await assert.rejects(() => store.restoreSnapshot(snapshot), /new, unused/);
});

test('parallel inserts use unique IDs and SR numbers, without exhausting the connection pool', async () => {
  const created = await Promise.all(Array.from({ length: 60 }, () => store.create(emptyRecord())));
  assert.equal(new Set(created.map((record) => record.id)).size, 60);
  assert.equal(new Set(created.map((record) => record.srNumber)).size, 60);
  assert.ok((await store.list()).length >= 60);
});

test('failed imports roll back settings, all inserted records, and numbering', async () => {
  const before = await store.list();
  const settings = await store.settings();
  const next = await store.nextRecordNumber();
  const records = [{ ...emptyRecord(), srNumber: next + 1 }, { ...emptyRecord(), srNumber: next + 1 }];
  await assert.rejects(() => store.importRecords(records, { ...settings, priority: ['Uncommitted'] }), { code: '23505' });
  assert.deepEqual(await store.list(), before);
  assert.deepEqual(await store.settings(), settings);
  assert.equal(await store.nextRecordNumber(), next);
});

test('stale edits and duplicate SR changes preserve the original saved record', async () => {
  const [first, second] = await Promise.all([store.create(emptyRecord()), store.create(emptyRecord())]);
  const updated = await store.update(first.id, first.version, { ...first, description: 'Latest' });
  assert.equal(await store.update(first.id, first.version, { ...first, description: 'Stale' }), null);
  await assert.rejects(() => store.update(first.id, updated.version, { ...updated, srNumber: second.srNumber }), { code: '23505' });
  assert.deepEqual(await store.get(first.id), updated);
});