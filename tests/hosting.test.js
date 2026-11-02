import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/httpApp.js';
import { readConfig } from '../server/environmentConfig.js';

const username = 'demo';
const password = 'example-test-password-not-for-real-deployment';
const origin = 'https://validation-demo.onrender.com';
const environment = { RENDER: 'true', DATABASE_URL: 'postgresql://test:example@localhost/demo', RENDER_EXTERNAL_URL: origin, APP_AUTH_USER: username, APP_AUTH_PASSWORD: password };

test('Render configuration binds publicly but requires an origin, PostgreSQL and strong authentication', () => {
  const config = readConfig(environment);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.uploadsEnabled, false);
  assert.equal(config.postgres.ssl.rejectUnauthorized, true);
  assert.deepEqual(config.hosting.origins, [origin]);
  const local = readConfig({});
  assert.equal(local.host, '127.0.0.1');
  assert.equal(local.uploadsEnabled, true);
  assert.equal(local.hosting, undefined);
  for (const change of [
    { RENDER_EXTERNAL_URL: '' },
    { RENDER_EXTERNAL_URL: 'http://example.com' },
    { RENDER_EXTERNAL_URL: 'https://example.com/path' },
    { RENDER_EXTERNAL_URL: 'https://user:private@example.com' },
    { APP_AUTH_USER: 'demo:other' },
    { APP_AUTH_USER: '' },
    { APP_AUTH_PASSWORD: '' },
    { APP_AUTH_PASSWORD: 'short' },
  ]) assert.throws(() => readConfig({ ...environment, ...change }));
  const custom = readConfig({ ...environment, APP_ORIGIN: 'https://validation.example.com' });
  assert.deepEqual(custom.hosting.origins, [origin, 'https://validation.example.com']);
});

function fixture(t, options = {}) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'validation-hosting-'));
  const result = createApp({ dataDir, ...options });
  t.after(async () => { await result.store.close(); rmSync(dataDir, { recursive: true, force: true }); });
  return { ...result, dataDir };
}

test('all four reported API routes work in local mode', async (t) => {
  const { app } = fixture(t);
  for (const endpoint of ['/api/records', '/api/settings', '/api/records/next-number', '/api/health']) {
    await request(app).get(endpoint).expect('Content-Type', /json/).expect(200);
  }
  await request(app).get('/api/next-number').expect(404);
  await request(app).get('/api/records').set('Host', 'untrusted.example').expect(403);
});

test('hosted health works for probes while records, settings, static UI and export require credentials', async (t) => {
  const { app } = fixture(t, { hosting: readConfig(environment).hosting });
  const probe = await request(app).get('/api/health').expect(200);
  assert.equal(probe.body.uploadsEnabled, false);
  assert.equal(probe.body.mode, 'protected demo');
  assert.doesNotMatch(probe.text, new RegExp(password));
  for (const endpoint of ['/', '/api/records', '/api/settings', '/api/records/next-number', '/assets/test.js', '/api/attachments/file']) {
    await request(app).get(endpoint).set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').expect('WWW-Authenticate', /Basic/).expect(401);
  }
  const auth = (method, endpoint) => request(app)[method](endpoint).set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').auth(username, password);
  await auth('get', '/api/records').expect('Content-Type', /json/).expect(200);
  await auth('get', '/api/settings').expect(200);
  await auth('get', '/api/records/next-number').expect(200);
  const created = (await auth('post', '/api/records').set('Origin', origin).send({ description: 'Hosted demo record' }).expect(201)).body;
  assert.equal(created.description, 'Hosted demo record');
  await auth('post', '/api/export').send({ ids: [created.id] }).expect(200);
  await auth('get', '/api/does-not-exist').expect('Content-Type', /json/).expect(404);
  await auth('get', '/api/records').auth(username, 'wrong-password').expect(401);
});

test('hosted restrictions reject bad hosts, forged forwarded hosts, cross-site requests and plain HTTP', async (t) => {
  const { app } = fixture(t, { hosting: readConfig(environment).hosting });
  const auth = () => request(app).post('/api/records').set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').auth(username, password);
  await auth().set('Host', 'untrusted.example').set('X-Forwarded-Host', new URL(origin).host).send({}).expect(403);
  await auth().set('Origin', 'https://untrusted.example').send({}).expect(403);
  await auth().set('Origin', 'null').send({}).expect(403);
  await auth().set('Sec-Fetch-Site', 'cross-site').send({}).expect(403);
  await auth().set('X-Forwarded-Proto', 'http').send({}).expect(403);
  assert.equal((await request(app).get('/api/health')).body.ok, true);
});

test('hosted evidence requests are refused before files can be written, without breaking Excel import', async (t) => {
  const { app, dataDir } = fixture(t, { hosting: readConfig(environment).hosting });
  const auth = (method, endpoint) => request(app)[method](endpoint).set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').auth(username, password);
  const record = (await auth('post', '/api/records').send({}).expect(201)).body;
  await auth('post', `/api/records/${record.id}/attachments`).attach('files', Buffer.from('not persisted'), 'evidence.txt').expect(403);
  await auth('get', '/api/attachments/anything').expect(403);
  await auth('delete', `/api/records/${record.id}/attachments/anything`).expect(403);
  assert.deepEqual(readdirSync(path.join(dataDir, 'uploads')), []);
  await auth('post', '/api/import/confirm').send({ records: [{ description: 'Imported without files' }] }).expect(201);
  const records = (await auth('get', '/api/records').expect(200)).body;
  assert.equal(records.length, 2);
});

test('repeated failed authentication is throttled', async (t) => {
  const { app } = fixture(t, { hosting: readConfig(environment).hosting });
  for (let i = 0; i < 30; i++) {
    await request(app).get('/api/records').set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').expect(401);
  }
  await request(app).get('/api/records').set('Host', new URL(origin).host).set('X-Forwarded-Proto', 'https').expect(429);
  await request(app).get('/api/health').expect(200);
});

test('hosted health probe returns a safe 503 when PostgreSQL is unavailable', async (t) => {
  const { app } = fixture(t, {
    hosting: readConfig(environment).hosting,
    store: {
      databaseName: 'PostgreSQL',
      ping: async () => { throw new Error('postgresql://test:private-password@private-host/demo'); },
      close: async () => {},
    },
  });
  const result = await request(app).get('/api/health').expect('Content-Type', /json/).expect(503);
  assert.match(result.body.error, /database is temporarily unavailable/);
  assert.doesNotMatch(result.text, /private-password|private-host|postgresql:/);
});