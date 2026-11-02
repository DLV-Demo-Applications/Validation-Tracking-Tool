# Persistent storage on free Render

Render runs the application on a **free Node Web Service**. Records/settings/evidence metadata live in an external PostgreSQL database; uploaded file contents live in an external private S3-compatible bucket. Render's local directory is only upload staging. A refresh, application restart, idle spin-down, or redeploy does not delete externally saved data.

**This is persistence across app deployments, not a forever guarantee.** Provider quotas, account deletion, branch resets/deletion, credential revocation, outages and public users deleting records still apply. Keep database and file backups. The public application intentionally lets anyone read, add, edit, delete, or download shared data; do not enter sensitive information.

## Before changing the existing demo

**Export existing records and download every evidence file before any redeploy.** The current SQLite database and uploads are on Render's ephemeral filesystem and can disappear when the service restarts or sleeps. Deploying external storage does not automatically transfer that data. Previously lost files cannot be recovered by connecting a new database.

The supported browser transfer is: export Excel, download evidence separately, configure the new storage, deploy, import the workbook, and reattach the downloaded files. Excel import assigns fresh SR/internal IDs and does not preserve old timestamps or versions. Do not treat Excel as a complete backup. Local SQLite data is left untouched; no automatic import or overwrite is performed.

## 1. Create durable storage on Neon's free plan

1. Sign in at https://console.neon.tech/ and create or select a project you own. Do not use an expiring/unclaimed project for durable storage.
2. Select a region supporting Object Storage: **US East (Ohio), US East (N. Virginia), Europe (Frankfurt), or Asia Pacific (Singapore)**. If an existing project is outside those regions, do not move or replace it without planning; choose a supported project for the app.
3. Use the same long-lived branch for the database and storage (for example `production` or `main`). Never reset/delete that branch to deploy frontend changes.
4. Open **Connect**, select the database, and copy its **pooled PostgreSQL connection string** privately. This becomes `DATABASE_URL`.
5. On that same branch open **Object storage → New bucket** and create `validation-evidence` with **private** access. The backend proxies downloads; direct public bucket access is unnecessary.
6. Open **Connect → Storage** and obtain `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`. The credential must have storage read/write access. Copy these privately into Render, never into chat or Git.

As checked on November 2, 2026, Neon advertises a free plan with database and object-storage allowances. Check current availability and quotas at https://neon.com/pricing before creating resources. Remain on the free plan; no paid resources are provisioned by this repository. A different PostgreSQL provider and S3-compatible provider can also be used with the same configuration. Do not use Render's expiring 30-day free Postgres as a forever-storage assumption.

Official storage instructions: https://neon.com/docs/storage/get-started and https://neon.com/docs/storage/authentication

## 2. Configure the existing Render service privately

In **Render → service → Environment**, set:

| Variable | Value |
| --- | --- |
| `APP_PUBLIC_DEMO` | `true` for the chosen public no-login shared app |
| `DATABASE_URL` | Pooled external PostgreSQL URL |
| `PGSSLMODE` | `verify-full` |
| `AWS_ENDPOINT_URL_S3` | HTTPS branch S3 endpoint from the provider |
| `AWS_REGION` | Storage region, e.g. `us-east-2` |
| `AWS_ACCESS_KEY_ID` | Storage access key ID |
| `AWS_SECRET_ACCESS_KEY` | Storage secret key |
| `S3_BUCKET` | `validation-evidence` |
| `NODE_VERSION` | `24` |
| `DATA_DIR` | `/tmp/validation-demo` (temporary staging only) |

Render supplies `PORT`, `RENDER=true`, and `RENDER_EXTERNAL_URL`. No database or S3 credentials go into `VITE_*` variables. If set, `APP_ORIGIN` must be the exact public HTTPS origin without a trailing slash. Delete obsolete `APP_ORIGIN` values when using the default Render URL.

The app verifies PostgreSQL TLS certificates even if a URL has `sslmode=require` or another SSL flag. Keep certificate verification enabled. Providers with private CAs require `PGSSLROOTCERT` pointing at a securely deployed CA certificate file; do not switch TLS off. S3 endpoints must use HTTPS. Restrict provider access to appropriate Render outbound IP ranges where supported.

Service settings:

- Type/runtime: **Web Service / Node**, not Static Site.
- Plan: **Free**.
- Build command: `npm ci --include=dev && npm run build`.
- Start command: `npm start`.
- Health path: `/api/health`.
- Branch: the branch containing these changes.

Save all settings, then deploy the updated code. An existing manual service does not import environment values merely because `render.yaml` was pushed. Blueprint secrets marked `sync: false` are prompted only when creating a Blueprint; add new secrets manually on existing services.

## 3. New Render service via Blueprint

After the code is pushed, select **New → Blueprint**, connect the repository and branch, review the **Free** service, and fill the prompted private PostgreSQL/S3 values. The Blueprint creates no external database, bucket or paid disk. It retains optional generated login credentials, ignored while `APP_PUBLIC_DEMO=true`.

## 4. Verify persistence

1. Open `/api/health`. Expect `ok: true`, `database: PostgreSQL`, `evidence: S3`, `persistent: true`, and `temporary: false`.
2. Save a sample record and upload a sample evidence file. Refresh and verify both.
3. Redeploy the **same service against the same external database and bucket**.
4. Verify the record, its SR, version, settings, and actual downloaded evidence bytes remain.
5. Restore your previously exported records/files if needed.

Startup checks database/schema and bucket access. Missing or unreachable external storage stops startup; **there is no silent temporary SQLite fallback on Render**. Schema initialization only creates missing namespaced `validation_*` tables; existing rows are not dropped, seeded over, or reset. A provider URL/bucket/branch change points at different data, not a migration.

Local use without external settings still creates SQLite and local uploads. Environment values are read from the process; a private `.env` can be loaded explicitly with Node's `--env-file` flag. The checked-in `.env.example` contains placeholders only.

## Security, cleanup, and backups

- Public mode is deliberately shared. A private bucket protects provider access, but app evidence downloads are public. To require a shared password, remove/set `APP_PUBLIC_DEMO=false` and privately set `APP_AUTH_USER` and a random `APP_AUTH_PASSWORD` of at least 24 characters.
- HTTPS, host/origin checks, Helmet and public API write throttling remain enabled. This is not a production authorization system, spam prevention system, or malware scanner. Public users can exhaust quotas or delete saved data.
- Upload bytes go to S3 before metadata is committed. A failed batch rolls back metadata and attempts removal of uploaded objects; staging files are removed. A provider timeout/crash can still leave unreferenced objects. Failed deletion cleanup logs a safe warning; reconcile unreferenced keys against database metadata before any provider-side removal. Never bulk-delete the entire bucket to clear temporary files. Neon currently does not enforce S3 lifecycle/versioning rules, so do not depend on them for cleanup or backups.
- Maintain independent PostgreSQL backups and a matching copy of the `validation-evidence/` objects. Restore both together; Excel contains filenames, not evidence bytes, and is not a full backup.
- Render still sleeps when idle, so the first request can be slow. External compute sleep is not data deletion. Free provider limits can suspend availability; see https://render.com/docs/free and https://neon.com/pricing.