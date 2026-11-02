import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { createApp } from '../server/app.js';
import { hostingConfig } from '../server/hosting.js';

const environment = {
  RENDER: 'true', RENDER_EXTERNAL_URL: 'https://validation-demo.onrender.com',
  APP_AUTH_USER: 'demo', APP_AUTH_PASSWORD: 'test-only-password-with-32-characters',
};

test('hosted configuration requires strong credentials and an exact HTTPS origin', () => {
  assert.deepEqual(hostingConfig({}), { hosted: false });
  for (const overrides of [
    { APP_AUTH_USER: '' }, { APP_AUTH_USER: 'invalid:name' },
    { APP_AUTH_PASSWORD: 'short' }, { RENDER_EXTERNAL_URL: '' },
    { APP_ORIGIN: 'http://example.com' }, { APP_ORIGIN: 'https://example.com/' },
  ]) assert.throws(() => hostingConfig({ ...environment, ...overrides }));
  assert.equal(hostingConfig(environment).hostname, 'validation-demo.onrender.com');
  assert.equal(hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'true', APP_AUTH_USER: '', APP_AUTH_PASSWORD: '' }).publicDemo, true);
  assert.throws(() => hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'false', APP_AUTH_PASSWORD: '' }));
  assert.throws(() => hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'TRUE', APP_AUTH_PASSWORD: '' }));
  assert.throws(() => hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'true', APP_ORIGIN: 'http://example.com' }));
});

test('Render protects records, files, and UI while allowing public health probes', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-hosting-'));
  const { app, store } = createApp({ dataDir: directory, hosting: hostingConfig(environment) });
  const hosted = (method, url) => request(app)[method](url)
    .set('Host', 'validation-demo.onrender.com').set('X-Forwarded-Proto', 'https');
  const authenticated = (method, url) => hosted(method, url)
    .auth(environment.APP_AUTH_USER, environment.APP_AUTH_PASSWORD);
  try {
    const health = await request(app).get('/api/health').expect(200);
    assert.equal(health.body.temporary, true);
    for (const url of ['/', '/api/records', '/api/attachments/example']) {
      const response = await hosted('get', url).expect(401);
      assert.match(response.headers['www-authenticate'], /Basic/);
      assert.ok(response.headers['content-security-policy']);
      assert.equal(response.headers['cache-control'], 'no-store');
    }
    await hosted('get', '/api/records').auth('demo', 'wrong').expect(401);
    await authenticated('get', '/api/records').expect(200, []);
    await authenticated('get', '/api/records').set('Origin', 'https://evil.example').expect(403);
    await authenticated('get', '/api/records').set('Host', 'evil.example').expect(403);
    await authenticated('get', '/api/records').set('X-Forwarded-Proto', 'http').expect(403);
    const created = await authenticated('post', '/api/records')
      .set('Origin', environment.RENDER_EXTERNAL_URL).send({ description: 'Render demo test' }).expect(201);
    const uploaded = await authenticated('post', `/api/records/${created.body.id}/attachments`)
      .attach('files', Buffer.from('sample evidence'), 'sample.txt').expect(201);
    await authenticated('get', `/api/attachments/${uploaded.body.attachments[0].id}`).expect(200);
    await authenticated('post', '/api/export').send({ ids: [created.body.id] }).expect(200);
    await authenticated('delete', `/api/records/${created.body.id}`).send({ version: created.body.version }).expect(204);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('repeated failed authentication is throttled', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-throttle-'));
  const { app, store } = createApp({ dataDir: directory, hosting: hostingConfig(environment) });
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      await request(app).get('/api/records').set('Host', 'validation-demo.onrender.com')
        .set('X-Forwarded-Proto', 'https').expect(401);
    }
    await request(app).get('/api/records').set('Host', 'validation-demo.onrender.com')
      .set('X-Forwarded-Proto', 'https').expect(429);
    await request(app).get('/api/health').expect(200);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('public demo needs no credentials and shares records and evidence with all visitors', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-public-'));
  const hosting = hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'true', APP_AUTH_USER: '', APP_AUTH_PASSWORD: '' });
  const { app, store } = createApp({ dataDir: directory, hosting });
  const visitor = (method, url) => request(app)[method](url)
    .set('Host', hosting.hostname).set('X-Forwarded-Proto', 'https');
  try {
    assert.equal((await request(app).get('/api/health').expect(200)).body.publicDemo, true);
    const listing = await visitor('get', '/api/records').expect(200, []);
    assert.equal(listing.headers['www-authenticate'], undefined);
    assert.ok(listing.headers['content-security-policy']);
    await visitor('get', '/api/records').set('Origin', 'https://evil.example').expect(403);
    await visitor('get', '/api/records').set('Host', 'evil.example').expect(403);
    await visitor('get', '/api/records').set('X-Forwarded-Proto', 'http').expect(403);
    const created = (await visitor('post', '/api/records').send({ description: 'Public sample' }).expect(201)).body;
    assert.equal((await visitor('get', '/api/records').expect(200)).body[0].id, created.id);
    const updated = (await visitor('put', `/api/records/${created.id}`)
      .send({ version: created.version, description: 'Edited by another visitor' }).expect(200)).body;
    const uploaded = (await visitor('post', `/api/records/${created.id}/attachments`)
      .attach('files', Buffer.from('public sample only'), 'sample.txt').expect(201)).body;
    await visitor('get', `/api/attachments/${uploaded.attachments[0].id}`).expect(200);
    await visitor('post', '/api/export').send({ ids: [created.id] }).expect(200);
    await visitor('delete', `/api/records/${created.id}`).send({ version: updated.version }).expect(204);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('public demo throttles writes without blocking reads and health checks', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-public-limits-'));
  const hosting = hostingConfig({ ...environment, APP_PUBLIC_DEMO: 'true' });
  const { app, store } = createApp({ dataDir: directory, hosting });
  const visitor = (method, url) => request(app)[method](url)
    .set('Host', hosting.hostname).set('X-Forwarded-Proto', 'https');
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      await visitor('post', '/api/nonexistent').send({}).expect(404);
    }
    await visitor('post', '/api/records').send({}).expect(429);
    await visitor('get', '/api/records').expect(200);
    await request(app).get('/api/health').expect(200);
  } finally {
    store.db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});