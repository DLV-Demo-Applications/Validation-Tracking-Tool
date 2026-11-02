import express from 'express';
import multer from 'multer';
import basicAuth from 'express-basic-auth';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './sqliteDatabase.js';
import { previewWorkbook, exportWorkbook } from './excelWorkbook.js';
import { defaultSettings, validateRecord } from '../shared/recordSchema.js';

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

export function createApp({ dataDir = path.join(root, 'data'), templatePath = path.join(root, 'Validation_Discussed_Template.xlsx'), store: suppliedStore, hosting, uploadsEnabled = !hosting } = {}) {
  if (hosting && (!hosting.origins?.length || !hosting.username || !hosting.password || hosting.password.length < 24)) {
    throw new Error('Hosted access requires HTTPS origins and strong credentials.');
  }
  const allowedHosts = hosting?.origins.map((origin) => new URL(origin).host);
  const app = express();
  const store = suppliedStore || createDatabase(dataDir);
  const uploadDir = path.join(dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  app.disable('x-powered-by');
  if (hosting) {
    // Render terminates TLS at its reverse proxy. Do not use forwarded Host for allow-list checks.
    app.set('trust proxy', 1);
    app.use(helmet());
  }
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'Cache-Control': 'no-store' });
    // Render's internal health probe does not carry browser credentials or a public Host.
    if (hosting && ['GET', 'HEAD'].includes(req.method) && req.path === '/api/health') return next();
    const origin = req.get('origin');
    if (hosting) {
      if (!allowedHosts.includes(req.get('host'))) return next(failure(403, 'This hostname is not allowed.'));
      if (!req.secure) return next(failure(403, 'HTTPS is required.'));
      if (origin && !hosting.origins.includes(origin)) return next(failure(403, 'Cross-origin access is not allowed.'));
      if (req.get('sec-fetch-site') === 'cross-site') return next(failure(403, 'Cross-site access is not allowed.'));
      return next();
    }
    // Restrict browser requests to this loopback workspace; this is not authentication.
    const host = req.hostname;
    if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return next(failure(403, 'Only localhost access is enabled.'));
    if (origin && origin !== `http://${req.get('host')}` && !['http://127.0.0.1:5173', 'http://localhost:5173'].includes(origin)) {
      return next(failure(403, 'Cross-origin access is not allowed.'));
    }
    next();
  });
  if (hosting) {
    const authenticate = basicAuth({
      users: { [hosting.username]: hosting.password },
      challenge: true,
      realm: 'Validation Tool',
      unauthorizedResponse: () => ({ error: 'Authentication required.' }),
    });
    const throttle = rateLimit({ windowMs: 60_000, limit: 30, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false });
    app.use((req, res, next) => {
      if (['GET', 'HEAD'].includes(req.method) && req.path === '/api/health') return next();
      return throttle(req, res, () => authenticate(req, res, next));
    });
  }
  app.use(express.json({ limit: '12mb' }));
  const upload = multer({
    storage: multer.diskStorage({ destination: uploadDir, filename: (_req, _file, cb) => cb(null, randomUUID()) }),
    limits: { fileSize: 10 * 1024 * 1024, files: 10 },
  });
  const excelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
  const requireRecord = async (req, _res, next) => {
    const record = await store.get(idOf(req.params.id));
    if (!record) throw failure(404, 'Record not found.');
    req.record = record; next();
  };
  const removeFile = (name) => { const target = path.join(uploadDir, name); if (existsSync(target)) unlinkSync(target); };

  app.get('/api/health', async (_req, res) => {
    if (store.ping) {
      try { await store.ping(); }
      catch { throw failure(503, 'The database is temporarily unavailable.'); }
    }
    res.json({ ok: true, database: store.databaseName, mode: hosting ? 'protected demo' : 'local prototype', evidence: uploadsEnabled ? 'local files' : 'disabled', uploadsEnabled });
  });
  if (!uploadsEnabled) {
    app.use(['/api/records/:id/attachments', '/api/attachments'], (_req, _res, next) => next(failure(403, 'Evidence files are disabled on this deployment because storage is temporary.')));
  }
  app.get('/api/settings', async (_req, res) => res.json(await store.settings()));
  app.put('/api/settings', async (req, res) => {
    const value = req.body;
    const result = {};
    for (const key of Object.keys(defaultSettings)) {
      if (!Array.isArray(value[key]) || value[key].length > 200 || value[key].some((item) => typeof item !== 'string' || !item.trim() || item.length > 120)) {
        throw failure(400, `Invalid ${key} options. Use up to 200 non-empty labels of at most 120 characters.`);
      }
      result[key] = [...new Set(value[key].map((item) => item.trim()))];
    }
    // Keep existing records editable even if options are removed from the current list.
    for (const record of await store.list()) for (const key of Object.keys(result)) {
      if (record[key] && !result[key].includes(record[key])) throw failure(400, `“${record[key]}” is used by a record. Change those records before removing this option.`);
    }
    await store.saveSettings(result); res.json(result);
  });
  app.get('/api/records/next-number', async (_req, res) => res.json({ nextNumber: await store.nextRecordNumber() }));
  app.get('/api/records', async (_req, res) => res.json(await store.list()));
  app.post('/api/records', async (req, res) => res.status(201).json(await store.create(validateRecord(req.body, await store.settings()))));
  app.put('/api/records/:id', requireRecord, async (req, res) => {
    const record = await store.update(req.record.id, versionOf(req.body.version), validateRecord(req.body, await store.settings()));
    if (!record) throw failure(409, 'This record was changed by another editor. Close and reopen it to load the latest version.');
    res.json(record);
  });
  app.delete('/api/records/:id', requireRecord, async (req, res) => {
    const files = await store.filesForRecord(req.record.id);
    if (!await store.remove(req.record.id, versionOf(req.body.version))) throw failure(409, 'This record changed. Reload before deleting it.');
    files.forEach((file) => removeFile(file.stored_name)); res.status(204).end();
  });
  app.post('/api/records/:id/attachments', requireRecord, upload.array('files', 10), async (req, res) => {
    if (!req.files?.length) throw failure(400, 'Choose at least one evidence file.');
    try {
      const files = req.files.map((file) => {
        const name = path.basename(file.originalname.replaceAll('\\', '/')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 240) || 'Evidence file';
        return { id: randomUUID(), name, storedName: file.filename, size: file.size, createdAt: new Date().toISOString() };
      });
      await store.addAttachments(req.record.id, files);
    } catch (error) { req.files.forEach((file) => removeFile(file.filename)); throw error; }
    res.status(201).json(await store.get(req.record.id));
  });
  app.get('/api/attachments/:fileId', async (req, res, next) => {
    const file = await store.attachment(req.params.fileId);
    if (!file) throw failure(404, 'Evidence file not found.');
    res.download(path.join(uploadDir, file.stored_name), file.original_name, (error) => { if (error) next(error); });
  });
  app.delete('/api/records/:id/attachments/:fileId', requireRecord, async (req, res) => {
    const file = await store.attachment(req.params.fileId);
    if (!file || file.record_id !== req.record.id) throw failure(404, 'Evidence file not found.');
    await store.removeAttachment(file.id); removeFile(file.stored_name); res.status(204).end();
  });
  app.post('/api/import/preview', excelUpload.single('file'), async (req, res) => {
    if (!req.file || !req.file.originalname.toLowerCase().endsWith('.xlsx')) throw failure(400, 'Choose an .xlsx workbook (up to 5 MB).');
    let preview;
    try { preview = await previewWorkbook(req.file.buffer); } catch (error) { throw failure(400, `Cannot read workbook: ${error.message}`); }
    const settings = await store.settings();
    const errors = [];
    const additions = Object.fromEntries(Object.keys(defaultSettings).map((key) => [key, []]));
    preview.records.forEach(({ row, data }) => {
      try { validateRecord(data, settings, true); } catch (error) { errors.push(`Row ${row}: ${error.message}`); }
      for (const key of Object.keys(additions)) if (data[key] && !settings[key].includes(data[key]) && !additions[key].includes(data[key])) additions[key].push(data[key]);
    });
    res.json({ ...preview, errors, additions });
  });
  app.post('/api/import/confirm', async (req, res) => {
    if (!Array.isArray(req.body.records) || !req.body.records.length || req.body.records.length > 5000) throw failure(400, 'Import requires 1–5,000 records.');
    const settings = await store.settings();
    const records = req.body.records.map((record) => validateRecord(record, settings, true));
    for (const record of records) for (const key of Object.keys(defaultSettings)) {
      if (record[key] && !settings[key].includes(record[key])) settings[key].push(record[key]);
    }
    for (const values of Object.values(settings)) if (values.length > 200 || values.some((value) => value.length > 120)) throw failure(400, 'Imported dropdown values exceed the settings limits (200 options, 120 characters each).');
    await store.importRecords(records, settings);
    res.status(201).json({ imported: records.length });
  });
  app.post('/api/export', async (req, res) => {
    if (req.body.ids !== undefined && (!Array.isArray(req.body.ids) || req.body.ids.some((id) => !Number.isSafeInteger(id) || id < 1))) throw failure(400, 'Export IDs must be a list of record numbers.');
    const ids = req.body.ids ? new Set(req.body.ids) : null;
    const records = (await store.list()).filter((record) => !ids || ids.has(record.id));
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
    if (error.message?.includes("UNIQUE constraint failed: index 'records_sr_number'") || (error.code === '23505' && error.constraint === 'records_sr_number')) {
      return res.status(409).json({ error: 'This SR number is already used by another record. Choose a different number.' });
    }
    if (store.databaseName === 'PostgreSQL' && !(error instanceof multer.MulterError) && !error.status && (error.code || error instanceof AggregateError)) {
      return res.status(503).json({ error: 'The database operation failed. Check the PostgreSQL connection and retry.' });
    }
    const status = error instanceof multer.MulterError ? 400 : error.status || (error.type === 'entity.too.large' ? 413 : 400);
    if (status >= 500) console.error(error);
    res.status(status).json({ error: error.message || 'An unexpected error occurred.' });
  });
  return { app, store };
}