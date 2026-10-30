import pg from 'pg';
import { defaultSettings } from '../shared/recordSchema.js';

const schema = [
  `CREATE TABLE IF NOT EXISTS records (
    id BIGINT PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
    sr_number BIGINT NOT NULL CONSTRAINT records_sr_number UNIQUE CHECK (sr_number BETWEEN 1 AND 9007199254740991),
    data JSONB NOT NULL, version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id=1), data JSONB NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, record_id BIGINT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    original_name TEXT NOT NULL, stored_name TEXT NOT NULL, size BIGINT NOT NULL, created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS attachments_record_id ON attachments(record_id)`,
  `CREATE TABLE IF NOT EXISTS validation_counters (
    id INTEGER PRIMARY KEY CHECK (id=1), last_id BIGINT NOT NULL DEFAULT 0, last_sr BIGINT NOT NULL DEFAULT 0
  )`,
];

function fileOf(row) {
  return { ...row, record_id: Number(row.record_id), size: Number(row.size) };
}

function recordOf(row, attachments = []) {
  return {
    ...row.data, id: Number(row.id), srNumber: Number(row.sr_number), version: row.version,
    createdAt: row.created_at, updatedAt: row.updated_at,
    attachments: attachments.map((file) => ({ id: file.id, name: file.original_name, size: Number(file.size), createdAt: file.created_at })),
  };
}

function exhausted() {
  return Object.assign(new Error('Record numbering has reached the maximum supported value.'), { status: 400 });
}

