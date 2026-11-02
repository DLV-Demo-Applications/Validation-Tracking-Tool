# Validation Tool — simple structure & wireframe

## Stack

- **Frontend:** JavaScript, React 19, Vite, custom responsive CSS, Lucide icons.
- **Backend:** JavaScript, Node.js 24+, Express 5 REST API.
- **Database:** local SQLite using Node's built-in `node:sqlite`, or external PostgreSQL using `pg`; parameterized queries, transactions, optimistic concurrency.
- **Excel:** ExcelJS reads the supplied workbook and exports the original 13 columns plus category, feature decision, and evidence filenames.
- **Evidence:** Multer staging (10 MB/file, 10 files/request); local disk locally or external private S3-compatible storage when hosted. Downloads are proxied as attachments.
- **Tests:** Node test runner + Supertest API tests; Playwright browser tests.

No cloud service, login, telemetry, or external database is required. This is a trusted local prototype, bound to loopback by default. Do not expose it publicly without authentication, HTTPS, authorization, malware scanning, rate limits, and a backup/deployment strategy.

For Render, external PostgreSQL and S3 are mandatory so restarts/redeploys do not erase data. `storageConfig` validates complete configuration and verified TLS, `postgresDatabase` implements the async record/metadata store, and `evidenceStorage` implements local/S3 file storage. No hosted SQLite fallback exists. `APP_PUBLIC_DEMO=true` intentionally enables shared unauthenticated CRUD/downloads; otherwise hosted credentials are required. HTTPS, host/origin checks, Helmet, and write throttling remain. See [RENDER.md](RENDER.md) for private provider configuration and backup limitations.

## Wireframe

```text
┌─────────────────────────────────────────────────────────────────┐
│ Validation Tool                                                 │
│ Fill in what you know. Save. Export to Excel.                    │
├─────────────────────────────────────────────────────────────────┤
│ Add a record                           All fields are optional  │
│ SR number (auto)     PCR number          Application (text)      │
│ Description                                                     │
│ Actual behavior                  Expected behavior              │
│ Priority         Status               Tested by (text)          │
│ ▸ More details (dates, remarks, feature suggestions)              │
│ Evidence (optional)                             Attach files    │
│ [Save record] [Clear]                                           │
├─────────────────────────────────────────────────────────────────┤
│ Saved records                    Import Excel   [Export Excel]  │
│ [Search saved records…]                                         │
│ SR | PCR | Description | Application | Priority | Status | Actions│
└─────────────────────────────────────────────────────────────────┘
```

## Project structure

```text
ValidationTool/
├── Validation_Discussed_Template.xlsx  # original; never modified
├── index.html
├── package.json
├── vite.config.js
├── src/
│   ├── main.jsx
│   ├── App.jsx                       # load data, messages, select/delete records
│   ├── RecordForm.jsx                # optional fields, draft, evidence, save
│   ├── RecordsList.jsx               # search, table, Excel import/export
│   ├── api.js                        # API client and download helpers
│   └── styles.css
├── shared/
│   └── schema.js                     # field definitions, dropdown defaults
├── server/
│   ├── index.js                      # API entry point
│   ├── app.js                        # REST routes, files, Excel workflows
│   ├── database.js                   # persistence and version checks
│   ├── postgresDatabase.js           # external record/metadata persistence
│   ├── evidenceStorage.js            # local/S3 file adapters
│   ├── storageConfig.js              # external configuration and TLS validation
│   ├── hosting.js                    # hosted public/protected access
│   └── workbook.js                   # Excel mapping
├── tests/
│   ├── api.test.js
│   └── app.spec.js
├── docs/ARCHITECTURE.md
└── data/                             # created on first start; gitignored
    ├── validation.sqlite
    └── uploads/
```

## Template mapping

SR No → editable positive whole number, suggested automatically and stored separately from the internal database ID; PCR Number → optional text; Application Name → free-text input; Description → text; Actual Behavior/Issues → textarea; Expected → textarea; Priority → dropdown; Status → dropdown; Closure Date / Reported Date → optional date pickers; Tested by → free-text input; Evidence/Remark → remarks plus uploaded files; suggestion to Feature → textarea.

