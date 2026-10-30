import { spawn } from 'node:child_process';
import { createPostgresFixture } from './postgres-fixture.js';

const browser = process.argv[2] === 'browser';
let fixture;
try {
  if (browser) fixture = await createPostgresFixture();
  const args = browser
    ? ['node_modules/@playwright/test/cli.js', 'test']
    : ['--test', 'tests/api.test.js', 'tests/postgres.integration.js'];
  const child = spawn(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, TEST_DATABASE: 'postgres', ...(fixture ? { POSTGRES_TEST_URL: fixture.options.connectionString } : {}) },
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} finally {
  if (fixture) await fixture.close();
}