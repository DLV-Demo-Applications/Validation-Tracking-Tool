import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/httpApp.js';
import { createPostgresDatabase } from '../server/postgresDatabase.js';

const directory = mkdtempSync(path.join(tmpdir(), 'validation-studio-browser-'));
const postgres = process.env.TEST_DATABASE === 'postgres'
	? await createPostgresDatabase({ connectionString: process.env.POSTGRES_TEST_URL, ssl: false })
	: undefined;
const { app, store } = createApp({ dataDir: directory, store: postgres });
const server = app.listen(4173, '127.0.0.1');
function shutdown() { server.close(async () => { await store.close(); rmSync(directory, { recursive: true, force: true }); process.exit(0); }); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);