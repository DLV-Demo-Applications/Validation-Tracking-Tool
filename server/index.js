import { createApp } from './app.js';

let store;
try {
	const port = Number(process.env.PORT ?? 3001);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');
	const created = createApp({ dataDir: process.env.DATA_DIR || undefined });
	store = created.store;
	const server = created.app.listen(port, '127.0.0.1', () => {
		console.log(`Validation Studio: http://127.0.0.1:${server.address().port} (local SQLite)`);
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
	console.error('Startup failed. Check PORT and write access to DATA_DIR (default: data).');
	process.exitCode = 1;
}