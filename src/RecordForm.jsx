import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, LoaderCircle, Paperclip, PencilLine, Plus, Upload, X } from 'lucide-react';
import { api } from './apiClient.js';
import { columns, emptyRecord } from '../shared/recordSchema.js';

const DRAFT_KEY = 'validation-studio-new-draft';
const detailFields = ['reportedDate', 'closureDate', 'category', 'featureDecision', 'remarks', 'featureSuggestion'];

function readDraft() {
  try {
    const saved = JSON.parse(localStorage.getItem(DRAFT_KEY));
    const draft = Object.fromEntries(columns.map(([key]) => [key, typeof saved?.[key] === 'string' ? saved[key] : '']));
    if (typeof saved?.srNumber === 'string') draft.srNumber = saved.srNumber;
    return draft;
  } catch {
    return emptyRecord();
  }
}

function clearDraft() {
  try { localStorage.removeItem(DRAFT_KEY); }
  catch { /* Database saves still work when browser storage is disabled. */ }
}

function TextField({ name, label, value, onChange, area = false, full = false, type = 'text', placeholder = '' }) {
  const Input = area ? 'textarea' : 'input';
  return <div className={`field ${full ? 'full' : ''}`}>
    <label htmlFor={name}>{label}</label>
    <Input
      id={name}
      type={area ? undefined : type}
      rows={area ? 2 : undefined}
      value={value || ''}
      maxLength={20000}
      placeholder={placeholder}
      onChange={(event) => onChange(name, event.target.value)}
    />
  </div>;
}

function Dropdown({ name, label, value, options, onChange }) {
  return <div className="field">
    <label htmlFor={name}>{label}</label>
    <select id={name} value={value || ''} onChange={(event) => onChange(name, event.target.value)}>
      <option value="">Select…</option>
      {value && !options.includes(value) && <option value={value}>{value}</option>}
      {options.map((option) => <option key={option}>{option}</option>)}
    </select>
  </div>;
}

