import { existsSync, readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnvironment(file = path.join(root, '.env')) {
  if (existsSync(file)) loadEnvFile(file);
}

export function readConfig(env = process.env) {
  const databaseMode = env.DATABASE_MODE || (env.DATABASE_URL ? 'postgres' : 'sqlite');
  if (!['sqlite', 'postgres'].includes(databaseMode)) throw new Error('DATABASE_MODE must be sqlite or postgres.');
  if (env.RENDER === 'true' && databaseMode !== 'postgres') throw new Error('Set DATABASE_URL for PostgreSQL on Render; SQLite is not enabled there by default.');
  const port = Number(env.PORT || 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const hosted = env.RENDER === 'true';
  const config = { databaseMode, port, host: hosted ? '0.0.0.0' : '127.0.0.1', dataDir: path.resolve(root, env.DATA_DIR || 'data') };
  if (hosted) {
    const origins = [env.RENDER_EXTERNAL_URL, env.APP_ORIGIN].filter(Boolean).map((value) => {
      let url;
      try { url = new URL(value); } catch { throw new Error('Set a valid HTTPS application origin.'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
        throw new Error('Application origins must be HTTPS origins without paths or credentials.');
      }
      return url.origin;
    });
    if (!origins.length) throw new Error('RENDER_EXTERNAL_URL or APP_ORIGIN is required on Render.');
    if (!env.APP_AUTH_USER || /[:\x00-\x20\x7f]/.test(env.APP_AUTH_USER) || !env.APP_AUTH_PASSWORD || env.APP_AUTH_PASSWORD.length < 24) {
      throw new Error('Set APP_AUTH_USER and a random APP_AUTH_PASSWORD of at least 24 characters on Render.');
    }
    config.hosting = { origins: [...new Set(origins)], username: env.APP_AUTH_USER, password: env.APP_AUTH_PASSWORD };
  }
  // The free Render service has ephemeral storage. Never accept evidence there.
  config.uploadsEnabled = !hosted;
  if (databaseMode === 'sqlite') return config;

  let url;
  try { url = new URL(env.DATABASE_URL); }
  catch { throw new Error('Set DATABASE_URL to a valid PostgreSQL connection URL.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length < 2) {
    throw new Error('DATABASE_URL must specify a PostgreSQL host and database.');
  }
  const sslMode = env.PGSSLMODE || url.searchParams.get('sslmode') || 'verify-full';
  if (!['disable', 'require', 'verify-full'].includes(sslMode)) throw new Error('PGSSLMODE must be disable, require, or verify-full.');
  // Do not let pg's URL parser replace our verified TLS configuration.
  for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat']) url.searchParams.delete(key);
  config.postgres = {
    connectionString: url.toString(),
    ssl: sslMode === 'disable' ? false : {
      rejectUnauthorized: true,
      ...(env.PGSSLROOTCERT ? { ca: readFileSync(path.resolve(root, env.PGSSLROOTCERT), 'utf8') } : {}),
    },
    max: 10,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
  };
  return config;
}