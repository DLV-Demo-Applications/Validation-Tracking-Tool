import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './database.js';
import { hostingConfig, protectHostedApp } from './hosting.js';
import { previewWorkbook, exportWorkbook } from './workbook.js';
import { columns, defaultSettings, validateRecord } from '../shared/schema.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failure = (status, message) => Object.assign(new Error(message), { status });
const idOf = (raw) => {
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) throw failure(400, 'Invalid record ID.');
  return Number(raw);
};
const versionOf = (raw) => {
  if (!Number.isSafeInteger(raw) || raw < 1) throw failure(400, 'A valid record version is required. Reload and retry.');
  return raw;
};

export function createApp({ dataDir = path.join(root, 'data'), templatePath = path.join(root, 'Validation_Discussed_Template.xlsx'), hosting = hostingConfig() } = {}) {
  const app = express();
  const store = createDatabase(dataDir);
  const uploadDir = path.join(dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  app.disable('x-powered-by');
  if (hosting.hosted) protectHostedApp(app, hosting);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    if (hosting.hosted) return next();
    // Restrict browser requests to this loopback workspace; this is not authentication.
    const host = req.hostname;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return next(failure(403, 'Only localhost access is enabled.'));
    const origin = req.get('origin');
    if (origin && origin !== `http://${req.get('host')}` && !['http://127.0.0.1:5173', 'http://localhost:5173'].includes(origin)) {
      return next(failure(403, 'Cross-origin access is not allowed.'));
    }
    next();
  });
  app.use(express.json({ limit: '12mb' }));
  const upload = multer({
    storage: multer.diskStorage({ destination: uploadDir, filename: (_req, _file, cb) => cb(null, randomUUID()) }),
    limits: { fileSize: 10 * 1024 * 1024, files: 10 },
  });
  const excelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  const requireRecord = (req, _res, next) => {
    const record = store.get(idOf(req.params.id));
    if (!record) throw failure(404, 'Record not found.');
    req.record = record; next();
  };
  const removeFile = (name) => { const target = path.join(uploadDir, name); if (existsSync(target)) unlinkSync(target); };

  app.get('/api/health', (_req, res) => res.json({ ok: true, database: 'SQLite', mode: 'local prototype' }));
  app.get('/api/settings', (_req, res) => res.json(store.settings()));
  app.put('/api/settings', (req, res) => {
    const value = req.body;
    const result = {};
    for (const key of Object.keys(defaultSettings)) {
      if (!Array.isArray(value[key]) || value[key].length > 200 || value[key].some((item) => typeof item !== 'string' || !item.trim() || item.length > 120)) {
        throw failure(400, `Invalid ${key} options. Use up to 200 non-empty labels of at most 120 characters.`);
      }
      result[key] = [...new Set(value[key].map((item) => item.trim()))];
    }
    // Keep existing records editable even if options are removed from the current list.
    for (const record of store.list()) for (const key of Object.keys(result)) {
      if (record[key] && !result[key].includes(record[key])) throw failure(400, `“${record[key]}” is used by a record. Change those records before removing this option.`);
    }
    store.saveSettings(result); res.json(result);
  });
  app.get('/api/records/next-number', (_req, res) => res.json({ nextNumber: store.nextRecordNumber() }));
  app.get('/api/records', (_req, res) => res.json(store.list()));
  app.post('/api/records', (req, res) => res.status(201).json(store.create(validateRecord(req.body, store.settings()))));
  app.put('/api/records/:id', requireRecord, (req, res) => {
    const record = store.update(req.record.id, versionOf(req.body.version), validateRecord(req.body, store.settings()));
    if (!record) throw failure(409, 'This record was changed by another editor. Close and reopen it to load the latest version.');
    res.json(record);
  });
  app.delete('/api/records/:id', requireRecord, (req, res) => {
    const files = store.db.prepare('SELECT stored_name FROM attachments WHERE record_id=?').all(req.record.id);
    if (!store.remove(req.record.id, versionOf(req.body.version))) throw failure(409, 'This record changed. Reload before deleting it.');
    files.forEach((file) => removeFile(file.stored_name)); res.status(204).end();
  });
  app.post('/api/records/:id/attachments', requireRecord, upload.array('files', 10), (req, res) => {
    if (!req.files?.length) throw failure(400, 'Choose at least one evidence file.');
    try {
      store.transaction(() => {
        for (const file of req.files) {
          const name = path.basename(file.originalname.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 240) || 'Evidence file';
          store.db.prepare('INSERT INTO attachments VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), req.record.id, name, file.filename, file.size, new Date().toISOString());
        }
      });
    } catch (error) { req.files.forEach((file) => removeFile(file.filename)); throw error; }
    res.status(201).json(store.get(req.record.id));
  });
  app.get('/api/attachments/:fileId', (req, res, next) => {
    const file = store.db.prepare('SELECT * FROM attachments WHERE id=?').get(req.params.fileId);
    if (!file) throw failure(404, 'Evidence file not found.');
    res.download(path.join(uploadDir, file.stored_name), file.original_name, (error) => { if (error) next(error); });
  });
  app.delete('/api/records/:id/attachments/:fileId', requireRecord, (req, res) => {
    const file = store.db.prepare('SELECT * FROM attachments WHERE id=? AND record_id=?').get(req.params.fileId, req.record.id);
    if (!file) throw failure(404, 'Evidence file not found.');
    store.db.prepare('DELETE FROM attachments WHERE id=?').run(file.id); removeFile(file.stored_name); res.status(204).end();
  });
  app.post('/api/import/preview', excelUpload.single('file'), async (req, res) => {
    if (!req.file || !req.file.originalname.toLowerCase().endsWith('.xlsx')) throw failure(400, 'Choose an .xlsx workbook (up to 5 MB).');
    let preview;
    try { preview = await previewWorkbook(req.file.buffer); } catch (error) { throw failure(400, `Cannot read workbook: ${error.message}`); }
    const settings = store.settings();
    const errors = [];
    const additions = Object.fromEntries(Object.keys(defaultSettings).map((key) => [key, []]));
    preview.records.forEach(({ row, data }) => {
      try { validateRecord(data, settings, true); } catch (error) { errors.push(`Row ${row}: ${error.message}`); }
      for (const key of Object.keys(additions)) if (data[key] && !settings[key].includes(data[key]) && !additions[key].includes(data[key])) additions[key].push(data[key]);
    });
    res.json({ ...preview, errors, additions });
  });
  app.post('/api/import/confirm', (req, res) => {
    if (!Array.isArray(req.body.records) || !req.body.records.length || req.body.records.length > 5000) throw failure(400, 'Import requires 1–5,000 records.');
    const settings = store.settings();
    const records = req.body.records.map((record) => validateRecord(record, settings, true));
    for (const record of records) for (const key of Object.keys(defaultSettings)) {
      if (record[key] && !settings[key].includes(record[key])) settings[key].push(record[key]);
    }
    for (const values of Object.values(settings)) if (values.length > 200 || values.some((value) => value.length > 120)) throw failure(400, 'Imported dropdown values exceed the settings limits (200 options, 120 characters each).');
    store.transaction(() => { store.saveSettings(settings); records.forEach((record) => store.create(record)); });
    res.status(201).json({ imported: records.length });
  });
  app.post('/api/export', async (req, res) => {
    if (req.body.ids !== undefined && (!Array.isArray(req.body.ids) || req.body.ids.some((id) => !Number.isSafeInteger(id) || id < 1))) throw failure(400, 'Export IDs must be a list of record numbers.');
    const ids = req.body.ids ? new Set(req.body.ids) : null;
    const records = store.list().filter((record) => !ids || ids.has(record.id));
    const buffer = await exportWorkbook(records, templatePath);
    res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="Validation_Export.xlsx"' }).send(Buffer.from(buffer));
  });
  app.use('/api', (_req, _res, next) => next(failure(404, 'API endpoint not found.')));
  const dist = path.join(root, 'dist');
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error.message?.includes("UNIQUE constraint failed: index 'records_sr_number'")) {
      return res.status(409).json({ error: 'This SR number is already used by another record. Choose a different number.' });
    }
    const status = error instanceof multer.MulterError ? 400 : error.status || (error.type === 'entity.too.large' ? 413 : 400);
    if (status >= 500) console.error(error);
    res.status(status).json({ error: error.message || 'An unexpected error occurred.' });
  });
  return { app, store };
}