export default function RecordForm({ record, nextNumber, restoreDraft, settings, disabled, uploadsEnabled = true, busy, run, onError, onRecordChange, onUnsavedChange, onCancel, onSaved }) {
  const [form, setForm] = useState(() => record || (restoreDraft ? readDraft() : emptyRecord()));
  const [files, setFiles] = useState([]);
  const [removedFiles, setRemovedFiles] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [moreDetails, setMoreDetails] = useState(() => detailFields.some((key) => record?.[key]));
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef(null);
  const unsaved = dirty || files.length > 0 || removedFiles.length > 0;

  useEffect(() => { onUnsavedChange(unsaved); }, [unsaved, onUnsavedChange]);

  useEffect(() => {
    if (record) document.getElementById('pcrNumber')?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (form.id) return;
    try {
      if (form.srNumber || columns.some(([key]) => form[key])) localStorage.setItem(DRAFT_KEY, JSON.stringify(form));
      else clearDraft();
    } catch { /* Draft recovery is optional; database saves are unaffected. */ }
  }, [form]);

  useEffect(() => {
    function warn(event) {
      if (!unsaved) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  function update(key, value) {
    setForm((current) => ({ ...current, [key]: value }));
    setDirty(true);
  }

  function discard() {
    if (unsaved && !window.confirm('Discard your unsaved changes?')) return;
    clearDraft();
    onCancel();
  }

  function addFiles(list) {
    if (!uploadsEnabled) return;
    const added = [...list];
    if (added.some((file) => file.size > 10 * 1024 * 1024)) {
      onError('Choose files smaller than 10 MB each.');
      return;
    }
    if (files.length + added.length > 10) {
      onError('You can add up to 10 files at a time.');
      return;
    }
    setFiles((current) => [...current, ...added]);
    onError('');
  }

  function save(event) {
    event.preventDefault();
    run('save', async () => {
      let saved;
      try {
        saved = await api(form.id ? `/records/${form.id}` : '/records', {
          method: form.id ? 'PUT' : 'POST',
          body: form,
        });
        setForm(saved);
        onRecordChange(saved);
        setDirty(false);
        if (!form.id) clearDraft();

        // Keep completed changes in state so a failed upload can be retried safely.
        for (const id of removedFiles) {
          await api(`/records/${saved.id}/attachments/${id}`, { method: 'DELETE' });
          setRemovedFiles((current) => current.filter((item) => item !== id));
          setForm((current) => ({ ...current, attachments: current.attachments.filter((file) => file.id !== id) }));
        }
        if (files.length) {
          const body = new FormData();
          files.forEach((file) => body.append('files', file));
          saved = await api(`/records/${saved.id}/attachments`, { method: 'POST', body });
          setForm(saved);
          setFiles([]);
        }
      } catch (issue) {
        const message = saved ? 'Your record was saved, but the file changes failed. Click Save to retry. ' : '';
        throw new Error(message + issue.message);
      }
      await onSaved();
    });
  }

  function textField(name, label, options = {}) {
    return <TextField name={name} label={label} value={form[name]} onChange={update} {...options} />;
  }

  function dropdown(name, label) {
    return <Dropdown name={name} label={label} value={form[name]} options={settings[name]} onChange={update} />;
  }

  return <section className={`card form-card ${form.id ? 'editing' : ''}`} aria-labelledby="form-title">
    <div className="card-heading">
      <div className="section-title">
        <span className="section-icon">{form.id ? <PencilLine size={20} aria-hidden="true" /> : <Plus size={21} aria-hidden="true" />}</span>
        <div>
          <h2 id="form-title">{form.id ? `Edit record #${form.srNumber}` : 'Add a record'}</h2>
          <p>{form.id ? 'Make your changes, then save to update this record.' : 'Start with what you know. You can always add more later.'}</p>
        </div>
      </div>
      <span className="optional-note">All fields are optional</span>
    </div>
    <form onSubmit={save} aria-busy={busy === 'save'}>
      <fieldset disabled={disabled}>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="srNumber">SR number</label>
            <input
              id="srNumber"
              type="number"
              min="1"
              step="1"
              value={form.srNumber ?? nextNumber ?? ''}
              onChange={(event) => update('srNumber', event.target.value)}
              title="Automatically suggested; change it if needed"
            />
          </div>
          {textField('pcrNumber', 'PCR number', { placeholder: 'e.g. PCR-042' })}
          {textField('application', 'Application', { placeholder: 'Enter application name' })}
          {textField('description', 'Description', { area: true, full: true, placeholder: 'What did you notice in the application?' })}
          <div className="behavior-grid full">
            {textField('actualBehavior', 'Actual behavior / issues', { area: true, placeholder: 'What happened?' })}
            {textField('expectedBehavior', 'Expected behavior', { area: true, placeholder: 'What should happen?' })}
          </div>
          {dropdown('priority', 'Priority')}
          {dropdown('status', 'Status')}
          {textField('testedBy', 'Tested by', { placeholder: 'Enter tester name' })}
        </div>

        <details className="more-details" open={moreDetails} onToggle={(event) => setMoreDetails(event.currentTarget.open)}>
          <summary><span className="details-label">More details</span><span className="details-description">Dates, remarks & feature suggestions</span><ChevronDown size={16} aria-hidden="true" /></summary>
          <div className="form-grid">
            {textField('reportedDate', 'Reported date', { type: 'date' })}
            {textField('closureDate', 'Closure date', { type: 'date' })}
            {dropdown('category', 'Issue category')}
            {dropdown('featureDecision', 'Feature decision')}
            {textField('remarks', 'Evidence / remarks', { area: true })}
            {textField('featureSuggestion', 'Suggestion to feature', { area: true })}
          </div>
        </details>

        {!uploadsEnabled && <p className="optional-note">Evidence uploads are disabled on this demo because file storage is temporary. You can still save remarks and export Excel.</p>}
        {uploadsEnabled && <div
          className={`evidence ${dragging ? 'dragging' : ''}`}
          onDragOver={(event) => { event.preventDefault(); if (!disabled) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            if (!disabled) addFiles(event.dataTransfer.files);
          }}
        >
          <div className="evidence-heading">
            <span><span className="upload-icon"><Upload size={19} aria-hidden="true" /></span>Evidence <small>(optional)</small></span>
            <button type="button" className="button attach-button" onClick={() => fileInput.current.click()}><Paperclip size={14} aria-hidden="true" />Attach files</button>
          </div>
          <p>Attach or drop screenshots and files here. Up to 10 files, 10 MB each.</p>
          <input ref={fileInput} type="file" multiple hidden aria-label="Upload evidence" onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }} />
          {(form.attachments || []).filter((file) => !removedFiles.includes(file.id)).map((file) => <div className="file-row" key={file.id}>
            <a href={`/api/attachments/${file.id}`}>{file.name}</a>
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setRemovedFiles((current) => [...current, file.id])}><X size={15} /></button>
          </div>)}
          {files.map((file, index) => <div className="file-row" key={`${file.name}-${index}`}>
            <span>{file.name} <small>Ready to save</small></span>
            <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles((current) => current.filter((_, position) => position !== index))}><X size={15} /></button>
          </div>)}
        </div>}
        <div className="form-actions">
          <button className="button primary" type="submit">{busy === 'save' ? <LoaderCircle size={16} className="spinning" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{busy === 'save' ? 'Saving…' : form.id ? 'Save changes' : 'Save record'}</button>
          <button type="button" className="button" onClick={discard}>{form.id ? 'Cancel editing' : 'Clear'}</button>
          <span className={`save-hint ${unsaved ? 'unsaved' : ''}`}><span aria-hidden="true" />{unsaved ? 'You have unsaved changes' : 'Ready when you are'}</span>
        </div>
      </fieldset>
    </form>
  </section>;
}