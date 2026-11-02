import pg from 'pg';
import { defaultSettings } from '../shared/schema.js';
// This schema is deliberately separate from any older application's tables.
// Schema changes belong here; startup never drops or rewrites existing tables.
const DDL = `
  CREATE TABLE IF NOT EXISTS validation_records (
    id BIGINT PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
    sr_number BIGINT NOT NULL CHECK (sr_number BETWEEN 1 AND 9007199254740991),
    data JSONB NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT validation_records_sr_number UNIQUE (sr_number)
  );
  CREATE TABLE IF NOT EXISTS validation_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1), data JSONB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS validation_attachments (
    id TEXT PRIMARY KEY,
    record_id BIGINT NOT NULL REFERENCES validation_records(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL, stored_name TEXT NOT NULL,
    size BIGINT NOT NULL CHECK (size BETWEEN 0 AND 9007199254740991),
    created_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX IF NOT EXISTS validation_attachments_record_id ON validation_attachments(record_id);
  CREATE TABLE IF NOT EXISTS validation_counters (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_id BIGINT NOT NULL CHECK (last_id BETWEEN 0 AND 9007199254740991),
    high_water BIGINT NOT NULL CHECK (high_water BETWEEN 0 AND 9007199254740991)
  );
`;

const reserved = new Set(['id', 'version', 'createdAt', 'updatedAt', 'attachments', 'created_at', 'updated_at', 'record_id', 'sr_number']);

function safeNumber(value, label, minimum = 1) {
  if (!['number', 'string', 'bigint'].includes(typeof value) || !/^\d+$/.test(String(value))) {
    throw new RangeError(`${label} must be a safe whole number.`);
  }
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < minimum) throw new RangeError(`${label} must be a safe whole number.`);
  return result;
}

function businessData(data, fallback) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new TypeError('A record must be an object.');
  const clean = Object.fromEntries(Object.entries(data).filter(([key]) => !reserved.has(key)));
  clean.srNumber = safeNumber(clean.srNumber === '' || clean.srNumber == null ? fallback : clean.srNumber, 'SR number');
  return clean;
}

const iso = (value) => new Date(value).toISOString();
function rawAttachment(row) {
  return row ? {
    id: row.id, record_id: safeNumber(row.record_id, 'Record ID'),
    original_name: row.original_name, stored_name: row.stored_name,
    size: safeNumber(row.size, 'Attachment size', 0), created_at: iso(row.created_at),
  } : null;
}

function hydrate(row, files) {
  if (!row) return null;
  const data = Object.fromEntries(Object.entries(row.data).filter(([key]) => !reserved.has(key)));
  return {
    ...data, srNumber: safeNumber(row.sr_number, 'SR number'), id: safeNumber(row.id, 'Record ID'),
    version: safeNumber(row.version, 'Version'), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    attachments: files.map((file) => ({ id: file.id, name: file.original_name, size: file.size, createdAt: file.created_at })),
  };
}

