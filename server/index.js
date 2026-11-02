import { createApp } from './app.js';
import { hostingConfig } from './hosting.js';
import { createDatabase } from './database.js';
import { createPostgresDatabase } from './postgresDatabase.js';
import { createS3Evidence } from './evidenceStorage.js';
import { storageConfig } from './storageConfig.js';
import { ConfigurationError } from './configurationError.js';
import path from 'node:path';

let store;
let evidence;
let stage = 'configuration';
try {
	const port = Number(process.env.PORT ?? 3001);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigurationError('Invalid PORT.');
	const hosting = hostingConfig();
	const storage = storageConfig();
	const dataDir = process.env.DATA_DIR || path.resolve(import.meta.dirname, '..', 'data');
	stage = 'database connection and schema';
	store = storage.remote ? await createPostgresDatabase(storage.postgres) : createDatabase(dataDir);
	if (storage.remote) {
		stage = 'evidence bucket access';
		evidence = createS3Evidence(storage.s3);
		await evidence.health();
	}
	stage = 'application initialization';
	const created = createApp({ dataDir, hosting, store, evidence });
	evidence = created.evidence;
	const host = hosting.hosted ? '0.0.0.0' : '127.0.0.1';
	const server = created.app.listen(port, host, () => {
		console.log(`Validation Studio: http://${host}:${server.address().port} (${storage.remote ? 'PostgreSQL + S3 persistent storage' : 'local SQLite'})`);
	});
	server.on('error', () => {
		console.error('Cannot start the web server. Check that PORT is available.');
		void Promise.allSettled([store.close(), evidence.close()]);
		process.exitCode = 1;
	});
	let stopping = false;
	function shutdown() {
		if (stopping) return;
		stopping = true;
		server.close(async () => {
			await Promise.allSettled([store.close(), evidence.close()]);
			process.exit(0);
		});
	}
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
} catch (error) {
	await Promise.allSettled([store?.close(), evidence?.close()]);
	console.error(`Startup failed during ${stage}.`);
	if (error instanceof ConfigurationError) console.error(error.message);
	if (process.env.RENDER === 'true') console.error('Render requires DATABASE_URL, verified PostgreSQL TLS, and complete S3 bucket credentials. Check APP_PUBLIC_DEMO, HTTPS public origin, and provider access permissions. No temporary database fallback is enabled.');
	console.error('Startup failed. Check PORT and write access to DATA_DIR (default: data).');
	process.exitCode = 1;
}