import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { createApp } from '../server/httpApp.js';
import { createPostgresDatabase } from '../server/postgresDatabase.js';
import { createPostgresFixture } from './postgres-fixture.js';

const directory = mkdtempSync(path.join(tmpdir(), 'validation-studio-api-'));
const template = path.resolve('Validation_Discussed_Template.xlsx');
const hash = () => createHash('sha256').update(readFileSync(template)).digest('hex');
const originalHash = hash();
let app, store, fixture;
async function openApp() {
  const postgres = fixture ? await createPostgresDatabase(fixture.options) : undefined;
  ({ app, store } = createApp({ dataDir: directory, store: postgres }));
}
before(async () => {
  if (process.env.TEST_DATABASE === 'postgres') fixture = await createPostgresFixture();
  await openApp();
});
after(async () => {
  if (store) await store.close();
  if (fixture) await fixture.close();
  rmSync(directory, { recursive: true, force: true });
  assert.equal(hash(), originalHash, 'Original workbook must never change');
});
const agent = () => request(app);
const binary = (res, callback) => { const chunks = []; res.on('data', (chunk) => chunks.push(chunk)); res.on('end', () => callback(null, Buffer.concat(chunks))); };

test('health endpoint and editable dropdown settings', async () => {
  const health = await agent().get('/api/health').expect(200);
  assert.equal(health.body.database, fixture ? 'PostgreSQL' : 'SQLite');
  const settings = (await agent().get('/api/settings').expect(200)).body;
  assert.equal(settings.application, undefined);
  assert.equal(settings.source, undefined);
  assert.equal(settings.testedBy, undefined);
  await agent().put('/api/settings').send(settings).expect(200);
  await agent().put('/api/settings').send({ ...settings, priority: [''] }).expect(400);
});

test('SR numbers are automatic, stable on edit, and never reused after deletion', async () => {
  assert.equal((await agent().get('/api/records/next-number').expect(200)).body.nextNumber, 1);
  const first = (await agent().post('/api/records').send({ id: 999 }).expect(201)).body;
  assert.equal(first.id, 1);
  assert.equal((await agent().get('/api/records/next-number')).body.nextNumber, 2);
  const updated = (await agent().put(`/api/records/${first.id}`).send({ version: first.version, application: 'Any application name' }).expect(200)).body;
  assert.equal(updated.id, first.id);
  assert.equal((await agent().get('/api/records/next-number')).body.nextNumber, 2);
  await agent().delete(`/api/records/${first.id}`).send({ version: updated.version }).expect(204);
  assert.equal((await agent().get('/api/records/next-number')).body.nextNumber, 2);
  const second = (await agent().post('/api/records').send({}).expect(201)).body;
  assert.equal(second.id, 2);
  await agent().delete(`/api/records/${second.id}`).send({ version: second.version }).expect(204);
});

