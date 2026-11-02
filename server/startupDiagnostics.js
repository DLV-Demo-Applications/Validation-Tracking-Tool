// Only application-authored messages may reach startup logs. Never print raw
// driver errors, causes, environment values, connection URLs, or certificate paths.
export class StartupConfigurationError extends Error {}

const databaseHints = new Map([
  ['28P01', 'PostgreSQL rejected authentication. Check the credentials in DATABASE_URL privately.'],
  ['28000', 'PostgreSQL rejected access. Check the database role, credentials, and provider access policy.'],
  ['3D000', 'The PostgreSQL database does not exist. Create it or correct the database name in DATABASE_URL.'],
  ['42501', 'The PostgreSQL role lacks permission to create or access the application tables.'],
  ...['ENOTFOUND', 'EAI_AGAIN'].map((code) => [code, 'The PostgreSQL hostname could not be resolved. Check the provider connection URL and DNS.']),
  ...['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH'].map((code) => [code, 'PostgreSQL could not be reached. Check database availability, port, and provider firewall/outbound IP rules.']),
  ...['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'].map((code) => [code, 'PostgreSQL TLS certificate verification failed. For Render Postgres use its External Database URL, not its self-signed Internal URL. For another provider, check its trusted CA. Do not disable certificate verification.']),
]);

function databaseHint(issue, depth = 0) {
  if (!issue || depth > 3) return undefined;
  if (databaseHints.has(issue.code)) return databaseHints.get(issue.code);
  if (issue instanceof AggregateError) {
    for (const nested of issue.errors) {
      const hint = databaseHint(nested, depth + 1);
      if (hint) return hint;
    }
  }
}

export class PostgresStartupError extends Error {
  constructor(issue) {
    super(`Cannot initialize PostgreSQL. ${databaseHint(issue) || 'Check DATABASE_URL, network access, TLS, and database permissions.'}`);
  }
}

const stages = {
  environment: 'loading the local environment file',
  configuration: 'validating server configuration',
  postgres: 'initializing PostgreSQL',
  application: 'initializing the application or evidence directory',
};

export function formatStartupFailure(issue, stage) {
  const detail = issue instanceof StartupConfigurationError || issue instanceof PostgresStartupError
    ? issue.message
    : `Failed while ${stages[stage] || 'starting the server'}. Check server configuration and filesystem permissions.`;
  return `Startup failed: ${detail} No SQLite fallback was used.`;
}