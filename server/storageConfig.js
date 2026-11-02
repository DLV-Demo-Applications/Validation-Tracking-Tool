import { readFileSync } from 'node:fs';
import { ConfigurationError } from './configurationError.js';

export function storageConfig(env = process.env) {
  const remoteNames = ['AWS_ENDPOINT_URL_S3', 'AWS_REGION', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'S3_BUCKET'];
  if (!env.DATABASE_URL) {
    if (env.RENDER === 'true' || remoteNames.some((key) => env[key])) {
      throw new ConfigurationError('Missing DATABASE_URL. Persistent hosting requires DATABASE_URL and complete S3 configuration. Local SQLite is not a hosted fallback.');
    }
    return { remote: false };
  }
  let url;
  try { url = new URL(env.DATABASE_URL); } catch { throw new ConfigurationError('DATABASE_URL must be a PostgreSQL connection string.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new ConfigurationError('DATABASE_URL must be a PostgreSQL connection string.');
  const sslMode = env.PGSSLMODE || 'verify-full';
  if (!['verify-full', 'require', 'disable'].includes(sslMode)) throw new ConfigurationError('Use PGSSLMODE=verify-full for the hosted database.');
  if (sslMode === 'disable' && (env.RENDER === 'true' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new ConfigurationError('Unencrypted PostgreSQL is allowed only on local loopback, never on Render.');
  }
  const missing = remoteNames.filter((key) => !env[key]?.trim());
  if (missing.length) throw new ConfigurationError(`Missing required storage settings: ${missing.join(', ')}. Add them in Render Environment.`);
  let endpoint;
  try { endpoint = new URL(env.AWS_ENDPOINT_URL_S3); } catch { throw new ConfigurationError('AWS_ENDPOINT_URL_S3 must be an HTTPS URL.'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new ConfigurationError('AWS_ENDPOINT_URL_S3 must be an HTTPS URL without embedded credentials or query parameters.');
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.S3_BUCKET)) throw new ConfigurationError('S3_BUCKET must be a valid bucket name.');
  let ca;
  if (env.PGSSLROOTCERT) {
    try { ca = readFileSync(env.PGSSLROOTCERT, 'utf8'); } catch { throw new ConfigurationError('Cannot read PGSSLROOTCERT.'); }
  }
  return {
    remote: true,
    postgres: { connectionString: env.DATABASE_URL, ssl: sslMode === 'disable' ? false : { rejectUnauthorized: true, ...(ca ? { ca } : {}) } },
    s3: {
      endpoint: endpoint.toString(), region: env.AWS_REGION, bucket: env.S3_BUCKET,
      credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
    },
  };
}