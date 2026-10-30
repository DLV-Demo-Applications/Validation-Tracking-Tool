import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';

const execute = promisify(execFile);

export async function createPostgresFixture() {
  const binary = (name) => process.env.POSTGRES_BIN ? path.join(process.env.POSTGRES_BIN, name) : name;
  const directory = await mkdtemp(path.join(tmpdir(), 'validation-postgres-'));
  const data = path.join(directory, 'cluster');
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  let running = false;
  try {
    await execute(binary('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8', '--no-sync'], { timeout: 120000 });
    await execute(binary('pg_ctl'), ['-D', data, '-l', path.join(directory, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -F`, '-w', 'start'], { timeout: 120000 });
    running = true;
  } catch (issue) {
    await rm(directory, { recursive: true, force: true });
    throw new Error(`Cannot start isolated PostgreSQL tests (${issue.code || 'startup failed'}). Install PostgreSQL and put initdb/pg_ctl on PATH, or set POSTGRES_BIN.`);
  }
  return {
    options: { connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres`, ssl: false, max: 10, connectionTimeoutMillis: 10000 },
    async close() {
      if (running) {
        await execute(binary('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { timeout: 60000 });
        running = false;
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}