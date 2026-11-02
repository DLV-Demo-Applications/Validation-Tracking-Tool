# Validation Tool

A local JavaScript application that replaces manual entry in **Validation_Discussed_Template.xlsx** with a customer-perspective validation workspace. The original workbook is never modified.

## Included

- One page: fill the form, save a record, and view saved records underneath. No dashboard, sidebar, wizard, or settings page.
- Simple search of saved records, with Edit/Delete actions and Show more for longer lists.
- Record creation, editing, and deletion. **Every business field is optional**; even a completely blank record can be saved. System IDs, versions, and timestamps are generated automatically.
- **SR number** appears first with an automatic suggestion. You can edit it before saving or when editing a record; it must be a positive whole number not used by another record.
- **Application** is a free-text input. Testing source has been removed from the form and Excel workflows.
- **Tested by** is an optional text input; type any tester name directly. Priority, status, category, and feature decision remain dropdowns.
- Optional dates, issue category, feature decisions, suggestions, and remarks are tucked under **More details**.
- Drag-and-drop evidence; up to 10 new files per save and 10 MB per file. Evidence downloads as an attachment, not an inline page.
- New-record text draft recovery in the same browser. Files and existing-record edits are not saved as browser drafts.
- Excel import checks the workbook and asks for confirmation before adding its records and new dropdown choices. Imports append records, never replace or deduplicate them.
- Excel export uses the original 13 columns and appends category, feature decision, and evidence filenames. Export includes records matching the current search. Evidence file contents are not embedded in Excel.
- Responsive mobile layout and locally bundled fonts.
- PostgreSQL or SQLite persistence, with conflict detection to prevent stale record updates/deletions.

## Stack

| Layer | Technology |
|---|---|
| Frontend | JavaScript, React 19, Vite, custom CSS, Lucide icons |
| Backend | JavaScript, Node.js 24.x, Express 5 REST API |
| Database | PostgreSQL via `pg`, or SQLite via built-in `node:sqlite` |
| Excel | ExcelJS |
| Evidence | Multer + local filesystem |
| Tests | Node test runner, Supertest, Playwright/Chromium |

The **structure, wireframe, API routes, and template mapping** are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Deploy on Render / fix API 404 errors

Use a **Node Web Service**, not a Static Site. Express serves both the built frontend and `/api`; publishing `dist` alone cannot run these APIs. The root [render.yaml](render.yaml) prepares a free, password-protected demo using hosted PostgreSQL, with evidence uploads disabled to avoid losing files on Render's ephemeral filesystem. See [docs/RENDER.md](docs/RENDER.md) for dashboard setup, environment variables, and verification. Render's free PostgreSQL expires after 30 days; this is not a production hosting plan.

## Run

Requires Node.js 24.x, the tested runtime pinned in the package manifest. Dependencies and a production build have already been prepared in this workspace.

### Development

```shell
npm install
npm run dev
```

Open **http://127.0.0.1:5173**. Vite proxies `/api` to the Express API at port 3001.

### Built/local application

```shell
npm run build
npm start
```

Open **http://127.0.0.1:3001**. One Express process serves both the built interface and API. Do not run this alongside the development API on the same port. Use Ctrl+C to stop.

VS Code also has a **Start Validation Studio** task for the built application.

### PostgreSQL

PostgreSQL is supported through a backend-only `DATABASE_URL`. Copy [.env.example](.env.example) to a local `.env`, enter your connection details privately, select the appropriate TLS mode, and restart the app. Tables are created automatically. The title bar and `/api/health` show the active database. An unsuccessful PostgreSQL connection stops startup; it does not silently switch to SQLite.

See [docs/POSTGRESQL.md](docs/POSTGRESQL.md) for connection settings, safe SQLite migration, evidence storage, and hosted-database considerations. Existing SQLite records remain untouched unless you explicitly migrate them.

## First use

1. The first field suggests the next SR number; change it if needed. Fill in any other fields; nothing is mandatory.
2. Type the application name and tester name directly into Application and Tested by.
3. Optionally attach evidence or open **More details** for dates and other template fields.
4. Click **Save record**. The form clears so you can add the next one.
5. Your saved records appear underneath. Use **Edit** to change one, or **Export Excel** to download them.

No initial dropdown setup is needed. There is no separate settings screen. Existing application names, tester names, records, evidence, and database storage are preserved. Legacy application/tester/source dropdown settings are ignored.

SR numbers are stored separately from internal record IDs and shown in saved records and Excel. Existing records keep their previous number. The next suggestion is fetched on load and after saving/importing, above the current SR numbers and internal ID sequence. Leave SR number blank on creation to assign it automatically; leaving it blank during an update keeps the existing number. A database unique index prevents duplicate SR numbers. Internal IDs, evidence links, and version checks are unaffected by editing SR number. Excel imports continue to assign fresh numbers rather than reuse workbook numbers.

The original template includes guidance in row 2 and auxiliary notes in later rows; these are not imported as records.

## Storage, backup, and local-team limitations

Without PostgreSQL configuration, the application creates `data/validation.sqlite` and `data/uploads/` on first run. They are excluded from Git. To make a complete SQLite backup, **stop the application first**, then copy the entire `data` directory, including any SQLite WAL/SHM files if present. Restore while the app is stopped. With PostgreSQL, back up the database using your provider or `pg_dump`, and separately back up `DATA_DIR/uploads`. Excel exports are reports, not a full database/evidence backup.

Local mode is a **trusted local prototype without login**. It binds to `127.0.0.1` and rejects non-local hostnames/cross-origin browser access. Render mode instead binds to `0.0.0.0`, requires HTTPS and shared Basic authentication, restricts hostnames/origins, and disables evidence files. Browser tabs share saved server data; reload to pick up changes from another tab. Record version checks prevent silent overwrites, but settings use last-save-wins behavior. Evidence-list changes are not versioned.

**Do not expose local mode directly on a network or the internet.** The protected Render demo is not a production identity system. A production team deployment still needs per-user authentication/authorization, upload scanning if files are enabled, stronger rate limits, API pagination, and an operational backup policy. No sensitive production data should be used in the demo.

New-record drafts use browser localStorage and may contain your form text until saved or browser storage is cleared. Uploaded files are served as downloads, but are not malware-scanned. Import accepts `.xlsx` files up to 5 MB / 5,000 rows, with headers from the original template or an export. Use only trusted workbooks/files.

Node 24.12 may print an experimental warning for `node:sqlite`; this is expected with that runtime.

## Tests

```shell
npm test
npm run build
npx playwright install chromium
npm run test:e2e
npm audit
```

API tests and browser tests use isolated temporary databases, not your workspace data. Browser screenshots are generated in `test-results/`. Tests verify that the original workbook hash is unchanged.

`npm run test:postgres` runs the API suite and PostgreSQL migration, concurrency, and rollback tests. `npm run test:e2e:postgres` runs the browser suite against PostgreSQL (build first). These commands create and remove disposable loopback-only PostgreSQL clusters; install PostgreSQL and put `initdb` and `pg_ctl` on PATH, or set `POSTGRES_BIN` to their directory. They never use `DATABASE_URL` or your existing databases.

ExcelJS's transitive `uuid` package is overridden to a patched 11.x release. ExcelJS uses only its CommonJS-compatible v4 export; Excel import/export tests cover compatibility.

## Inputs still welcome

- Your real application names and tester names.
- Any organization-specific PCR statuses, priorities, and feature decisions.
- Hosting and identity-provider requirements if this should become a shared team application.