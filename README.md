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
- SQLite locally or external PostgreSQL + S3 for durable hosting; conflict detection prevents stale record updates/deletions.

## Stack

| Layer | Technology |
|---|---|
| Frontend | JavaScript, React 19, Vite, custom CSS, Lucide icons |
| Backend | JavaScript, Node.js 24+, Express 5 REST API |
| Database | SQLite via built-in `node:sqlite`, or external PostgreSQL via `pg` |
| Excel | ExcelJS |
| Evidence | Multer staging + local filesystem or private S3-compatible object storage |
| Tests | Node test runner, Supertest, Playwright/Chromium |

The **structure, wireframe, API routes, and template mapping** are documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run

Requires Node.js 24 or newer. Dependencies and a production build have already been prepared in this workspace.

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

### Local storage configuration

No external database server, database URL, or credentials are required for local use. Without external settings, records persist in SQLite and evidence in the local uploads directory.

The server reads `PORT` (default `3001`) and `DATA_DIR` (default the project's `data` directory) from the process environment. The development proxy expects the default API port. Private environment files must be loaded explicitly using Node's `--env-file` flag; they are not automatically loaded.

### Persistent free Render hosting

See [docs/RENDER.md](docs/RENDER.md). Render runs the free web service; an external PostgreSQL database stores records/settings/evidence metadata and a private S3-compatible bucket stores evidence contents. The same saved data survives refreshes, restarts and redeploys when both provider configurations remain unchanged. The public shared app requires no login, so anyone can edit/delete/download shared data. Never use confidential records.

Render startup requires all external database/storage variables. It refuses to fall back to temporary SQLite, and the UI reports persistent storage only when both PostgreSQL and S3 are configured. Export/download the old ephemeral demo's records/evidence **before any deployment**; connecting new storage does not automatically migrate existing data. Free plans have quotas and policies, not a forever-storage guarantee.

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

The application creates `data/validation.sqlite` and `data/uploads/` on first run. They are excluded from Git. To make a complete backup, **stop the application first**, then copy the entire `data` directory, including any SQLite WAL/SHM files if present. Restore while the app is stopped. Excel exports are reports, not a full database/evidence backup.

Local mode is a **trusted local prototype without login**. It binds to `127.0.0.1` and rejects non-local hostnames/cross-origin browser access. Render mode binds publicly with HTTPS/host/origin/header safeguards and the explicit public-demo or shared-password mode. Browser tabs and public visitors share server data; reload to pick up changes from another visitor. Record version checks prevent silent overwrites, but settings use last-save-wins behavior. Evidence-list changes are not versioned.

**Do not expose local mode directly on a network or the internet.** Public mode is not private team authorization. A production team deployment still needs individual identity/authorization, upload scanning, stronger abuse prevention, pagination at the API, and an operational backup policy. No sensitive production data should be used in the public shared application.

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

PostgreSQL integration tests create isolated temporary clusters when `initdb` and `pg_ctl` are available on PATH (otherwise they skip explicitly). S3 tests use a local protocol emulator, never a real cloud account. Integration coverage replaces the entire application staging directory and reopens the database and S3 clients to verify saved records and actual evidence bytes survive.

ExcelJS's transitive `uuid` package is overridden to a patched 11.x release. ExcelJS uses only its CommonJS-compatible v4 export; Excel import/export tests cover compatibility.

## Inputs still welcome

- Your real application names and tester names.
- Any organization-specific PCR statuses, priorities, and feature decisions.
- Hosting and identity-provider requirements if this should become a shared team application.