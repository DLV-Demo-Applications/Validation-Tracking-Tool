# Render demo deployment and API 404 troubleshooting

## Why all four API requests fail

The APIs already exist in Express: `/api/records`, `/api/settings`, `/api/records/next-number`, and `/api/health`. There is no `/api/next-number` route. The frontend correctly uses same-origin `/api` URLs.

A Render **Static Site** serves the Vite build but cannot execute Express or connect to PostgreSQL. All `/api` requests can therefore return 404 (or HTML if a catch-all rewrite is configured). Changing the publish directory to `dist` fixes only static files, not APIs. A stopped backend behind a development proxy more commonly causes a connection/502 error.

Deploy **one Node Web Service** serving both the frontend and API. Do not use `vite preview` as the production server, add a `/api` SPA rewrite, remove the `/api` prefix, or put database credentials in frontend variables.

## Free demo setup

1. Push the deployment changes, including the root [render.yaml](../render.yaml), to `DLV-Demo-Applications/Validation-Tracking-Tool` on GitHub.
2. Obtain an empty, dedicated **hosted PostgreSQL** database. A PostgreSQL instance on your computer at `localhost` cannot be reached from Render. If using Render Postgres, create a **Free** database and use its **External Database URL**, not its internal URL. The external connection must allow traffic from your Render service; prefer the service's listed outbound IP ranges over allowing all IPs. Another hosted provider with a trusted TLS certificate also works. Do not migrate existing evidence metadata to this file-free demo.
3. In the [Render Dashboard](https://dashboard.render.com/), select **New → Blueprint**, authorize access to the correct GitHub repository, and select `main`. Review that the service plan is **Free**. Paste `DATABASE_URL` privately when prompted. Never paste passwords or URLs containing passwords in chat.
4. Apply the Blueprint. It creates a **Node Web Service**, not a Static Site. The server binds to `0.0.0.0` and Render's `PORT`. `RENDER_EXTERNAL_URL` supplies the exact allowed HTTPS origin automatically. For a custom domain, add `APP_ORIGIN` containing only its HTTPS origin.
5. After deployment, open the service URL. Sign in through the browser's password prompt with username **demo** and the generated `APP_AUTH_PASSWORD` from the service's **Environment** page. View/copy that password privately; do not send it to an assistant. You may replace it with a strong random password of at least 24 characters. All users share this credential; there is no per-user identity, logout button, role separation, or audit trail. Close the browser session to clear cached Basic credentials.
6. Confirm `/api/health` returns JSON with `ok: true`, `database: "PostgreSQL"`, and `uploadsEnabled: false`. This minimal operational endpoint is public for Render's health probe. All record/settings/export APIs and the app itself require authentication. Save a disposable record, reload it, and export Excel before relying on the demo.

If the repository is private, authorize Render's GitHub integration to read it. No CLI credentials are included in this repository. A deployment cannot be launched from this workspace without Render account authorization.

### Existing dashboard service

An existing Static Site cannot be converted into a Node service simply by changing its publish directory. Create a **Web Service** instead. Manual equivalents of the Blueprint:

| Setting | Value |
| --- | --- |
| Repository | `DLV-Demo-Applications/Validation-Tracking-Tool` |
| Branch | `main` |
| Runtime | Node |
| Instance | Free |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check | `/api/health` |
| Publish directory | Not applicable to a Web Service |
| `NODE_VERSION` | `24` |
| `NODE_ENV` | `production` |
| `DATABASE_MODE` | `postgres` |
| `DATABASE_URL` | Hosted external PostgreSQL URL, entered privately |
| `PGSSLMODE` | `verify-full` |
| `APP_AUTH_USER` | `demo` (or your chosen nonempty username, without spaces/colon) |
| `APP_AUTH_PASSWORD` | Strong random password, at least 24 characters, entered privately |

Missing database, credentials, or HTTPS origin stops hosted startup rather than exposing records or falling back to SQLite. Deploy the changed commit; old commits still bind only to localhost and reject public hostnames. Replacing a Static Site changes the service URL; open the new Web Service URL.

### Build succeeds, but startup exits

If the service has **only `DATABASE_URL` set**, open its **Environment** page and add the settings from the table above. In particular, both `APP_AUTH_USER` and a random `APP_AUTH_PASSWORD` of at least 24 characters are required. The server validates these before attempting a PostgreSQL connection. Use a password manager to create the password; enter it directly in Render, never in chat or Git.

If the URL is Render's **Internal Database URL**, replace it privately with the **External Database URL** from the database's Connect menu and set `PGSSLMODE=verify-full`. Allow the web service's outbound IP ranges in the database's external access rules. Do not use `PGSSLMODE=disable` or turn off certificate checking.

Saving [render.yaml](../render.yaml) in the repository does **not** apply its environment settings to a manually created Web Service. Configure them manually or explicitly create/sync a Blueprint. Node is pinned to `24.x` in the package manifest; `NODE_VERSION=24` can also be set in Render. The earlier `>=24.0.0` range selected Node 26, but that is not evidence that Node 26 caused the startup failure.

After saving the environment settings, redeploy. New diagnostics name the missing setting or safely classify PostgreSQL authentication, DNS/network, database, permissions, and certificate failures without printing credentials. A successful deploy prints `Validation Studio listening on 0.0.0.0:...`; `/api/health` then returns JSON rather than 404.

## Important limits

- **Demo, not production.** Free Render services sleep after 15 minutes idle; first load can take about a minute. Workspace compute/build/bandwidth quotas apply; review billing/spend limits to avoid supplementary usage charges.
- **No evidence files.** Free service files disappear on restart/redeploy/sleep. The UI hides file controls and the server rejects evidence requests before Multer writes any bytes. Text remarks and Excel workflows remain available. Local mode keeps normal evidence uploads. Enabling persistent uploads needs a separate implementation/configuration and a paid disk or object storage.
- **Render Free Postgres expires in 30 days**, has 1 GB storage, and no managed backups. Only one free database per workspace is allowed. Export reports regularly and arrange full database backups before expiry; Excel is not a complete database backup. Use the provider's documented backup procedure. Do not use this deployment for sensitive or irreplaceable production data.
- Hosted database TLS verifies certificates and hostnames. Render's **internal** PostgreSQL URL uses self-signed certificates and is incompatible with this configuration; use the **external** URL with its Render-managed certificate rather than disabling verification.
- Basic authentication plus failed-request throttling is suitable only as a demo gate. Production needs proper user identity/authorization, stronger abuse controls, operational monitoring, backup/restore drills, and upload scanning if files are added.
- Nothing automatically copies or deletes your local records, SQLite database, PostgreSQL database, or evidence files.

## If it still fails

- **404/HTML for every API:** check the browser's full Request URL and make sure it points to the new Node Web Service, not the old Static Site. Confirm the deploy logs show `npm start` and `Validation Studio listening on 0.0.0.0:...`.
- **401:** authenticate with the server-side demo credential.
- **403:** use the HTTPS Render URL or configured `APP_ORIGIN`; cross-origin requests/unknown Host headers are deliberately refused. Evidence endpoints are deliberately disabled.
- **503/startup failure:** check database availability, external network rules, verified TLS, and the required environment variables privately. Never post raw connection strings in logs or chat.
- **Local development:** `npm run dev` starts Express on 3001 and Vite on 5173 with its `/api` proxy. For the built app, build then use `npm start` and open port 3001. A separate static server does not run the APIs.