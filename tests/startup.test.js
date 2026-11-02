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
    env: { ...process.env, PORT: '0', DATA_DIR: directory, DATABASE_MODE: 'postgres', DATABASE_URL: 'unused' },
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