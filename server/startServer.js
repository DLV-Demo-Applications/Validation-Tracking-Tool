import { createApp } from './httpApp.js';
import { loadEnvironment, readConfig } from './environmentConfig.js';
import { createPostgresDatabase } from './postgresDatabase.js';

try {
	loadEnvironment();
	const config = readConfig();
	const postgres = config.databaseMode === 'postgres' ? await createPostgresDatabase(config.postgres) : undefined;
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
} catch {
	console.error('Startup failed. Check DATABASE_MODE, DATABASE_URL, PORT, PostgreSQL/TLS settings and, on Render, HTTPS origin and APP_AUTH_USER/APP_AUTH_PASSWORD. No SQLite fallback was used.');
	process.exitCode = 1;
}