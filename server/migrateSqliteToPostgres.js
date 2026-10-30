import path from 'node:path';
import { loadEnvironment, readConfig } from './environmentConfig.js';
import { createPostgresDatabase } from './postgresDatabase.js';
import { readSqliteSnapshot } from './sqliteSnapshot.js';

let destination;
try {
  if (!process.argv.includes('--confirm')) {
    throw new Error('Stop the app, back up data, then run npm run migrate:postgres -- --confirm. No data has been changed.');
  }
  loadEnvironment();
  const config = readConfig();
  if (config.databaseMode !== 'postgres') throw new Error('Configure DATABASE_MODE=postgres and DATABASE_URL before migrating.');
  const sourceArg = process.argv.find((arg) => arg.startsWith('--source='));
  const sourceDir = sourceArg ? path.resolve(sourceArg.slice('--source='.length)) : config.dataDir;
  const snapshot = readSqliteSnapshot(sourceDir);
  destination = await createPostgresDatabase(config.postgres);
  const result = await destination.restoreSnapshot(snapshot);
  console.log(`Migrated ${result.records} records and ${result.attachments} evidence links to PostgreSQL.`);
  console.log('The original SQLite database and evidence files were not changed.');
  console.log('Evidence remains on disk: keep DATA_DIR pointing to the source directory, or copy its uploads folder to persistent storage.');
} catch (issue) {
  // Database-driver errors must never expose connection strings or passwords.
  const safe = !issue.code && !issue.message?.includes('://');
  console.error(safe ? issue.message : 'Migration failed and was rolled back. Check the destination database and connection settings.');
  process.exitCode = 1;
} finally {
  if (destination) await destination.close();
}