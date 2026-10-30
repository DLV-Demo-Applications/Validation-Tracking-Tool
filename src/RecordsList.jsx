import { useRef, useState } from 'react';
import { ArrowDownToLine, FolderOpen, LoaderCircle, Paperclip, PencilLine, Search, SearchX, Trash2, Upload, X } from 'lucide-react';
import { api, download } from './apiClient.js';
import { columns } from '../shared/recordSchema.js';

function titleOf(record) {
  return record.description || record.pcrNumber || record.application || 'Untitled record';
}

const badgeTones = {
  High: 'red', Medium: 'amber', Low: 'neutral',
  Open: 'blue', 'In Progress': 'amber', 'Under Evaluation': 'violet',
  Resolved: 'green', Closed: 'green', Backlog: 'neutral',
};

function Badge({ value }) {
  if (!value) return <span className="empty-value">—</span>;
  return <span className={`badge ${badgeTones[value] || 'neutral'}`}><span aria-hidden="true" />{value}</span>;
}

export default function RecordsList({ records, loading, disabled, busy, run, onReload, onNotice, onEdit, onDelete }) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(10);
  const importInput = useRef(null);
  const query = search.trim().toLowerCase();
  const filtered = records.filter((record) => {
    const text = [record.srNumber, record.id, ...columns.map(([key]) => record[key])].join(' ').toLowerCase();
    return text.includes(query);
  });

  function exportExcel() {
    run('export', async () => {
      const workbook = await api('/export', { method: 'POST', body: { ids: filtered.map((record) => record.id) } });
      download(workbook, `Validation_${new Date().toISOString().slice(0, 10)}.xlsx`);
    });
  }

  function importExcel(file) {
    if (!file) return;
    run('import', async () => {
      const body = new FormData();
      body.append('file', file);
      const preview = await api('/import/preview', { method: 'POST', body });
      if (preview.errors.length) throw new Error(preview.errors.join('\n'));
      if (!preview.records.length) {
        onNotice('No records found. The blank template’s example notes are skipped.');
        return;
      }
      const added = Object.values(preview.additions).flat().length;
      const summary = [
        `Add ${preview.records.length} records from this workbook?`,
        'Existing records will not be replaced.',
        added ? `${added} new dropdown choices will also be added.` : '',
        ...preview.warnings,
      ].filter(Boolean).join('\n\n');
      if (!window.confirm(summary)) return;
      const result = await api('/import/confirm', {
        method: 'POST',
        body: { records: preview.records.map((item) => item.data) },
      });
      await onReload(`${result.imported} records imported.`);
    });
  }

  return <section className="card records-section" aria-labelledby="records-title">
    <div className="card-heading records-heading">
      <div className="section-title">
        <span className="section-icon"><FolderOpen size={20} aria-hidden="true" /></span>
        <div>
          <h2 id="records-title">Saved records <span className="record-count">{records.length}</span></h2>
          <p>Your observations, all in one place.</p>
        </div>
      </div>
      <div className="record-tools">
        <button type="button" className="button" disabled={disabled} onClick={() => importInput.current.click()}>
          {busy === 'import' ? <LoaderCircle size={15} className="spinning" aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}{busy === 'import' ? 'Importing…' : 'Import Excel'}
        </button>
        <button type="button" className="button export-button" disabled={disabled} onClick={exportExcel}>
          {busy === 'export' ? <LoaderCircle size={15} className="spinning" aria-hidden="true" /> : <ArrowDownToLine size={15} aria-hidden="true" />}{busy === 'export' ? 'Exporting…' : 'Export Excel'}
        </button>
      </div>
    </div>
    <input ref={importInput} type="file" accept=".xlsx" hidden aria-label="Import workbook" onChange={(event) => {
      importExcel(event.target.files[0]);
      event.target.value = '';
    }} />
    <div className="records-toolbar">
      <div className="search-box">
        <Search size={17} aria-hidden="true" />
        <input type="search" aria-label="Search records" placeholder="Search saved records…" value={search} onChange={(event) => {
          setSearch(event.target.value);
          setLimit(10);
        }} />
        {search && <button type="button" aria-label="Clear search" onClick={() => { setSearch(''); setLimit(10); }}><X size={15} aria-hidden="true" /></button>}
      </div>
      <span className="table-note">{search ? `${filtered.length} matching ${filtered.length === 1 ? 'record' : 'records'}` : 'Search, edit, or export your records'}</span>
    </div>
    {loading && <div className="empty"><LoaderCircle size={25} className="spinning" aria-hidden="true" /><p>Loading records…</p></div>}
    {!loading && !filtered.length && <div className="empty">
      <span className="empty-icon">{search ? <SearchX size={25} aria-hidden="true" /> : <FolderOpen size={25} aria-hidden="true" />}</span>
      <p>{search ? 'No matching records.' : 'No records yet. Fill in the form above and click Save record.'}</p>
      {search && <button type="button" className="text-button" onClick={() => { setSearch(''); setLimit(10); }}>Show all records</button>}
    </div>}
    {!loading && filtered.length > 0 && <>
      <div className="table-scroll">
        <table>
          <thead><tr><th>SR number</th><th>PCR number</th><th>Description</th><th>Application</th><th>Priority</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{filtered.slice(0, limit).map((record) => <tr key={record.id}>
            <td><span className="sr-label">{record.srNumber}</span></td>
            <td>{record.pcrNumber || '—'}</td>
            <td className="description-cell">
              {titleOf(record)}
              {record.attachments.length > 0 && <span className="attachment-count"><Paperclip size={12} />{record.attachments.length}</span>}
            </td>
            <td>{record.application || '—'}</td>
            <td><Badge value={record.priority} /></td>
            <td><Badge value={record.status} /></td>
            <td><div className="row-actions">
              <button type="button" disabled={disabled} className="text-button" aria-label={`Edit record ${record.id}`} onClick={() => onEdit(record)}><PencilLine size={14} aria-hidden="true" />Edit</button>
              <button type="button" disabled={disabled} className="text-button delete-button" aria-label={`Delete record ${record.id}`} onClick={() => onDelete(record)}><Trash2 size={14} aria-hidden="true" />Delete</button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="list-footer">
        <span>{Math.min(limit, filtered.length)} of {filtered.length} records{search ? ' matching your search' : ''}</span>
        {limit < filtered.length && <button type="button" className="text-button" onClick={() => setLimit((current) => current + 10)}>Show more</button>}
      </div>
    </>}
  </section>;
}