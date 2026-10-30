import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../server/environmentConfig.js';
import { createApp } from '../server/httpApp.js';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { createPostgresDatabase } from '../server/postgresDatabase.js';

test('defaults to SQLite without changing existing local storage', () => {
  assert.equal(readConfig({}).databaseMode, 'sqlite');
  assert.equal(readConfig({}).port, 3001);
});

test('PostgreSQL is selected by DATABASE_URL and verifies TLS by default', () => {
  const config = readConfig({ DATABASE_URL: 'postgresql://app:example@localhost/validation' });
  assert.equal(config.databaseMode, 'postgres');
  assert.equal(config.postgres.ssl.rejectUnauthorized, true);
  assert.equal(readConfig({ DATABASE_URL: 'postgresql://localhost/validation?sslmode=disable' }).postgres.ssl, false);
  const secure = readConfig({ DATABASE_URL: 'postgresql://localhost/validation?sslmode=require' });
  assert.equal(secure.postgres.ssl.rejectUnauthorized, true);
  assert.equal(new URL(secure.postgres.connectionString).searchParams.has('sslmode'), false);
  const override = readConfig({ DATABASE_URL: 'postgresql://localhost/validation?ssl=0&sslmode=require&sslnegotiation=direct' });
  const client = new pg.Client(override.postgres);
  assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
  assert.equal(new URL(override.postgres.connectionString).searchParams.has('ssl'), false);
});

test('invalid configuration fails without exposing connection credentials', () => {
  assert.throws(() => readConfig({ DATABASE_MODE: 'postgres' }), /valid PostgreSQL/);
  assert.throws(() => readConfig({ DATABASE_MODE: 'mysql' }), /sqlite or postgres/);
  assert.throws(() => readConfig({ DATABASE_URL: 'mysql://user:secret@localhost/app' }), /PostgreSQL host/);
  assert.throws(() => readConfig({ DATABASE_URL: 'postgresql://localhost/app', PGSSLMODE: 'no-verify' }), /PGSSLMODE/);
  assert.throws(() => readConfig({ RENDER: 'true' }), /DATABASE_URL/);
  assert.throws(() => readConfig({ PORT: 'NaN' }), /PORT/);
});

test('unavailable PostgreSQL health and API responses never disclose connection credentials', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-offline-'));
  const unavailable = () => { throw Object.assign(new Error('postgresql://app:private-password@private-host/database'), { code: 'ECONNREFUSED' }); };
  const { app } = createApp({ dataDir: directory, store: { databaseName: 'PostgreSQL', ping: unavailable, list: unavailable } });
  try {
    for (const endpoint of ['/api/health', '/api/records']) {
      const result = await request(app).get(endpoint).expect(503);
      assert.doesNotMatch(result.text, /private-password|private-host|postgresql:\/\//);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('PostgreSQL startup failure hides driver details and closes its pool', async () => {
  await assert.rejects(() => createPostgresDatabase({
    connectionString: 'postgresql://app:private-password@127.0.0.1:1/test',
    ssl: false,
    connectionTimeoutMillis: 100,
  }), (issue) => {
    assert.match(issue.message, /Cannot initialize PostgreSQL/);
    assert.doesNotMatch(issue.message, /private-password|127\.0\.0\.1|postgresql:\/\//);
    return true;
  });
});