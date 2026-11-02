import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { S3Client } from '@aws-sdk/client-s3';
import { columns, defaultSettings } from '../shared/schema.js';
import { createApp } from '../server/app.js';
import { createS3Evidence } from '../server/evidenceStorage.js';
import { hostingConfig } from '../server/hosting.js';
import { startS3Server } from './s3-server.js';

const commandTimeout = 600000;
function run(command, args, env, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: commandTimeout, windowsHide: true, env, ...options });
}
function succeeded(result, description) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${description}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
}
async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}
const evidence = (id, extra = {}) => ({
  id, original_name: `${id}.txt`, stored_name: `evidence/${id}`, size: 12,
  created_at: '2026-11-02T10:00:00.000Z', ...extra,
});

test('PostgreSQL store against an isolated temporary cluster', { timeout: 1800000 }, async (t) => {
  // Neither subprocesses nor connection options use DATABASE_URL, .env, service
  // files, or a user's existing cluster. Only absent binaries justify a skip.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG|^DATABASE_URL$/i.test(key)));
  for (const command of ['initdb', 'pg_ctl']) {
    const result = run(command, ['--version'], env);
    if (result.error?.code === 'ENOENT') { t.skip(`${command} is not available on PATH`); return; }
    succeeded(result, `${command} prerequisite check`);
  }
  const { default: pg } = await import('pg');
  const { createPostgresDatabase } = await import('../server/postgresDatabase.js');
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-pg-test-'));
  const data = path.join(directory, 'cluster');
  const log = path.join(directory, 'postgres.log');
  let startAttempted = false;
  let admin;
  let sequence = 0;
  const stores = new Set();
  try {
    // On Windows initdb can take over two minutes; do not lower this timeout.
    succeeded(run('initdb', ['-D', data, '--auth=trust', '--username=validation_test', '--encoding=UTF8', '--no-locale'], env), 'Initialize temporary cluster');
    const port = await unusedPort();
    startAttempted = true;
    // On Windows a daemon descendant can retain pg_ctl's inherited pipe handles
    // after pg_ctl exits. Ignore those handles; postgres still has its own log.
    const start = run('pg_ctl', ['-D', data, '-l', log, '-o', `-h 127.0.0.1 -p ${port} -F`, '-w', '-t', '120', 'start'], env, { stdio: 'ignore' });
    if (start.status !== 0 && existsSync(log)) start.stderr = `${start.stderr ?? ''}\n${readFileSync(log, 'utf8')}`;
    succeeded(start, 'Start temporary cluster');
    const base = `postgresql://validation_test@127.0.0.1:${port}/`;
    admin = new pg.Pool({ connectionString: `${base}postgres`, ssl: false, max: 1, connectionTimeoutMillis: 15000 });
    async function options() {
      const name = `validation_test_${++sequence}`;
      await admin.query(`CREATE DATABASE "${name}"`);
      return { connectionString: `${base}${name}`, ssl: false };
    }
    async function open(config) {
      const store = await createPostgresDatabase(config);
      stores.add(store);
      return store;
    }
    async function close(store) { stores.delete(store); await store.close(); }
    async function withStore(fn) {
      const config = await options();
      const store = await open(config);
      try { await fn(store, config); } finally { if (stores.has(store)) await close(store); }
    }

    await t.test('reopen preserves records, IDs, SRs, settings and evidence metadata', async () => {
      await withStore(async (store, config) => {
        assert.equal(store.kind, 'PostgreSQL');
        await store.health();
        assert.deepEqual(await store.settings(), defaultSettings);
        const settings = { ...defaultSettings, status: ['Custom'], application: ['Retired'], source: ['Retired'] };
        await store.saveSettings(settings);
        const first = await store.create({ srNumber: 501, description: 'Durable' });
        const second = await store.create({});
        assert.equal(first.id, 1);
        assert.equal(second.id, 2);
        assert.equal(second.srNumber, 502);
        await store.addAttachments(first.id, [evidence('durable', { record_id: first.id })]);
        const records = await store.list();
        const raw = await store.attachmentsFor(first.id);
        assert.deepEqual(raw, [{ ...evidence('durable'), record_id: first.id }]);
        assert.deepEqual(records[1].attachments, [{ id: 'durable', name: 'durable.txt', size: 12, createdAt: evidence('durable').created_at }]);
        assert.equal(records[0].createdAt, new Date(records[0].createdAt).toISOString());
        await close(store);
        const reopened = await open(config);
        try {
          assert.deepEqual(await reopened.list(), records);
          assert.deepEqual(await reopened.attachmentsFor(first.id), raw);
          assert.equal((await reopened.settings()).application, undefined);
          assert.equal((await reopened.settings()).source, undefined);
          assert.deepEqual((await reopened.settings()).status, ['Custom']);
          assert.equal(await reopened.nextRecordNumber(), 503);
          assert.equal(await reopened.remove(second.id, second.version), true);
          const next = await reopened.create({});
          assert.equal(next.id, 3);
          assert.equal(next.srNumber, 503);
        } finally { await close(reopened); }
      });
    });

    await t.test('CRUD uses optimistic versions and strips client-supplied metadata', async () => {
      await withStore(async (store) => {
        const created = await store.create({ description: 'First', id: 900, version: 300, createdAt: 'bad', updatedAt: 'bad',
          created_at: 'bad', updated_at: 'bad', record_id: 900, sr_number: 900, attachments: [{ id: 'fake' }] });
        assert.equal(created.id, 1); assert.equal(created.version, 1);
        assert.equal(created.srNumber, 1); assert.deepEqual(created.attachments, []);
        for (const key of ['created_at', 'updated_at', 'record_id', 'sr_number']) assert.equal(created[key], undefined);
        const updated = await store.update(created.id, 1, { description: 'Updated', srNumber: '' });
        assert.equal(updated.version, 2); assert.equal(updated.srNumber, 1);
        assert.equal(updated.createdAt, created.createdAt);
        assert.equal((await store.get(created.id)).description, 'Updated');
        assert.equal(await store.update(created.id, 1, { description: 'Stale' }), null);
        assert.equal(await store.update(9999, 1, {}), null);
        assert.equal(await store.remove(created.id, 1), false);
        assert.equal(await store.remove(created.id, 2), true);
        assert.equal(await store.remove(created.id, 2), false);
        assert.equal(await store.get(created.id), null);
        assert.deepEqual(await store.list(), []);
      });
    });

    await t.test('custom SR uniqueness, edit preservation and high-water numbering', async () => {
      await withStore(async (store) => {
        const first = await store.create({ srNumber: '501' });
        assert.equal(first.srNumber, 501);
        assert.equal(await store.nextRecordNumber(), 502);
        await assert.rejects(store.create({ srNumber: 501 }), { code: '23505', constraint: 'validation_records_sr_number' });
        const second = await store.create({});
        await assert.rejects(store.update(second.id, 1, { srNumber: 501 }), { code: '23505' });
        assert.equal((await store.get(second.id)).version, 1);
        const updated = await store.update(first.id, 1, { srNumber: '601' });
        assert.equal(updated.srNumber, 601);
        assert.equal((await store.update(first.id, 2, {})).srNumber, 601);
        assert.equal(await store.nextRecordNumber(), 602);
        await store.remove(first.id, 3);
        await store.remove(second.id, 1);
        const next = await store.create({});
        assert.equal(next.id, 3);
        assert.equal(next.srNumber, 602);
      });
    });

    await t.test('SR numbers and IDs never lose bigint precision', async () => {
      await withStore(async (store, config) => {
        for (const srNumber of [-1, 0, 1.5, 'abc', true, {}, Number.MAX_SAFE_INTEGER + 1, '9007199254740992']) {
          await assert.rejects(store.create({ srNumber }), RangeError);
        }
        assert.equal(await store.nextRecordNumber(), 1);
        const maximum = await store.create({ srNumber: Number.MAX_SAFE_INTEGER });
        assert.equal(maximum.srNumber, Number.MAX_SAFE_INTEGER);
        await assert.rejects(store.nextRecordNumber(), RangeError);
        await assert.rejects(store.create({}), RangeError);
        assert.equal((await store.create({ srNumber: 1 })).id, 2);
        await assert.rejects(store.get('9007199254740992'), RangeError);
        await assert.rejects(store.get(0), RangeError);
        // Exercise the internal ID exhaustion path only inside this throwaway DB.
        const inspection = new pg.Pool({ ...config, max: 1 });
        try {
          await inspection.query('UPDATE validation_counters SET last_id=$1 WHERE id=1', [String(Number.MAX_SAFE_INTEGER)]);
          await assert.rejects(store.create({ srNumber: 2 }), RangeError);
          assert.equal((await store.list()).length, 2);
        } finally { await inspection.end(); }
      });
    });

    await t.test('concurrent creates across stores allocate distinct monotonic IDs and SRs', async () => {
      await withStore(async (store, config) => {
        const other = await open(config);
        try {
          await store.create({ srNumber: 10000 });
          const results = await Promise.all(Array.from({ length: 30 }, (_, index) => (index % 2 ? store : other).create({ description: `Concurrent ${index}` })));
          assert.deepEqual(results.map((row) => row.id).sort((a, b) => a - b), Array.from({ length: 30 }, (_, index) => index + 2));
          assert.deepEqual(results.map((row) => row.srNumber).sort((a, b) => a - b), Array.from({ length: 30 }, (_, index) => index + 10001));
          assert.equal(await store.nextRecordNumber(), 10031);
          const created = await store.create({});
          const edits = await Promise.all([store.update(created.id, 1, { srNumber: 20000 }), other.update(created.id, 1, { srNumber: 30000 })]);
          assert.equal(edits.filter(Boolean).length, 1);
          assert.equal((await store.get(created.id)).version, 2);
          const winner = edits.find(Boolean);
          assert.equal(await store.nextRecordNumber(), winner.srNumber + 1);
        } finally { await close(other); }
      });
    });

    await t.test('atomic import rolls back settings, all records and counter on failure', async () => {
      await withStore(async (store) => {
        const existing = await store.create({ srNumber: 100 });
        const settings = await store.settings();
        const before = await store.list();
        await assert.rejects(store.importRecords([{ description: 'Must roll back' }, { srNumber: existing.srNumber }], { ...settings, priority: ['Rollback'] }), { code: '23505' });
        assert.deepEqual(await store.list(), before);
        assert.deepEqual(await store.settings(), settings);
        assert.equal(await store.nextRecordNumber(), 101);
        const imported = await store.importRecords([{ description: 'One' }, { description: 'Two' }], { ...settings, priority: ['Imported'] });
        assert.deepEqual(imported.map((row) => row.id), [2, 3]);
        assert.deepEqual(imported.map((row) => row.srNumber), [101, 102]);
        assert.deepEqual((await store.settings()).priority, ['Imported']);
      });
    });

    await t.test('attachment batches roll back completely and enforce parent ownership', async () => {
      await withStore(async (store) => {
        const first = await store.create({}); const other = await store.create({});
        await assert.rejects(store.addAttachments(first.id, [evidence('duplicate'), evidence('duplicate')]), { code: '23505' });
        assert.deepEqual(await store.attachmentsFor(first.id), []);
        await assert.rejects(store.addAttachments(first.id, [evidence('valid'), evidence('wrong', { record_id: other.id })]), /does not match/);
        assert.equal(await store.attachment('valid'), null);
        await store.addAttachments(first.id, [evidence('owned')]);
        assert.deepEqual(await store.attachment('owned'), { ...evidence('owned'), record_id: first.id });
        assert.equal(await store.attachment('owned', other.id), null);
        assert.equal(await store.deleteAttachment('owned', other.id), false);
        assert.equal(await store.deleteAttachment('owned', first.id), true);
        assert.equal(await store.deleteAttachment('owned', first.id), false);
        await store.remove(first.id, 1);
        await assert.rejects(store.addAttachments(first.id, [evidence('orphan')]), { code: '23503' });
        assert.equal(await store.attachment('orphan'), null);
      });
    });

    await t.test('atomic record removal returns raw evidence only for a matching version', async () => {
      await withStore(async (store) => {
        const record = await store.create({});
        await store.addAttachments(record.id, [evidence('remove-one'), evidence('remove-two')]);
        const files = await store.attachmentsFor(record.id);
        assert.equal(await store.removeWithAttachments(record.id, 2), null);
        assert.deepEqual(await store.attachmentsFor(record.id), files);
        assert.deepEqual(await store.removeWithAttachments(record.id, 1), files);
        assert.equal(await store.get(record.id), null);
        assert.equal(await store.attachment('remove-one'), null);
        assert.equal(await store.removeWithAttachments(record.id, 1), null);
        const empty = await store.create({});
        assert.deepEqual(await store.removeWithAttachments(empty.id, 1), []);
        const cascade = await store.create({});
        await store.addAttachments(cascade.id, [evidence('cascade')]);
        assert.equal(await store.remove(cascade.id, 1), true);
        assert.equal(await store.attachment('cascade'), null);
      });
    });

    await t.test('concurrent uploads and deletions never leave orphan metadata', async () => {
      await withStore(async (store) => {
        for (let index = 0; index < 10; index++) {
          const record = await store.create({});
          const [upload, removal] = await Promise.allSettled([
            store.addAttachments(record.id, [evidence(`race-${index}`)]),
            store.removeWithAttachments(record.id, record.version),
          ]);
          assert.equal(removal.status, 'fulfilled');
          assert.ok(Array.isArray(removal.value));
          if (upload.status === 'rejected') assert.equal(upload.reason.code, '23503');
          assert.equal(await store.get(record.id), null);
          assert.equal(await store.attachment(`race-${index}`), null);
        }
      });
    });

    await t.test('public hosted API retains PostgreSQL records and S3 bytes across filesystem replacement', async () => {
      const config = await options();
      const s3 = await startS3Server();
      const hosting = hostingConfig({ RENDER: 'true', APP_PUBLIC_DEMO: 'true', RENDER_EXTERNAL_URL: 'https://persist.example' });
      let store, client, remoteEvidence, app;
      let staging;
      const binary = (res, callback) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', callback);
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      };
      const publicRequest = (method, route) => request(app)[method](route)
        .set('Host', 'persist.example').set('X-Forwarded-Proto', 'https')
        .expect((res) => assert.equal(res.headers['www-authenticate'], undefined));
      const newEvidence = () => {
        const { bucket, ...options } = s3.options;
        client = new S3Client({ ...options, forcePathStyle: true, maxAttempts: 2,
          requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
        remoteEvidence = createS3Evidence({ bucket, client });
        return remoteEvidence;
      };
      const closeEvidence = async () => {
        try { await remoteEvidence?.close(); }
        finally { client?.destroy(); client = undefined; remoteEvidence = undefined; }
      };
      const bytes = Buffer.from([0, 1, 2, 13, 10, 127, 128, 255, 65]);
      const fields = {
        pcrNumber: 'PCR-PERSIST-501', application: 'Durable application', description: 'Original description',
        actualBehavior: 'Address is lost', expectedBehavior: 'Address is retained', priority: 'High',
        status: 'Persistence review', closureDate: '2026-11-02', reportedDate: '2026-10-29',
        testedBy: 'Public tester', remarks: 'Remote binary evidence', featureSuggestion: 'Remember addresses',
        category: 'Bug', featureDecision: 'Under Evaluation',
      };
      try {
        store = await open(config);
        staging = mkdtempSync(path.join(directory, 'api-staging-'));
        ({ app } = createApp({ dataDir: staging, store, evidence: newEvidence(), hosting }));
        await remoteEvidence.health();
        // Render probes bypass both authentication and the public host/TLS gates.
        const health = await request(app).get('/api/health').expect(200);
        assert.deepEqual(health.body, { ok: true, database: 'PostgreSQL', evidence: 'S3', persistent: true,
          temporary: false, publicDemo: true, mode: 'persistent hosted app' });
        assert.equal(health.headers['www-authenticate'], undefined);
        const settings = { ...defaultSettings, status: [...defaultSettings.status, 'Persistence review'] };
        assert.deepEqual((await publicRequest('get', '/api/settings').expect(200)).body, defaultSettings);
        assert.deepEqual((await publicRequest('put', '/api/settings').send(settings).expect(200)).body, settings);
        const created = (await publicRequest('post', '/api/records').send({ ...fields, srNumber: 501 }).expect(201)).body;
        assert.equal(created.id, 1); assert.equal(created.srNumber, 501); assert.equal(created.version, 1);
        const edited = (await publicRequest('put', `/api/records/${created.id}`)
          .send({ ...created, srNumber: 601, description: 'Edited durable description' }).expect(200)).body;
        assert.equal(edited.id, created.id); assert.equal(edited.srNumber, 601); assert.equal(edited.version, 2);
        assert.equal(edited.createdAt, created.createdAt);
        for (const [key] of columns) assert.equal(edited[key], key === 'description' ? 'Edited durable description' : fields[key]);
        const duplicate = await publicRequest('post', '/api/records').send({ srNumber: 601 }).expect(409);
        assert.deepEqual(duplicate.body, { error: 'This SR number is already used by another record. Choose a different number.' });
        const blank = (await publicRequest('post', '/api/records').send({}).expect(201)).body;
        assert.equal(blank.id, 2); assert.equal(blank.srNumber, 602); assert.equal(blank.version, 1);
        for (const [key] of columns) assert.equal(blank[key], '', `${key} remains optional`);
        await publicRequest('put', `/api/records/${blank.id}`).send({ ...blank, srNumber: 601 }).expect(409);
        assert.deepEqual(await store.get(blank.id), blank);
        await publicRequest('put', `/api/records/${created.id}`).send({ ...created, description: 'Stale edit' }).expect(409);
        const uploaded = (await publicRequest('post', `/api/records/${created.id}/attachments`)
          .attach('files', bytes, 'durable.bin').expect(201)).body;
        assert.deepEqual({ ...uploaded, attachments: [] }, edited);
        assert.equal(uploaded.attachments.length, 1);
        const attachment = uploaded.attachments[0];
        assert.equal(attachment.name, 'durable.bin'); assert.equal(attachment.size, bytes.length);
        assert.equal(attachment.createdAt, new Date(attachment.createdAt).toISOString());
        const raw = await store.attachment(attachment.id);
        assert.deepEqual(raw, { id: attachment.id, record_id: created.id, original_name: 'durable.bin',
          stored_name: raw.stored_name, size: bytes.length, created_at: attachment.createdAt });
        assert.match(raw.stored_name, /^validation-evidence\/[a-f0-9-]{36}$/);
        const objectKey = `/${s3.options.bucket}/${raw.stored_name}`;
        assert.equal(s3.objects.size, 1);
        assert.deepEqual(s3.objects.get(objectKey), bytes);
        assert.deepEqual(readdirSync(path.join(staging, 'uploads')), [], 'Successful remote uploads leave no staging files');
        const download = await publicRequest('get', `/api/attachments/${attachment.id}`).buffer(true).parse(binary).expect(200);
        assert.deepEqual(download.body, bytes);
        assert.match(download.headers['content-disposition'], /attachment;.*durable\.bin/);

        const exported = await publicRequest('post', '/api/export').send({ ids: [created.id] }).buffer(true).parse(binary).expect(200);
        assert.match(exported.headers['content-type'], /spreadsheetml\.sheet/);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(exported.body);
        const sheet = workbook.worksheets[0];
        assert.equal(sheet.rowCount, 2);
        assert.equal(sheet.getCell('A2').value, edited.srNumber);
        columns.forEach(([key, label], index) => {
          assert.equal(sheet.getRow(1).getCell(index + 2).text, label);
          assert.equal(sheet.getRow(2).getCell(index + 2).text, edited[key]);
        });
        assert.equal(sheet.getRow(2).getCell(columns.length + 2).text, attachment.name);
        const preview = (await publicRequest('post', '/api/import/preview')
          .attach('file', exported.body, 'persist.xlsx').expect(200)).body;
        assert.deepEqual(preview.errors, []); assert.equal(preview.records.length, 1);
        assert.deepEqual(preview.records[0].data, Object.fromEntries(columns.map(([key]) => [key, edited[key]])));
        assert.deepEqual((await publicRequest('get', '/api/records').expect(200)).body, [uploaded, blank].sort((a, b) => b.id - a.id));
        assert.deepEqual((await publicRequest('post', '/api/import/confirm')
          .send({ records: preview.records.map((row) => row.data) }).expect(201)).body, { imported: 1 });
        const before = (await publicRequest('get', '/api/records').expect(200)).body;
        const imported = before.find((record) => record.id === 3);
        assert.ok(imported); assert.equal(imported.srNumber, 603); assert.equal(imported.version, 1);
        assert.deepEqual(imported.attachments, [], 'Excel imports filenames, not evidence objects');
        for (const [key] of columns) assert.equal(imported[key], edited[key]);
        assert.deepEqual((await publicRequest('get', '/api/records/next-number').expect(200)).body, { nextNumber: 604 });

        await close(store);
        await closeEvidence();
        const oldStaging = staging;
        rmSync(oldStaging, { recursive: true, force: true });
        assert.equal(existsSync(oldStaging), false);
        store = await open(config);
        staging = mkdtempSync(path.join(directory, 'api-redeployed-'));
        ({ app } = createApp({ dataDir: staging, store, evidence: newEvidence(), hosting }));
        await remoteEvidence.health();
        assert.deepEqual((await publicRequest('get', '/api/health').expect(200)).body, health.body);
        assert.deepEqual((await publicRequest('get', '/api/records').expect(200)).body, before,
          'Every ID, SR, version, business field, timestamp and attachment survives replacement');
        assert.deepEqual((await publicRequest('get', '/api/settings').expect(200)).body, settings);
        assert.deepEqual((await publicRequest('get', '/api/records/next-number').expect(200)).body, { nextNumber: 604 });
        assert.deepEqual(await store.attachment(attachment.id), raw);
        assert.deepEqual(s3.objects.get(objectKey), bytes);
        const retained = await publicRequest('get', `/api/attachments/${attachment.id}`).buffer(true).parse(binary).expect(200);
        assert.deepEqual(retained.body, bytes);
        assert.match(retained.headers['content-disposition'], /attachment;.*durable\.bin/);
        assert.deepEqual(readdirSync(path.join(staging, 'uploads')), []);

        await publicRequest('delete', `/api/records/${created.id}`).send({ version: created.version }).expect(409);
        assert.deepEqual(await store.get(created.id), uploaded);
        assert.deepEqual(await store.attachment(attachment.id), raw);
        assert.deepEqual(s3.objects.get(objectKey), bytes, 'Stale record deletion cannot delete remote evidence');
        await publicRequest('delete', `/api/records/${blank.id}/attachments/${attachment.id}`).expect(404);
        assert.deepEqual(s3.objects.get(objectKey), bytes);
        await publicRequest('delete', `/api/records/${created.id}/attachments/${attachment.id}`).expect(204);
        assert.equal(await store.attachment(attachment.id), null);
        assert.deepEqual(await store.attachmentsFor(created.id), []);
        assert.equal(s3.objects.has(objectKey), false); assert.equal(s3.objects.size, 0);
        assert.deepEqual((await publicRequest('get', '/api/records').expect(200)).body.find((record) => record.id === created.id).attachments, []);
        await publicRequest('get', `/api/attachments/${attachment.id}`).expect(404);

        const replacement = (await publicRequest('post', `/api/records/${created.id}/attachments`)
          .attach('files', bytes, 'delete-with-record.bin').expect(201)).body;
        const replacementId = replacement.attachments[0].id;
        const replacementRaw = await store.attachment(replacementId);
        const replacementKey = `/${s3.options.bucket}/${replacementRaw.stored_name}`;
        assert.deepEqual(s3.objects.get(replacementKey), bytes);
        assert.deepEqual(readdirSync(path.join(staging, 'uploads')), []);
        await publicRequest('delete', `/api/records/${created.id}`).send({ version: edited.version }).expect(204);
        assert.equal(await store.get(created.id), null);
        assert.equal(await store.attachment(replacementId), null);
        assert.deepEqual(await store.attachmentsFor(created.id), []);
        assert.equal(s3.objects.has(replacementKey), false); assert.equal(s3.objects.size, 0);
        await publicRequest('get', `/api/attachments/${replacementId}`).expect(404);
        assert.deepEqual((await publicRequest('get', '/api/records').expect(200)).body, before.filter((record) => record.id !== created.id));
      } finally {
        try { if (stores.has(store)) await close(store); }
        finally {
          try { await closeEvidence(); }
          finally {
            try { await s3.close(); }
            finally { if (staging) rmSync(staging, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
          }
        }
      }
    });

    await t.test('public PostgreSQL API reports a closed database as sanitized 503 responses', async () => {
      const store = await open(await options());
      const staging = mkdtempSync(path.join(directory, 'api-outage-'));
      try {
        const { app } = createApp({ dataDir: staging, store,
          hosting: hostingConfig({ RENDER: 'true', APP_PUBLIC_DEMO: 'true', RENDER_EXTERNAL_URL: 'https://persist.example' }) });
        await request(app).get('/api/records').set('Host', 'persist.example').set('X-Forwarded-Proto', 'https').expect(200);
        await close(store);
        const health = await request(app).get('/api/health').expect(503);
        assert.deepEqual(health.body, { ok: false, error: 'Database is unavailable.' });
        const records = await request(app).get('/api/records')
          .set('Host', 'persist.example').set('X-Forwarded-Proto', 'https');
        assert.equal(records.status, 503, `Unexpected database-outage response: ${records.text}`);
        assert.deepEqual(records.body, { error: 'Database is unavailable. Retry later.' });
        for (const response of [health, records]) {
          assert.equal(response.headers['www-authenticate'], undefined);
          assert.doesNotMatch(response.text, /pool|query|SELECT|validation_test|127\.0\.0\.1|postgresql:|stack|Error:/i);
        }
      } finally {
        try { if (stores.has(store)) await close(store); }
        finally { rmSync(staging, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
      }
    });

    await t.test('namespace leaves legacy application tables untouched', async () => {
      const config = await options();
      const client = new pg.Pool({ ...config, max: 1 });
      try {
        await client.query('CREATE TABLE records (id INTEGER PRIMARY KEY, data TEXT)');
        await client.query("INSERT INTO records VALUES (7,'untouched')");
        const store = await open(config);
        try {
          await store.create({});
          assert.deepEqual((await client.query('SELECT * FROM records')).rows, [{ id: 7, data: 'untouched' }]);
        } finally { await close(store); }
      } finally { await client.end(); }
    });

    await t.test('listing uses at most two queries and hydrates every attachment', async () => {
      await withStore(async (store) => {
        for (let index = 0; index < 5; index++) {
          const record = await store.create({ description: `Listed ${index}` });
          await store.addAttachments(record.id, [evidence(`listed-${index}`)]);
        }
        const original = pg.Pool.prototype.query;
        let count = 0;
        pg.Pool.prototype.query = function (...args) { count++; return original.apply(this, args); };
        try {
          const records = await store.list();
          assert.equal(count, 2);
          assert.deepEqual(records.map((row) => row.id), [5, 4, 3, 2, 1]);
          for (const row of records) assert.equal(row.attachments[0].id, `listed-${row.id - 1}`);
        } finally { pg.Pool.prototype.query = original; }
      });
    });
  } finally {
    try {
      try { await Promise.all([...stores].map((store) => store.close())); }
      finally { if (admin) await admin.end(); }
    } finally {
      // Never delete a data directory while postgres may still be running.
      if (startAttempted) {
        const status = run('pg_ctl', ['-D', data, 'status'], env);
        if (status.status === 0) succeeded(run('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '120', 'stop'], env), 'Stop temporary cluster');
        else assert.equal(status.status, 3, 'Temporary cluster must be confirmed stopped before cleanup');
      }
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
});