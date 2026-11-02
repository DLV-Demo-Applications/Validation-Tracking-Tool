# Free Render demo

This Blueprint deploys one free **Node Web Service**, not a Static Site. No external database is used. Node 24 creates SQLite and uploads in `/tmp/validation-demo`.

**Use sample data only. All records and uploaded evidence are lost on restarts, redeploys, and idle spin-down.** Render currently spins free services down after 15 minutes without inbound traffic; waking can take about a minute. Export records before leaving. Excel exports contain evidence filenames, not evidence bytes: download evidence separately.

## Deploy

1. Commit and push the deployment changes to the GitHub repository connected to Render. Do not include local data, uploads, or secrets.
2. Sign in at https://dashboard.render.com/ and choose **New → Blueprint**.
3. Connect the repository and select the branch containing `render.yaml`.
4. Review the configuration. The service must be **Web Service**, runtime **Node**, plan **Free**. No database or paid disk is created.
5. Apply the Blueprint. It installs dependencies, builds the frontend, then starts Express.
6. Confirm `APP_PUBLIC_DEMO=true` in the service's **Environment** page. The Blueprint enables this explicitly.
7. Open the Render service URL. No login is required. Everyone can view, create, edit, delete, and download the same records and evidence. Use sample data only.
8. Verify `/api/health` returns JSON with `ok: true`; verify creating/editing/deleting a sample record, Excel export, and evidence upload/download.

The app automatically uses Render's `RENDER_EXTERNAL_URL` as its allowed HTTPS origin and binds to `0.0.0.0` only when `RENDER=true`. For a custom domain, set `APP_ORIGIN` to its exact HTTPS origin without a trailing slash. Local startup remains loopback-only and needs no password.

## Existing service instead of a Blueprint

Use a Node Web Service with build command `npm ci --include=dev && npm run build`, start command `npm start`, health path `/api/health`, and Node version `24`. Set `DATA_DIR=/tmp/validation-demo` and `APP_PUBLIC_DEMO=true`. Render supplies `PORT`, `RENDER`, and `RENDER_EXTERNAL_URL`. No `DATABASE_URL` is used. **An existing manual service must have APP_PUBLIC_DEMO added in Render; pushing the Blueprint alone does not set it.** Save and redeploy after changing it. Authentication variables are ignored in public mode.

Do not overwrite a production service or remove an existing database/disk to create this demo. Create a separate service if necessary.

## Protection and limits

The hosted app requires HTTPS, checks the public host/origin, and uses Helmet headers. Public mode intentionally allows everyone to access and modify shared records/files without authentication. API write requests are limited to 60 per IP per 15 minutes. This limits basic abuse but does not stop determined attackers or guarantee data availability. Health checks are public and disclose no records. Do not use sensitive records.

To restore password protection, set `APP_PUBLIC_DEMO=false` (or remove it), set `APP_AUTH_USER` and a random `APP_AUTH_PASSWORD` of at least 24 characters privately in Render, and redeploy. The Blueprint retains generated credentials for this optional protected mode. Protection remains the default unless public mode is explicitly enabled. Browser Basic-auth sessions have no app logout button; close the browser/private session when done.

Official limitations: https://render.com/docs/free