test('SR numbers can be saved and edited independently of record IDs', async () => {
  for (const srNumber of [-1, 0, 1.5, 'abc', true, {}, Number.MAX_SAFE_INTEGER + 1]) {
    await agent().post('/api/records').send({ srNumber }).expect(400);
  }
  const first = (await agent().post('/api/records').send({ srNumber: '501', description: 'Custom SR' }).expect(201)).body;
  assert.equal(first.srNumber, 501);
  assert.notEqual(first.id, first.srNumber);
  assert.equal((await agent().get('/api/records/next-number')).body.nextNumber, 502);
  await agent().post('/api/records').send({ srNumber: 501 }).expect(409);

  const updated = (await agent().put(`/api/records/${first.id}`).send({ ...first, srNumber: '601' }).expect(200)).body;
  assert.equal(updated.id, first.id);
  assert.equal(updated.srNumber, 601);
  const unchanged = (await agent().put(`/api/records/${first.id}`).send({ version: updated.version, description: 'Keep SR' }).expect(200)).body;
  assert.equal(unchanged.srNumber, 601);
  const automatic = (await agent().post('/api/records').send({ srNumber: '' }).expect(201)).body;
  assert.equal(automatic.srNumber, 602);
  await agent().put(`/api/records/${automatic.id}`).send({ ...automatic, srNumber: 601 }).expect(409);
  const result = await agent().post('/api/export').send({ ids: [first.id] }).buffer(true).parse(binary).expect(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(result.body);
  assert.equal(workbook.worksheets[0].getCell('A2').value, 601);
  await agent().delete(`/api/records/${first.id}`).send({ version: unchanged.version }).expect(204);
  await agent().delete(`/api/records/${automatic.id}`).send({ version: automatic.version }).expect(204);
});

test('legacy application and tester choices do not restrict free text; source is no longer active', async () => {
  const settings = await store.settings();
  await store.saveSettings({ ...settings, application: ['Old application'], testedBy: ['Old tester'], source: ['Old source'] });
  const current = (await agent().get('/api/settings').expect(200)).body;
  assert.equal(current.application, undefined);
  assert.equal(current.source, undefined);
  assert.equal(current.testedBy, undefined);
  const record = (await agent().post('/api/records').send({ application: 'New free-text application', testedBy: 'New free-text tester', source: 'Old source' }).expect(201)).body;
  assert.equal(record.application, 'New free-text application');
  assert.equal(record.testedBy, 'New free-text tester');
  assert.equal(record.source, undefined);
  await agent().post('/api/records').send({ application: 123 }).expect(400);
  await agent().post('/api/records').send({ testedBy: 123 }).expect(400);
  const updated = (await agent().put(`/api/records/${record.id}`).send({ ...record, testedBy: 'Another tester' }).expect(200)).body;
  assert.equal(updated.testedBy, 'Another tester');
  await agent().delete(`/api/records/${record.id}`).send({ version: updated.version }).expect(204);
  await store.saveSettings(settings);
});

test('all fields are optional; blank records can be created, updated, and deleted', async () => {
  const created = (await agent().post('/api/records').send({}).expect(201)).body;
  assert.equal(created.description, ''); assert.equal(created.status, ''); assert.equal(created.reportedDate, '');
  const updated = (await agent().put(`/api/records/${created.id}`).send({ version: created.version, description: 'Only a description' }).expect(200)).body;
  assert.equal(updated.version, 2);
  await agent().put(`/api/records/${created.id}`).send({ version: 1, description: 'Stale' }).expect(409);
  await agent().delete(`/api/records/${created.id}`).send({ version: 1 }).expect(409);
  await agent().delete(`/api/records/${created.id}`).send({ version: 2 }).expect(204);
  await agent().put(`/api/records/${created.id}`).send({ version: 2 }).expect(404);
});

test('supplied values are checked without requiring blank fields', async () => {
  await agent().post('/api/records').send({ reportedDate: '2026-02-31' }).expect(400);
  await agent().post('/api/records').send({ priority: 'Urgent' }).expect(400);
  await agent().post('/api/records').send({ description: 123 }).expect(400);
  await agent().put('/api/records/abc').send({}).expect(400);
  await agent().get('/api/settings').set('Origin', 'https://untrusted.example').expect(403);
});

test('record values, optional evidence, downloads, and ownership checks', async () => {
  const created = (await agent().post('/api/records').send({
    pcrNumber: 'PCR-042', application: 'Customer Portal', description: 'Checkout loses the customer address',
    actualBehavior: 'Address clears after returning to basket', expectedBehavior: 'Keep the address',
    priority: 'High', status: 'Open', testedBy: 'Alex Taylor', reportedDate: '2026-10-29',
    category: 'Bug', remarks: 'Repeatable in checkout',
    featureSuggestion: 'Remember saved addresses', featureDecision: 'Under Evaluation',
  }).expect(201)).body;
  const uploaded = (await agent().post(`/api/records/${created.id}/attachments`).attach('files', Buffer.from('evidence content'), 'journey.txt').expect(201)).body;
  assert.equal(uploaded.attachments[0].name, 'journey.txt');
  const fileId = uploaded.attachments[0].id;
  const file = await agent().get(`/api/attachments/${fileId}`).buffer(true).parse(binary).expect(200);
  assert.match(file.headers['content-disposition'], /attachment/);
  assert.equal(file.body.toString(), 'evidence content');
  const other = (await agent().post('/api/records').send({}).expect(201)).body;
  await agent().delete(`/api/records/${other.id}/attachments/${fileId}`).expect(404);
  await agent().post('/api/records/99999/attachments').attach('files', Buffer.from('no'), 'no.txt').expect(404);
  await agent().delete(`/api/records/${other.id}`).send({ version: 1 }).expect(204);
  const settings = (await agent().get('/api/settings')).body;
  await agent().put('/api/settings').send({ ...settings, status: [] }).expect(400);
  await agent().delete(`/api/records/${created.id}/attachments/${fileId}`).expect(204);
  await agent().get(`/api/attachments/${fileId}`).expect(404);
});

test('export preserves template headers, records, and original workbook', async () => {
  const record = (await agent().get('/api/records')).body[0];
  const result = await agent().post('/api/export').send({ ids: [record.id] }).buffer(true).parse(binary).expect(200);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(result.body);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.getCell('A1').text, 'SR No');
  assert.equal(sheet.getCell('A2').value, record.srNumber);
  assert.equal(sheet.getCell('M1').text, 'suggestion to Feature');
  assert.equal(sheet.getCell('B2').text, 'PCR-042');
  assert.equal(sheet.getCell('C2').text, 'Customer Portal');
  assert.equal(sheet.getCell('K2').text, 'Alex Taylor');
  assert.equal(sheet.getCell('N2').text, 'Bug');
  assert.ok(!sheet.getRow(1).values.includes('Testing Source'));
  assert.equal(sheet.columnCount, 16);
  assert.equal(sheet.rowCount, 2);
  assert.equal(hash(), originalHash);
  const empty = await agent().post('/api/export').send({ ids: [] }).buffer(true).parse(binary).expect(200);
  const emptyWorkbook = new ExcelJS.Workbook(); await emptyWorkbook.xlsx.load(empty.body);
  assert.equal(emptyWorkbook.worksheets[0].rowCount, 1);
});

