import { useEffect, useRef, useState } from 'react';
import { Check, ClipboardList, ShieldCheck, X } from 'lucide-react';
import { api } from './api.js';
import { defaultSettings } from '../shared/schema.js';
import RecordForm from './RecordForm.jsx';
import RecordsList from './RecordsList.jsx';

export default function App() {
  const [records, setRecords] = useState([]);
  const [nextNumber, setNextNumber] = useState(null);
  const [settings, setSettings] = useState(defaultSettings);
  const [record, setRecord] = useState(null);
  const [formKey, setFormKey] = useState(0);
  const [unsaved, setUnsaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [temporary, setTemporary] = useState(false);
  const [publicDemo, setPublicDemo] = useState(false);
  const [persistent, setPersistent] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const editor = useRef(null);

  async function refresh() {
    const [data, choices, numbering, health] = await Promise.all([api('/records'), api('/settings'), api('/records/next-number'), api('/health')]);
    setTemporary(health.temporary === true);
    setPublicDemo(health.publicDemo === true);
    setPersistent(health.persistent === true);
    setRecords(data);
    setSettings(choices);
    setNextNumber(numbering.nextNumber);
    setLoadError('');
  }

  async function load() {
    setLoading(true);
    try { await refresh(); }
    catch (issue) { setLoadError(issue.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { load(); }, []);

  // All buttons share the same busy state and error handling.
  async function run(action, task) {
    setBusy(action);
    setError('');
    setNotice('');
    try { await task(); }
    catch (issue) { setError(issue.message); }
    finally { setBusy(''); }
  }

  async function reload(message) {
    try {
      await refresh();
      setNotice(message);
    } catch {
      setNotice(`${message} Refresh the page to update the list.`);
    }
  }

  function resetEditor() {
    setRecord(null);
    setUnsaved(false);
    setFormKey((key) => key + 1);
    setError('');
    setNotice('');
  }

  function edit(selected) {
    if (unsaved && !window.confirm('Discard your unsaved changes and edit this record?')) return;
    setRecord(selected);
    setUnsaved(false);
    setFormKey((key) => key + 1);
    setError('');
    setNotice('');
    editor.current.scrollIntoView({ behavior: 'instant', block: 'start' });
  }

  function remove(selected) {
    const message = record?.id === selected.id && unsaved
      ? 'This record has unsaved edits. Delete it and discard those edits?'
      : 'Delete this record and its evidence files? This cannot be undone.';
    if (!window.confirm(message)) return;
    run('delete', async () => {
      await api(`/records/${selected.id}`, { method: 'DELETE', body: { version: selected.version } });
      if (record?.id === selected.id) resetEditor();
      setRecords((items) => items.filter((item) => item.id !== selected.id));
      setNotice('Record deleted.');
    });
  }

  const disabled = loading || !!loadError || !!busy;

  return <div className="simple-app">
    <header className="app-header">
      <div className="app-title">
        <span className="app-icon"><ClipboardList size={23} /></span>
        <div><h1>Validation Tool</h1><p>Fill in what you know. Save. Export to Excel.</p></div>
      </div>
      <span className="local-label"><ShieldCheck size={15} aria-hidden="true" />{persistent ? 'Saved in external storage' : temporary ? 'Temporary demo storage' : 'Saved on this computer'}</span>
    </header>
    <main>
      {temporary && <div className="message error" role="status">Free demo: records and uploaded evidence are temporary and can be lost when the service restarts, redeploys, or sleeps after inactivity. Use sample data only. Export records before leaving; evidence files must be downloaded separately.</div>}
      {publicDemo && <div className="message error" role="status">Public shared demo: anyone can view, add, edit, delete, or download all records and evidence. Do not enter personal or confidential information.</div>}
      {loadError && <div className="message error" role="alert">
        Could not load saved data. {loadError}
        <button type="button" onClick={load}>Try again</button>
      </div>}
      {error && <div className="message error" role="alert">
        {error}
        <button type="button" aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button>
      </div>}
      {notice && <div className="message success" role="status">
        <Check size={17} />{notice}
        <button type="button" aria-label="Dismiss message" onClick={() => setNotice('')}><X size={16} /></button>
      </div>}

      <div ref={editor}>
        <RecordForm
          key={formKey}
          record={record}
          nextNumber={nextNumber}
          restoreDraft={formKey === 0}
          settings={settings}
          disabled={disabled}
          busy={busy}
          run={run}
          onError={setError}
          onRecordChange={setRecord}
          onUnsavedChange={setUnsaved}
          onCancel={resetEditor}
          onSaved={async () => {
            resetEditor();
            await reload('Record saved. You can add another below.');
          }}
        />
      </div>
      <RecordsList
        records={records}
        loading={loading}
        disabled={disabled}
        busy={busy}
        run={run}
        onReload={reload}
        onNotice={setNotice}
        onEdit={edit}
        onDelete={remove}
      />
      <footer className="page-footer"><ShieldCheck size={14} aria-hidden="true" />{persistent ? `${publicDemo ? 'Public shared app. No login required.' : 'Password-protected app.'} Saved records and evidence survive application restarts and redeploys. Provider limits and backups still apply.` : temporary ? `${publicDemo ? 'Public demo. No login required.' : 'Password-protected demo.'} All users share temporary server storage.` : 'Your original Excel template is unchanged. No login or setup needed.'}</footer>
    </main>
  </div>;
}