import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';

const directory = mkdtempSync(path.join(tmpdir(), 'validation-studio-browser-'));
const { app, store } = createApp({ dataDir: directory });
const server = app.listen(4173, '127.0.0.1');
function shutdown() { server.close(() => { store.db.close(); rmSync(directory, { recursive: true, force: true }); process.exit(0); }); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);