export async function createPostgresDatabase({ connectionString, ssl = { rejectUnauthorized: true } } = {}) {
  if (typeof connectionString !== 'string' || !connectionString) throw new Error('A PostgreSQL connection string is required.');
  let url;
  try { url = new URL(connectionString); } catch { throw new Error('Invalid PostgreSQL connection string.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Invalid PostgreSQL connection string.');
  // pg's connection-string parser otherwise lets URL flags override explicit TLS.
  const tlsFlags = new Set(['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat']);
  for (const key of [...url.searchParams.keys()]) if (tlsFlags.has(key.toLowerCase())) url.searchParams.delete(key);
  const pool = new pg.Pool({ connectionString: url.toString(), ssl, max: 5, connectionTimeoutMillis: 15000 });
  // EventEmitter's unhandled error would terminate the public service. Never log
  // driver messages, connection strings, SQL parameters, or credential-bearing causes.
  pool.on('error', () => { console.error('PostgreSQL idle connection error.'); });

  async function transaction(fn) {
    const client = await pool.connect();
    let discard;
    try {
      await client.query('BEGIN');
      const value = await fn(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally { client.release(discard); }
  }

  async function attachmentsFor(client, recordId) {
    const { rows } = await client.query('SELECT * FROM validation_attachments WHERE record_id=$1 ORDER BY created_at, id', [recordId]);
    return rows.map(rawAttachment);
  }

  async function get(client, id) {
    const { rows } = await client.query('SELECT * FROM validation_records WHERE id=$1', [id]);
    return rows[0] ? hydrate(rows[0], await attachmentsFor(client, id)) : null;
  }

  async function lockCounter(client) {
    // READ COMMITTED + FOR UPDATE serializes every numbering decision on this
    // single durable row, without serialization failures under concurrent writes.
    const { rows } = await client.query('SELECT last_id, high_water FROM validation_counters WHERE id=1 FOR UPDATE');
    return { lastId: safeNumber(rows[0].last_id, 'Last ID', 0), highWater: safeNumber(rows[0].high_water, 'High-water number', 0) };
  }

  async function advanceCounter(client, lastId, highWater) {
    await client.query('UPDATE validation_counters SET last_id=$1, high_water=GREATEST(high_water,$2,$1) WHERE id=1', [lastId, highWater]);
  }

  async function create(client, data) {
    const { lastId, highWater } = await lockCounter(client);
    const id = safeNumber(lastId + 1, 'Record ID');
    const clean = businessData(data, highWater + 1);
    const now = new Date().toISOString();
    const { rows } = await client.query(`INSERT INTO validation_records (id,sr_number,data,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$4) RETURNING *`, [id, clean.srNumber, JSON.stringify(clean), now]);
    await advanceCounter(client, id, Math.max(highWater, clean.srNumber));
    return hydrate(rows[0], []);
  }

  try {
    await transaction(async (client) => {
      // Serialize concurrent store initializations as well as counter bootstrap.
      await client.query('SELECT pg_advisory_xact_lock(187426589, 173601)');
      await client.query(DDL);
      await client.query('INSERT INTO validation_settings (id,data) VALUES (1,$1) ON CONFLICT (id) DO NOTHING', [JSON.stringify(defaultSettings)]);
      await client.query('INSERT INTO validation_counters (id,last_id,high_water) VALUES (1,0,0) ON CONFLICT (id) DO NOTHING');
      await lockCounter(client);
      await client.query(`UPDATE validation_counters SET
        last_id=GREATEST(last_id,COALESCE((SELECT MAX(id) FROM validation_records),0)),
        high_water=GREATEST(high_water,last_id,COALESCE((SELECT MAX(id) FROM validation_records),0),
          COALESCE((SELECT MAX(sr_number) FROM validation_records),0)) WHERE id=1`);
    });
  } catch (error) {
    await pool.end();
    throw error;
  }

  return {
    kind: 'PostgreSQL',
    async settings() {
      const { rows } = await pool.query('SELECT data FROM validation_settings WHERE id=1');
      const saved = rows[0].data;
      return Object.fromEntries(Object.entries(defaultSettings).map(([key, fallback]) => [key, saved[key] ?? structuredClone(fallback)]));
    },
    async saveSettings(value) {
      await pool.query('UPDATE validation_settings SET data=$1 WHERE id=1', [JSON.stringify(value)]);
    },
    async nextRecordNumber() {
      const { rows } = await pool.query(`SELECT GREATEST(high_water,last_id,
        COALESCE((SELECT MAX(id) FROM validation_records),0),
        COALESCE((SELECT MAX(sr_number) FROM validation_records),0)) + 1 AS next_number
        FROM validation_counters WHERE id=1`);
      return safeNumber(rows[0].next_number, 'Next SR number');
    },
    async list() {
      const { rows } = await pool.query('SELECT * FROM validation_records ORDER BY id DESC');
      if (!rows.length) return [];
      const files = await pool.query('SELECT * FROM validation_attachments WHERE record_id=ANY($1::bigint[]) ORDER BY created_at, id', [rows.map((row) => row.id)]);
      const grouped = new Map();
      for (const row of files.rows) {
        const file = rawAttachment(row);
        if (!grouped.has(file.record_id)) grouped.set(file.record_id, []);
        grouped.get(file.record_id).push(file);
      }
      return rows.map((row) => hydrate(row, grouped.get(safeNumber(row.id, 'Record ID')) ?? []));
    },
    async get(id) { return get(pool, safeNumber(id, 'Record ID')); },
    async create(data) { return transaction((client) => create(client, data)); },
    async update(id, version, data) {
      id = safeNumber(id, 'Record ID'); version = safeNumber(version, 'Version');
      return transaction(async (client) => {
        const counter = await lockCounter(client);
        const { rows } = await client.query('SELECT * FROM validation_records WHERE id=$1 AND version=$2 FOR UPDATE', [id, version]);
        if (!rows[0]) return null;
        const clean = businessData(data, rows[0].sr_number);
        const result = await client.query(`UPDATE validation_records SET sr_number=$1,data=$2,
          updated_at=$3,version=version+1 WHERE id=$4 AND version=$5 RETURNING *`,
        [clean.srNumber, JSON.stringify(clean), new Date().toISOString(), id, version]);
        await advanceCounter(client, counter.lastId, clean.srNumber);
        return hydrate(result.rows[0], await attachmentsFor(client, id));
      });
    },
    async remove(id, version) {
      const result = await pool.query('DELETE FROM validation_records WHERE id=$1 AND version=$2', [safeNumber(id, 'Record ID'), safeNumber(version, 'Version')]);
      return result.rowCount > 0;
    },
    async attachmentsFor(recordId) { return attachmentsFor(pool, safeNumber(recordId, 'Record ID')); },
    async attachment(fileId, recordId) {
      const params = [fileId];
      if (recordId !== undefined) params.push(safeNumber(recordId, 'Record ID'));
      const { rows } = await pool.query(`SELECT * FROM validation_attachments WHERE id=$1${recordId === undefined ? '' : ' AND record_id=$2'}`, params);
      return rawAttachment(rows[0]);
    },
    async addAttachments(recordId, files) {
      recordId = safeNumber(recordId, 'Record ID');
      return transaction(async (client) => {
        const parent = await client.query('SELECT id FROM validation_records WHERE id=$1 FOR UPDATE', [recordId]);
        if (!parent.rows.length) {
          const error = new Error('Attachment record no longer exists.');
          error.code = '23503';
          throw error;
        }
        const added = [];
        for (const file of files) {
          if (file.record_id !== undefined && safeNumber(file.record_id, 'Record ID') !== recordId) {
            throw new Error('Attachment record does not match its parent.');
          }
          const result = await client.query(`INSERT INTO validation_attachments
            (id,record_id,original_name,stored_name,size,created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
          [file.id, recordId, file.original_name, file.stored_name, safeNumber(file.size, 'Attachment size', 0), iso(file.created_at ?? new Date())]);
          added.push(rawAttachment(result.rows[0]));
        }
        return added;
      });
    },
    async deleteAttachment(fileId, recordId) {
      const result = await pool.query('DELETE FROM validation_attachments WHERE id=$1 AND record_id=$2', [fileId, safeNumber(recordId, 'Record ID')]);
      return result.rowCount > 0;
    },
    async removeWithAttachments(id, version) {
      id = safeNumber(id, 'Record ID'); version = safeNumber(version, 'Version');
      return transaction(async (client) => {
        const { rows } = await client.query('SELECT id FROM validation_records WHERE id=$1 AND version=$2 FOR UPDATE', [id, version]);
        if (!rows.length) return null;
        const files = await attachmentsFor(client, id);
        await client.query('DELETE FROM validation_records WHERE id=$1 AND version=$2', [id, version]);
        return files;
      });
    },
    async importRecords(records, settings) {
      return transaction(async (client) => {
        if (settings !== undefined) await client.query('UPDATE validation_settings SET data=$1 WHERE id=1', [JSON.stringify(settings)]);
        const created = [];
        for (const data of records) created.push(await create(client, data));
        return created;
      });
    },
    async health() { await pool.query('SELECT 1'); },
    async close() { await pool.end(); },
  };
}