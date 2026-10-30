import { createApp } from './app.js';

const { app, store } = createApp();
const port = Number(process.env.PORT || 3001);
const server = app.listen(port, '127.0.0.1', () => console.log(`Validation Studio API: http://127.0.0.1:${port}`));
function shutdown() { server.close(() => { store.db.close(); process.exit(0); }); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);