Added fields: issue category (Bug/Enhancement) and feature decision (Accepted as a feature/Rejected/Backlog/Under Evaluation). Testing source is no longer an active field or Excel column. Application and Tested by accept any text without configuring choices; no setup or separate settings page is needed. Less-frequent template fields are inside More details. Old application/tester/source settings are ignored without requiring a database migration. Existing tester names remain available when editing records and are preserved in Excel import/export.

## Data flows

The frontend has three components with separate jobs. `App` loads shared data and handles messages; `RecordForm` owns the current form and attachments; `RecordsList` owns search, pagination, and Excel actions. The shared `run` function handles busy/error state for every action. There is no state library or extra service layer. Selecting a record or clearing the form resets only the form, not the saved-records search.

The interface remains one page: the application title, the optional form, and saved records. No promotional welcome/header row is shown. Emerald/sage styling, section icons, textual priority/status badges, unsaved-change hints, busy indicators, and search-reset actions improve clarity without adding dashboards or navigation. Responsive layouts are checked at 320, 390, 768, and 1440 pixels; table overflow stays inside its scroll container. Keyboard focus is visible and animation respects reduced-motion preferences.

1. Browser loads settings, records, and the next SR suggestion from `/api/settings`, `/api/records`, and `/api/records/next-number`. The suggestion is above both current SR numbers and the internal AUTOINCREMENT sequence. SR numbers are editable positive whole numbers, stored as `srNumber` in record JSON; older records fall back to their existing ID without changing their data. A unique expression index prevents duplicate numbers. Blank creation assigns a number automatically; blank updates preserve the existing one. Internal IDs remain unchanged, so evidence links and version checks continue working. Excel exports use the saved SR number; imports receive fresh numbers rather than trusting workbook IDs.
2. A record can be saved entirely blank; no dates/status/business fields are required or auto-filled. IDs and timestamps are generated by the system.
3. Updating/deleting records sends a version; stale edits return HTTP 409 instead of silently overwriting another edit.
4. Evidence uploads belong to a saved record. Unsaved attachments remain in memory until save; they are not stored in draft recovery.
5. Excel import checks mapped rows, then shows a simple browser confirmation of the record count and new dropdown choices before an atomic insert. Unsupported/invalid rows are reported without partially inserting records. Imports add records; they do not deduplicate or overwrite existing ones. Evidence files are not restored from the workbook.
6. Export uses the supplied workbook as the base, removes annotation/example rows, writes records into the original columns, and appends the extra fields. Export respects the current search. Original template remains unchanged.
7. New-record text drafts recover from browser localStorage after refresh; existing-record edits are not autosaved. Successful saves clear the new-record draft. Browser data is not a database backup.

8. External-mode uploads write random server-generated keys to S3, atomically insert metadata, then remove local staging files. Upload failure rolls back metadata and attempts object cleanup. Record deletion atomically removes the record/metadata and then attempts S3 cleanup. Database and object storage do not share a distributed transaction: process crashes or remote cleanup failures can leave unreferenced objects, which require cautious reconciliation/backups. Original filenames never become object keys. Provider errors are sanitized before HTTP responses/logging.
9. PostgreSQL uses namespaced `validation_*` tables and a locked durable high-water counter for concurrent ID/SR allocation, plus a unique SR constraint. Listing fetches rows and attachment metadata in two queries. Health reports `persistent=true` only for PostgreSQL plus S3 and checks database connectivity. Bucket access is checked during startup; credentials never reach the frontend.

## API

`GET /api/health`, `GET/PUT /api/settings`, `GET/POST /api/records`, `GET /api/records/next-number`, `PUT/DELETE /api/records/:id`, `POST /api/records/:id/attachments`, `DELETE /api/records/:id/attachments/:fileId`, `GET /api/attachments/:fileId`, `POST /api/import/preview`, `POST /api/import/confirm`, `POST /api/export`.

All business fields are optional. If supplied, dates must be valid ISO dates, dropdown values must exist in settings, and values must be strings. Blank records are supported. Upload/import size and row limits protect the local prototype from accidental oversized requests.