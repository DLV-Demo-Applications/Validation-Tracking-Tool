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
- SQLite persistence and conflict detection to prevent stale record updates/deletions.

## Stack

| Layer | Technology |
|---|---|
| Frontend | JavaScript, React 19, Vite, custom CSS, Lucide icons |
| Backend | JavaScript, Node.js 24+, Express 5 REST API |
| Database | SQLite via built-in `node:sqlite` |
| Excel | ExcelJS |
| Evidence | Multer + local filesystem |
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

No external database server, database URL, or credentials are required. PostgreSQL integration and its migration/test commands have been removed. Records still persist locally in SQLite; removing the external database does not remove local saved-record storage.

The server reads optional `PORT` (default `3001`) and `DATA_DIR` (default the project's `data` directory) from the process environment. It no longer loads an environment file or uses PostgreSQL/TLS settings. The development proxy expects the default API port.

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

This version is deliberately a **trusted local prototype without login**, matching the selected access mode. It binds to `127.0.0.1` and rejects non-local hostnames/cross-origin browser access. Colleagues on other computers cannot connect to it yet. Browser tabs on the same machine share saved server data; reload to pick up changes from another tab. Record version checks prevent silent overwrites, but settings use last-save-wins behavior. Evidence-list changes are not versioned.

**Do not expose it directly on a network or the internet.** A shared team deployment needs decisions about hosting and identity, followed by authentication/authorization, HTTPS, hardened headers, upload scanning, rate limits, pagination at the API, and an operational backup policy. No sensitive production data should be used in an unsecured prototype.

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

ExcelJS's transitive `uuid` package is overridden to a patched 11.x release. ExcelJS uses only its CommonJS-compatible v4 export; Excel import/export tests cover compatibility.

## Inputs still welcome

- Your real application names and tester names.
- Any organization-specific PCR statuses, priorities, and feature decisions.
- Hosting and identity-provider requirements if this should become a shared team application.