test('import original template skips guidance and does not create records', async () => {
  const preview = (await agent().post('/api/import/preview').attach('file', template).expect(200)).body;
  assert.equal(preview.records.length, 0); assert.equal(preview.warnings.length, 1);
  await agent().post('/api/import/confirm').send({ records: [] }).expect(400);
  await agent().post('/api/import/preview').attach('file', Buffer.from('invalid'), 'bad.xlsx').expect(400);
});

test('Excel preview and atomic import handle dates, optional values and new dropdown choices', async () => {
  const workbook = new ExcelJS.Workbook(); const sheet = workbook.addWorksheet('Customer validation');
  sheet.addRow(['PCR Number', 'Application Name', 'Description', 'Priority', ' Reported Date', 'Testing Source', 'Tested by']);
  sheet.addRow(['PCR-900', 'New Application', 'Customer cannot find orders', 'Medium', new Date('2026-10-28T00:00:00Z'), 'Customer research', 'New imported tester']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  const preview = (await agent().post('/api/import/preview').attach('file', buffer, 'customer.xlsx').expect(200)).body;
  assert.equal(preview.records.length, 1); assert.equal(preview.records[0].data.reportedDate, '2026-10-28');
  assert.equal(preview.records[0].data.application, 'New Application');
  assert.equal(preview.records[0].data.source, undefined);
  assert.equal(preview.additions.application, undefined);
  assert.equal(preview.additions.testedBy, undefined);
  assert.equal(preview.records[0].data.testedBy, 'New imported tester');
  const count = (await agent().get('/api/records')).body.length;
  await agent().post('/api/import/confirm').send({ records: [preview.records[0].data, { reportedDate: 'bad' }] }).expect(400);
  assert.equal((await agent().get('/api/records')).body.length, count);
  await agent().post('/api/import/confirm').send({ records: preview.records.map((row) => row.data) }).expect(201);
  const settings = (await agent().get('/api/settings')).body;
  assert.equal(settings.application, undefined); assert.equal(settings.source, undefined);
  assert.ok((await store.list()).some((record) => record.application === 'New Application'));
  assert.ok((await store.list()).some((record) => record.testedBy === 'New imported tester'));
});

test('records and dropdowns survive closing and reopening the database', async () => {
  const before = await store.list();
  const nextNumber = await store.nextRecordNumber();
  await store.close();
  await openApp();
  assert.deepEqual(await store.list(), before);
  assert.equal((await agent().get('/api/records/next-number')).body.nextNumber, nextNumber);
  assert.ok((await store.list()).some((record) => record.testedBy === 'Alex Taylor'));
  assert.equal((await store.settings()).testedBy, undefined);
});

test('oversized evidence remains an upload validation error on either database', async () => {
  const record = (await request(app).post('/api/records').send({}).expect(201)).body;
  const result = await request(app).post(`/api/records/${record.id}/attachments`)
    .attach('files', Buffer.alloc(10 * 1024 * 1024 + 1), 'oversized.txt').expect(400);
  assert.match(result.body.error, /too large/i);
  assert.deepEqual((await store.get(record.id)).attachments, []);
});