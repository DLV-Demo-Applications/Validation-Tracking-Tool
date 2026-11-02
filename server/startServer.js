import { createApp } from './httpApp.js';
import { loadEnvironment, readConfig } from './environmentConfig.js';
import { createPostgresDatabase } from './postgresDatabase.js';
import { formatStartupFailure } from './startupDiagnostics.js';

let stage = 'environment';
let startupStore;
try {
	loadEnvironment();
	stage = 'configuration';
	const config = readConfig();
	stage = 'postgres';
	const postgres = config.databaseMode === 'postgres' ? await createPostgresDatabase(config.postgres) : undefined;
	startupStore = postgres;
	stage = 'application';
	const { app, store } = createApp({ dataDir: config.dataDir, store: postgres, hosting: config.hosting, uploadsEnabled: config.uploadsEnabled });
	const server = app.listen(config.port, config.host, () => {
		console.log(`Validation Studio listening on ${config.host}:${config.port} (${store.databaseName})`);
	});
	server.on('error', async () => {
		console.error('Cannot start the web server. Check that PORT is available.');
		await store.close();
		process.exitCode = 1;
	});
	function shutdown() {
		server.close(async () => { await store.close(); process.exit(0); });
	}
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
} catch (issue) {
	console.error(formatStartupFailure(issue, stage));
	if (startupStore) await startupStore.close().catch(() => {});
	process.exitCode = 1;
}