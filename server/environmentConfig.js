import { existsSync, readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StartupConfigurationError } from './startupDiagnostics.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnvironment(file = path.join(root, '.env')) {
  try { if (existsSync(file)) loadEnvFile(file); }
  catch { throw new StartupConfigurationError('Cannot read the local environment file. Check its permissions and format privately.'); }
}

export function readConfig(env = process.env) {
  const databaseMode = env.DATABASE_MODE || (env.DATABASE_URL ? 'postgres' : 'sqlite');
  if (!['sqlite', 'postgres'].includes(databaseMode)) throw new StartupConfigurationError('DATABASE_MODE must be sqlite or postgres.');
  if (env.RENDER === 'true' && databaseMode !== 'postgres') throw new StartupConfigurationError('Set DATABASE_URL for PostgreSQL on Render; SQLite is not enabled there by default.');
  const port = Number(env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new StartupConfigurationError('PORT must be between 1 and 65535.');
  const hosted = env.RENDER === 'true';
  const config = { databaseMode, port, host: hosted ? '0.0.0.0' : '127.0.0.1', dataDir: path.resolve(root, env.DATA_DIR || 'data') };
  if (hosted) {
    const origins = [env.RENDER_EXTERNAL_URL, env.APP_ORIGIN].filter(Boolean).map((value) => {
      let url;
      try { url = new URL(value); } catch { throw new StartupConfigurationError('Set a valid HTTPS application origin.'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new StartupConfigurationError('Application origins must be HTTPS origins without paths or credentials.');
      }
      return url.origin;
    });
    if (!origins.length) throw new StartupConfigurationError('RENDER_EXTERNAL_URL or APP_ORIGIN is required on Render.');
    if (!env.APP_AUTH_USER || /[:\x00-\x20\x7f]/.test(env.APP_AUTH_USER)) throw new StartupConfigurationError('Set APP_AUTH_USER in Render Environment to a username without spaces or a colon.');
    if (!env.APP_AUTH_PASSWORD || env.APP_AUTH_PASSWORD.length < 24) throw new StartupConfigurationError('Set APP_AUTH_PASSWORD in Render Environment to a random password of at least 24 characters.');
    config.hosting = { origins: [...new Set(origins)], username: env.APP_AUTH_USER, password: env.APP_AUTH_PASSWORD };
  }
  // The free Render service has ephemeral storage. Never accept evidence there.
  config.uploadsEnabled = !hosted;
  if (databaseMode === 'sqlite') return config;

  let url;
  try { url = new URL(env.DATABASE_URL); }
  catch { throw new StartupConfigurationError('Set DATABASE_URL to a valid PostgreSQL connection URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw new StartupConfigurationError('DATABASE_URL must specify a PostgreSQL host and database.');
  }
  const sslMode = env.PGSSLMODE || url.searchParams.get('sslmode') || 'verify-full';
  if (!['disable', 'require', 'verify-full'].includes(sslMode)) throw new StartupConfigurationError('PGSSLMODE must be disable, require, or verify-full.');
  if (hosted && sslMode === 'disable') throw new StartupConfigurationError('PGSSLMODE=disable is not permitted on Render. Use a hosted external DATABASE_URL and PGSSLMODE=verify-full.');
  let ca;
  if (env.PGSSLROOTCERT && sslMode !== 'disable') {
    try { ca = readFileSync(path.resolve(root, env.PGSSLROOTCERT), 'utf8'); }
    catch { throw new StartupConfigurationError('Cannot read PGSSLROOTCERT. Check that the provider CA file exists and is readable by the server.'); }
  }
  // Do not let pg's URL parser replace our verified TLS configuration.
  for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat']) url.searchParams.delete(key);
  config.postgres = {
    connectionString: url.toString(),
    ssl: sslMode === 'disable' ? false : {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    },
    max: 10,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  };
  return config;
}