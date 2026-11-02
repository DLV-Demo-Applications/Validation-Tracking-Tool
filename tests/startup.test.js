import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readConfig } from '../server/environmentConfig.js';
import { PostgresStartupError, formatStartupFailure } from '../server/startupDiagnostics.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const hosted = {
  RENDER: 'true', DATABASE_MODE: 'postgres',
  DATABASE_URL: 'postgresql://test:private-password@private-host/demo',
  RENDER_EXTERNAL_URL: 'https://validation-demo.onrender.com',
  APP_AUTH_USER: 'demo', APP_AUTH_PASSWORD: 'example-test-password-not-for-deployment',
  PGSSLMODE: 'verify-full', PGSSLROOTCERT: '', APP_ORIGIN: '', PORT: '3001',
};
const assertPrivate = (message) => assert.doesNotMatch(message, /private-password|private-host|postgresql:\/\//);

test('real startup identifies the missing Render username or password without making a database connection', () => {
  for (const [missing, expected] of [['APP_AUTH_USER', /Set APP_AUTH_USER/], ['APP_AUTH_PASSWORD', /Set APP_AUTH_PASSWORD/]]) {
    const result = spawnSync(process.execPath, ['server/startServer.js'], {
      cwd: root, env: { ...process.env, ...hosted, [missing]: '' }, encoding: 'utf8', timeout: 60_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.match(result.stderr, /No SQLite fallback/);
    assertPrivate(result.stdout + result.stderr);
  }
});

test('known PostgreSQL failures become actionable fixed text, not raw driver errors', () => {
  for (const [code, expected] of [
    ['28P01', /rejected authentication/],
    ['3D000', /does not exist/],
    ['42501', /lacks permission/],
    ['ENOTFOUND', /could not be resolved/],
    ['ECONNREFUSED', /could not be reached/],
    ['ETIMEDOUT', /could not be reached/],
    ['SELF_SIGNED_CERT_IN_CHAIN', /External Database URL/],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', /certificate verification failed/],
    ['ERR_TLS_CERT_ALTNAME_INVALID', /certificate verification failed/],
    ['unknown-private-password', /Check DATABASE_URL/],
  ]) {
    const original = Object.assign(new Error(hosted.DATABASE_URL), { code });
    const safe = new PostgresStartupError(original);
    const log = formatStartupFailure(safe, 'postgres');
    assert.match(log, expected);
    assertPrivate(log);
    assert.equal(safe.cause, undefined);
  }
  const nested = new AggregateError([Object.assign(new Error(hosted.DATABASE_URL), { code: 'ECONNREFUSED' })]);
  assert.match(new PostgresStartupError(nested).message, /could not be reached/);
});

test('unexpected startup failures hide all raw messages and identify only a known stage', () => {
  const raw = new Error(hosted.DATABASE_URL);
  assert.match(formatStartupFailure(raw, 'application'), /application or evidence directory/);
  assertPrivate(formatStartupFailure(raw, 'application'));
  assertPrivate(formatStartupFailure(raw, 'private-host'));
});

test('Render refuses disabled PostgreSQL TLS and CA read errors never disclose private paths', () => {
  assert.throws(() => readConfig({ ...hosted, PGSSLMODE: 'disable' }), /not permitted on Render/);
  assert.throws(() => readConfig({ ...hosted, PGSSLROOTCERT: 'missing-private-password/private-host.pem' }), (issue) => {
    const log = formatStartupFailure(issue, 'configuration');
    assert.match(log, /Cannot read PGSSLROOTCERT/);
    assertPrivate(log);
    return true;
  });
  assert.equal(readConfig({ DATABASE_URL: 'postgresql://localhost/local', PGSSLMODE: 'disable' }).postgres.ssl, false);
});