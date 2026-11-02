import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('startup rejects an invalid HTTP port', () => {
  const result = spawnSync(process.execPath, ['server/index.js'], {
    cwd: root, env: { ...process.env, PORT: 'invalid' }, encoding: 'utf8', timeout: 60000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Check PORT and write access to DATA_DIR/);
});

test('server starts with local storage without external database configuration', { timeout: 60000 }, async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-studio-startup-'));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: { ...process.env, PORT: '0', DATA_DIR: directory, RENDER: '', DATABASE_URL: '',
      AWS_ENDPOINT_URL_S3: '', AWS_REGION: '', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', S3_BUCKET: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  let output = '';
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk; });
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Startup timed out. ${errors}`)), 45000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited: ${code}. ${errors}`)); });
      child.stdout.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    });
    const response = await fetch(`${url}/api/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).database, 'SQLite');
    assert.ok(existsSync(path.join(directory, 'validation.sqlite')));
  } finally {
    child.kill();
    await closed;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Render refuses missing durable storage without creating an ephemeral database or leaking credentials', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'validation-render-startup-'));
  const result = spawnSync(process.execPath, ['server/index.js'], {
    cwd: root, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, PORT: '0', DATA_DIR: directory, RENDER: 'true',
      APP_PUBLIC_DEMO: 'true', RENDER_EXTERNAL_URL: 'https://validation.example', APP_ORIGIN: '',
      DATABASE_URL: '', AWS_ENDPOINT_URL_S3: '', AWS_REGION: '', AWS_ACCESS_KEY_ID: '',
      AWS_SECRET_ACCESS_KEY: 'must-not-be-logged', S3_BUCKET: '' },
  });
  try {
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing DATABASE_URL/);
    assert.match(result.stderr, /No temporary database fallback/);
    assert.doesNotMatch(result.stdout + result.stderr, /must-not-be-logged/);
    assert.equal(existsSync(path.join(directory, 'validation.sqlite')), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('Render reports missing storage setting names without logging the database URL', () => {
  const secret = 'never-log-this-password';
  const result = spawnSync(process.execPath, ['server/index.js'], {
    cwd: root, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, PORT: '0', RENDER: 'true', APP_PUBLIC_DEMO: 'true',
      RENDER_EXTERNAL_URL: 'https://validation.example', APP_ORIGIN: '',
      DATABASE_URL: `postgresql://test:${secret}@example.invalid/validation`, PGSSLMODE: 'verify-full',
      AWS_ENDPOINT_URL_S3: 'https://storage.example', AWS_REGION: 'us-east-2', AWS_ACCESS_KEY_ID: '',
      AWS_SECRET_ACCESS_KEY: '', S3_BUCKET: 'validation-evidence' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing required storage settings: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY/);
  assert.doesNotMatch(result.stdout + result.stderr, /never-log-this-password|example\.invalid|postgresql:\/\//);
});