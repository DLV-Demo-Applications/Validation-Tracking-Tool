import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { storageConfig } from '../server/storageConfig.js';
import { createS3Evidence } from '../server/evidenceStorage.js';
import { createApp } from '../server/app.js';
import { createDatabase } from '../server/database.js';
import { startS3Server } from './s3-server.js';

const config = {
  DATABASE_URL: 'postgresql://test:test@db.example/validation?sslmode=no-verify',
  AWS_ENDPOINT_URL_S3: 'https://storage.example', AWS_REGION: 'us-east-2', S3_BUCKET: 'validation-evidence',
  AWS_ACCESS_KEY_ID: 'test-access', AWS_SECRET_ACCESS_KEY: 'test-secret',
};

test('hosted storage cannot silently fall back to temporary SQLite or partial S3 configuration', () => {
  assert.deepEqual(storageConfig({}), { remote: false });
  assert.throws(() => storageConfig({ RENDER: 'true' }), /Persistent hosting requires/);
  assert.throws(() => storageConfig({ S3_BUCKET: 'some-bucket' }), /Persistent hosting requires/);
  for (const key of Object.keys(config)) assert.throws(() => storageConfig({ ...config, [key]: '' }));
  assert.equal(storageConfig(config).remote, true);
  assert.deepEqual(storageConfig(config).postgres.ssl, { rejectUnauthorized: true });
  assert.throws(() => storageConfig({ ...config, PGSSLMODE: 'no-verify' }));
  assert.throws(() => storageConfig({ ...config, PGSSLMODE: 'disable' }));
  assert.throws(() => storageConfig({ ...config, RENDER: 'true', PGSSLMODE: 'disable', DATABASE_URL: 'postgres://test@localhost/test' }));
  assert.equal(storageConfig({ ...config, PGSSLMODE: 'disable', DATABASE_URL: 'postgres://test@127.0.0.1/test' }).postgres.ssl, false);
  assert.throws(() => storageConfig({ ...config, AWS_ENDPOINT_URL_S3: 'http://storage.example' }));
  assert.throws(() => storageConfig({ ...config, AWS_ENDPOINT_URL_S3: 'https://user:secret@storage.example' }));
  assert.throws(() => storageConfig({ ...config, PGSSLROOTCERT: path.join(tmpdir(), randomUUID()) }), /Cannot read/);
});

test('S3 evidence survives client replacement and local staging deletion', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-s3-'));
  const remote = await startS3Server();
  let evidence = createS3Evidence(remote.options);
  try {
    await evidence.health();
    const filename = randomUUID();
    const file = { filename, path: path.join(directory, filename), size: 15 };
    writeFileSync(file.path, 'durable content');
    const key = await evidence.put(file);
    assert.equal(key, `validation-evidence/${filename}`);
    assert.equal([...remote.objects.values()][0].toString(), 'durable content');
    await evidence.close();
    rmSync(directory, { recursive: true, force: true });
    evidence = createS3Evidence(remote.options);
    const databaseDirectory = mkdtempSync(path.join(tmpdir(), 'validation-s3-metadata-'));
    const store = createDatabase(databaseDirectory);
    // This local metadata fixture only exercises the actual S3 HTTP download;
    // full PostgreSQL/redeployment persistence is tested separately.
    try {
      const record = store.create({});
      store.addAttachments(record.id, [{ id: 'durable-file', original_name: 'sample.txt', stored_name: key, size: 15, created_at: new Date().toISOString() }]);
      const { app } = createApp({ dataDir: databaseDirectory, store, evidence });
      const response = await request(app).get('/api/attachments/durable-file').expect(200);
      assert.equal(Buffer.from(response.body).toString(), 'durable content');
      assert.match(response.headers['content-disposition'], /attachment/);
      await evidence.remove(key);
      assert.equal(remote.objects.size, 0);
    } finally { store.close(); rmSync(databaseDirectory, { recursive: true, force: true }); }
  } finally { await evidence.close(); await remote.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('S3 outages return sanitized errors and never save evidence metadata', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-s3-failure-'));
  const remote = await startS3Server();
  const evidence = createS3Evidence(remote.options);
  const { app, store } = createApp({ dataDir: directory, evidence });
  try {
    const record = store.create({});
    remote.fail(true);
    await assert.rejects(evidence.health(), { status: 503 });
    const response = await request(app).post(`/api/records/${record.id}/attachments`)
      .attach('files', Buffer.from('sample'), 'sample.txt').expect(503);
    assert.match(response.body.error, /storage is unavailable/);
    assert.doesNotMatch(JSON.stringify(response.body), /test-secret-key|test-access-key|127\.0\.0\.1/);
    assert.deepEqual(store.get(record.id).attachments, []);
    assert.equal(remote.objects.size, 0);
  } finally { store.close(); await evidence.close(); await remote.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('failed metadata save rolls back remote uploads and clears staging files', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-s3-rollback-'));
  const remote = await startS3Server();
  const evidence = createS3Evidence(remote.options);
  const store = createDatabase(directory);
  const { app } = createApp({ dataDir: directory, evidence, store });
  try {
    const record = store.create({});
    store.addAttachments = () => { throw Object.assign(new Error('Metadata write failed.'), { status: 503 }); };
    await request(app).post(`/api/records/${record.id}/attachments`)
      .attach('files', Buffer.from('sample'), 'sample.txt').expect(503);
    assert.equal(remote.objects.size, 0);
    assert.deepEqual(store.get(record.id).attachments, []);
    assert.deepEqual(readdirSync(path.join(directory, 'uploads')), []);
  } finally { store.close(); await evidence.close(); await remote.close(); rmSync(directory, { recursive: true, force: true }); }
});