import { createApp } from './app.js';
import { hostingConfig } from './hosting.js';

let store;
try {
	const port = Number(process.env.PORT ?? 3001);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');
	const hosting = hostingConfig();
	const created = createApp({ dataDir: process.env.DATA_DIR || undefined, hosting });
	store = created.store;
	const host = hosting.hosted ? '0.0.0.0' : '127.0.0.1';
	const server = created.app.listen(port, host, () => {
		console.log(`Validation Studio: http://${host}:${server.address().port} (${hosting.hosted ? 'temporary Render demo' : 'local SQLite'})`);
	});
	server.on('error', () => {
		console.error('Cannot start the web server. Check that PORT is available.');
		store.db.close();
		process.exitCode = 1;
	});
	let stopping = false;
	function shutdown() {
		if (stopping) return;
		stopping = true;
		server.close(() => { store.db.close(); process.exit(0); });
	}
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
} catch {
	store?.db.close();
	if (process.env.RENDER === 'true') console.error('Render startup failed. Verify APP_PUBLIC_DEMO=true or valid APP_AUTH_USER/APP_AUTH_PASSWORD (24+ characters), HTTPS APP_ORIGIN or RENDER_EXTERNAL_URL, PORT and writable DATA_DIR.');
	console.error('Startup failed. Check PORT and write access to DATA_DIR (default: data).');
	process.exitCode = 1;
}