export async function createPostgresDatabase(options) {
  const pool = new pg.Pool(options);
  // A dropped idle connection must not crash the server or print connection secrets.
  pool.on('error', () => console.error('An idle PostgreSQL connection was lost.'));
  try {
    for (const sql of schema) await pool.query(sql);
    await pool.query('INSERT INTO settings (id,data) VALUES (1,$1) ON CONFLICT (id) DO NOTHING', [JSON.stringify(defaultSettings)]);
    await pool.query('INSERT INTO validation_counters (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
  } catch {
    await pool.end();
    throw new Error('Cannot initialize PostgreSQL. Check DATABASE_URL, network access, TLS, and database permissions.');
  }

  async function transaction(task) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await task(client);
      await client.query('COMMIT');
      return result;
    } catch (issue) {
      await client.query('ROLLBACK');
      throw issue;
    } finally { client.release(); }
  }

  async function create(client, data) {
    const { rows: [counter] } = await client.query('SELECT * FROM validation_counters WHERE id=1 FOR UPDATE');
    const id = Number(counter.last_id) + 1;
    const srNumber = data.srNumber ?? Math.max(Number(counter.last_id), Number(counter.last_sr)) + 1;
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(srNumber)) throw exhausted();
    const now = new Date().toISOString();
    const { rows: [row] } = await client.query(
      'INSERT INTO records (id,sr_number,data,created_at,updated_at) VALUES ($1,$2,$3,$4,$4) RETURNING *',
      [id, srNumber, JSON.stringify({ ...data, srNumber }), now],
    );
    await client.query('UPDATE validation_counters SET last_id=$1,last_sr=GREATEST(last_sr,$2) WHERE id=1', [id, srNumber]);
    return recordOf(row);
  }

  return {
    databaseName: 'PostgreSQL',
    close: () => pool.end(),
    async ping() { await pool.query('SELECT 1'); },
    async settings() {
      const { rows: [row] } = await pool.query('SELECT data FROM settings WHERE id=1');
      return Object.fromEntries(Object.entries(defaultSettings).map(([key, fallback]) => [key, row.data[key] ?? fallback]));
    },
    async saveSettings(value) { await pool.query('UPDATE settings SET data=$1 WHERE id=1', [JSON.stringify(value)]); },
    async nextRecordNumber() {
      const { rows: [row] } = await pool.query('SELECT GREATEST(last_id,last_sr)+1 AS next FROM validation_counters WHERE id=1');
      const next = Number(row.next);
      if (!Number.isSafeInteger(next)) throw exhausted();
      return next;
    },
    async list() {
      const { rows } = await pool.query('SELECT * FROM records ORDER BY id DESC');
      const { rows: files } = await pool.query('SELECT * FROM attachments ORDER BY created_at,id');
      const byRecord = new Map();
      for (const file of files) {
        if (!byRecord.has(file.record_id)) byRecord.set(file.record_id, []);
        byRecord.get(file.record_id).push(file);
      }
      return rows.map((row) => recordOf(row, byRecord.get(row.id)));
    },
    async get(id) {
      const { rows: [row] } = await pool.query('SELECT * FROM records WHERE id=$1', [id]);
      if (!row) return null;
      const { rows: files } = await pool.query('SELECT * FROM attachments WHERE record_id=$1 ORDER BY created_at,id', [id]);
      return recordOf(row, files);
    },
    create: (data) => transaction((client) => create(client, data)),
    async update(id, version, data) {
      const updated = await transaction(async (client) => {
        // All number-changing operations lock the same counter first.
        await client.query('SELECT id FROM validation_counters WHERE id=1 FOR UPDATE');
        const { rows: [current] } = await client.query('SELECT * FROM records WHERE id=$1 AND version=$2 FOR UPDATE', [id, version]);
        if (!current) return false;
        const srNumber = data.srNumber ?? Number(current.sr_number);
        await client.query('UPDATE records SET sr_number=$1,data=$2,version=version+1,updated_at=$3 WHERE id=$4',
          [srNumber, JSON.stringify({ ...data, srNumber }), new Date().toISOString(), id]);
        await client.query('UPDATE validation_counters SET last_sr=GREATEST(last_sr,$1) WHERE id=1', [srNumber]);
        return true;
      });
      return updated ? this.get(id) : null;
    },
    async remove(id, version) {
      const result = await pool.query('DELETE FROM records WHERE id=$1 AND version=$2', [id, version]);
      return result.rowCount;
    },
    async filesForRecord(id) {
      const { rows } = await pool.query('SELECT * FROM attachments WHERE record_id=$1', [id]);
      return rows.map(fileOf);
    },
    async attachment(id) {
      const { rows: [row] } = await pool.query('SELECT * FROM attachments WHERE id=$1', [id]);
      return row ? fileOf(row) : null;
    },
    async removeAttachment(id) { await pool.query('DELETE FROM attachments WHERE id=$1', [id]); },
    addAttachments(recordId, files) {
      return transaction(async (client) => {
        for (const file of files) await client.query('INSERT INTO attachments VALUES ($1,$2,$3,$4,$5,$6)',
          [file.id, recordId, file.name, file.storedName, file.size, file.createdAt]);
      });
    },
    importRecords(records, settings) {
      return transaction(async (client) => {
        await client.query('SELECT id FROM validation_counters WHERE id=1 FOR UPDATE');
        await client.query('UPDATE settings SET data=$1 WHERE id=1', [JSON.stringify(settings)]);
        for (const data of records) await create(client, data);
      });
    },
    restoreSnapshot(snapshot) {
      return transaction(async (client) => {
        const { rows: [counter] } = await client.query('SELECT * FROM validation_counters WHERE id=1 FOR UPDATE');
        const { rows: [counts] } = await client.query('SELECT (SELECT COUNT(*) FROM records)+(SELECT COUNT(*) FROM attachments) AS total');
        if (Number(counts.total) || Number(counter.last_id) || Number(counter.last_sr)) {
          throw new Error('Migration requires a new, unused PostgreSQL database. Nothing was replaced.');
        }
        for (const record of snapshot.records) await client.query(
          'INSERT INTO records (id,sr_number,data,version,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6)',
          [record.id, record.data.srNumber ?? record.id, JSON.stringify(record.data), record.version, record.created_at, record.updated_at],
        );
        for (const file of snapshot.attachments) await client.query('INSERT INTO attachments VALUES ($1,$2,$3,$4,$5,$6)',
          [file.id, file.record_id, file.original_name, file.stored_name, file.size, file.created_at]);
        await client.query('UPDATE settings SET data=$1 WHERE id=1', [JSON.stringify(snapshot.settings)]);
        const lastId = snapshot.records.reduce((max, record) => Math.max(max, record.id), snapshot.sequence || 0);
        const lastSr = snapshot.records.reduce((max, record) => Math.max(max, record.data.srNumber ?? record.id), lastId);
        await client.query('UPDATE validation_counters SET last_id=$1,last_sr=$2 WHERE id=1', [lastId, lastSr]);
        return { records: snapshot.records.length, attachments: snapshot.attachments.length };
      });
    },
  };
}