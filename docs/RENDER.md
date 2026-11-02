# Free Render demo

This Blueprint deploys one free **Node Web Service**, not a Static Site. No external database is used. Node 24 creates SQLite and uploads in `/tmp/validation-demo`.

**Use sample data only. All records and uploaded evidence are lost on restarts, redeploys, and idle spin-down.** Render currently spins free services down after 15 minutes without inbound traffic; waking can take about a minute. Export records before leaving. Excel exports contain evidence filenames, not evidence bytes: download evidence separately.

## Deploy

1. Commit and push the deployment changes to the GitHub repository connected to Render. Do not include local data, uploads, or secrets.
2. Sign in at https://dashboard.render.com/ and choose **New → Blueprint**.
3. Connect the repository and select the branch containing `render.yaml`.
4. Review the configuration. The service must be **Web Service**, runtime **Node**, plan **Free**. No database or paid disk is created.
5. Apply the Blueprint. It installs dependencies, builds the frontend, then starts Express.
6. In the service's **Environment** page, privately reveal the generated `APP_AUTH_PASSWORD`. The username is `demo`. Never paste the password into chat or commit it.
7. Open the Render service URL and enter those credentials in the browser's sign-in prompt.
8. Verify `/api/health` returns JSON with `ok: true`; verify creating/editing/deleting a sample record, Excel export, and evidence upload/download.

The app automatically uses Render's `RENDER_EXTERNAL_URL` as its allowed HTTPS origin and binds to `0.0.0.0` only when `RENDER=true`. For a custom domain, set `APP_ORIGIN` to its exact HTTPS origin without a trailing slash. Local startup remains loopback-only and needs no password.

## Existing service instead of a Blueprint

Use a Node Web Service with build command `npm ci --include=dev && npm run build`, start command `npm start`, health path `/api/health`, and Node version `24`. Set `DATA_DIR=/tmp/validation-demo`, `APP_AUTH_USER`, and a random `APP_AUTH_PASSWORD` of at least 24 characters privately in Render. Render supplies `PORT`, `RENDER`, and `RENDER_EXTERNAL_URL`. No `DATABASE_URL` is used.

Do not overwrite a production service or remove an existing database/disk to create this demo. Create a separate service if necessary.

## Protection and limits

The hosted app requires HTTPS, checks the public host/origin, uses Helmet headers, and protects UI/API/files with HTTP Basic authentication and failed-request throttling. Health checks are public and disclose no records. This is a shared-password demo, not individual user accounts or a production authorization system. Browser Basic-auth sessions have no app logout button; close the browser/private session when done. Do not use sensitive records.

Official limitations: https://render.com/docs/free