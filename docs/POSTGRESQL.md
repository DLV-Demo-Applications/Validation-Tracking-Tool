# PostgreSQL connection and migration

PostgreSQL stores records, dropdown settings, and evidence metadata. **Evidence files remain on disk** in `DATA_DIR/uploads`. The existing one-page workflow and Excel import/export stay the same.

## Connect a database

1. Create a dedicated PostgreSQL database and application role using your database administrator or provider. The role needs permission to connect, create the application tables/indexes in its schema, and read/write those tables. Use an empty dedicated database, not a database containing unrelated tables named `records`, `settings`, or `attachments`.
2. Copy the root `.env.example` to `.env`. Enter the real connection URL directly in your local editor or hosting environment, **not in chat or source control**. `.env` is ignored by Git. Environment variables supplied by the host take precedence over the local file.
3. Set `DATABASE_MODE=postgres` and `DATABASE_URL` to your provider's PostgreSQL URL. URL-encode special characters in usernames/passwords. Do not prefix database variables with `VITE_`: those are browser-visible.
4. Choose TLS settings as described below, then restart with `npm start` (build first if needed). Development uses `npm run dev`. Tables and default dropdown settings are initialized automatically without dropping existing tables or records.
5. Open the app at `http://127.0.0.1:3001` (development: port 5173). The title bar displays **Connected to PostgreSQL** after a successful load. `GET /api/health` returns `database: "PostgreSQL"`; it returns 503 when the connectivity check fails.

No live provider connection or migration occurs just by installing the code. Without `DATABASE_URL` or a PostgreSQL mode selection, local SQLite remains the default. If PostgreSQL is selected but cannot connect, startup stops rather than silently saving records elsewhere.

## Settings

| Variable | Purpose |
|---|---|
| `DATABASE_MODE` | `postgres` or `sqlite`. Defaults to PostgreSQL when `DATABASE_URL` exists; otherwise SQLite. |
| `DATABASE_URL` | Backend PostgreSQL connection URL, including host, database, and credentials. |
| `PGSSLMODE` | `verify-full` (default), `require` (also verifies the certificate/hostname), or `disable` (local non-TLS development only). Overrides a URL `sslmode` parameter. |
| `PGSSLROOTCERT` | Optional path to the provider's CA certificate; system trust is used otherwise. Use this variable rather than URL certificate parameters. |
| `DATA_DIR` | Evidence directory; also the SQLite directory when using SQLite. Defaults to the workspace `data` folder. Relative paths resolve from the project root. |
| `PORT` | Local HTTP port, default 3001. Development's Vite proxy expects port 3001. |

The example configuration is for local PostgreSQL without TLS. **For hosted PostgreSQL change `PGSSLMODE` to `verify-full`.** Never disable certificate validation to work around a hosted connection failure; install the provider's CA instead. The app deliberately strips URL TLS/certificate options that could override its verified TLS configuration. Mutual-TLS client certificates are not configured by this example.

The server connection pool has at most 10 connections and a 10-second connection timeout. Keep the provider's connection limits in mind if running multiple app instances. Startup errors are intentionally generic to avoid logging credentials; check network/firewall rules, role permissions, database existence, and provider TLS requirements privately.

## Optional: migrate existing SQLite records

Migration is never automatic. A new PostgreSQL connection starts with an empty database until records are created, imported, or explicitly migrated.

1. Stop all app processes using the source data. Back up the entire SQLite `data` directory, including evidence and any SQLite WAL/SHM files.
2. Configure PostgreSQL as above, using a **new, unused destination**. Do not create a test record in it first. A destination that has allocated IDs is refused even if its records were later deleted.
3. Keep `DATA_DIR` pointing at the existing source directory, then run `npm run migrate:postgres -- --confirm`. Without `--confirm`, nothing is migrated. For a different source directory, use `npm run migrate:postgres -- --confirm --source="C:/path/to/old/data"`.
4. The command opens SQLite read-only and restores all records, internal IDs, editable SR numbers, versions, timestamps, settings, and evidence links in one PostgreSQL transaction. Legacy SR numbers fall back to their record ID. Number allocation resumes beyond the migrated internal sequence/current SRs. Duplicate data, missing source evidence, or destination conflicts cause failure rather than a partial import.
5. Keep `DATA_DIR/uploads` available to the app. With a separate `--source`, copy the source `uploads` folder to the destination `DATA_DIR/uploads` before using the app. **The command does not upload/copy evidence bytes.**
6. Start the app, verify saved records, download evidence, and export a workbook before retiring any backups. The SQLite database and its evidence files are not changed or removed; do not delete them until the migration is verified.

The snapshot import refuses a nonempty/previously used destination and never replaces existing records. Re-running after a successful migration is intentionally refused. To return to the original SQLite dataset, stop the app and explicitly select `DATABASE_MODE=sqlite`; PostgreSQL changes are not synchronized back to SQLite.

## Hosted PostgreSQL / Render

For a locally running app, use the provider's **external** database URL and configure its firewall to allow your machine. A provider's internal URL generally works only inside that provider's network. Store the URL privately in the server environment and use verified TLS.

The free Render demo is configured in [RENDER.md](RENDER.md). It requires a **Node Web Service**, hosted PostgreSQL with an externally trusted TLS certificate, HTTPS, and shared Basic authentication. File uploads/downloads are disabled because free service storage is temporary. PostgreSQL alone does not preserve uploaded files on an ephemeral application filesystem. Local mode keeps normal evidence storage.

On Render, use the **external** PostgreSQL URL with `PGSSLMODE=verify-full`: Render's internal URL uses self-signed certificates and does not support verified TLS without additional trust configuration. Do not disable certificate validation to work around that. Restrict external database access appropriately. Render Free Postgres expires in 30 days and has no managed backups; use it for disposable demonstrations only. A persistent production deployment needs an appropriate database plan, backup policy, per-user identity, and persistent evidence storage if files are enabled. SQLite is rejected when `RENDER=true` to prevent accidentally using ephemeral local database storage.

## Verification

- `npm test`: SQLite API regressions and configuration tests; no PostgreSQL installation required.
- `npm run test:postgres`: the same API workflows on PostgreSQL plus migration, parallel insert, stale-edit, unique-SR, and transactional rollback checks.
- `npm run build`, then `npm run test:e2e`: browser workflows on SQLite.
- `npm run test:e2e:postgres`: browser workflows on PostgreSQL (build first).

PostgreSQL tests use disposable clusters on a random loopback port with temporary local trust authentication, never your application URL or existing database. Install PostgreSQL tools on PATH (`initdb`, `pg_ctl`) or set `POSTGRES_BIN` to their directory. Temporary clusters are stopped and deleted after the run. Do not run these disposable-cluster tests as root on Unix; PostgreSQL refuses that account.