export const columns = [
  ['pcrNumber', 'PCR Number'],
  ['application', 'Application Name'],
  ['description', 'Description'],
  ['actualBehavior', 'Actual Behavior/Issues'],
  ['expectedBehavior', 'Expected'],
  ['priority', 'Priority'],
  ['status', 'Status'],
  ['closureDate', 'Closure Date'],
  ['reportedDate', 'Reported Date'],
  ['testedBy', 'Tested by'],
  ['remarks', 'Evidence/Remark'],
  ['featureSuggestion', 'suggestion to Feature'],
  ['category', 'Issue Category'],
  ['featureDecision', 'Feature Decision'],
];

export const defaultSettings = {
  priority: ['High', 'Medium', 'Low'],
  status: ['Open', 'In Progress', 'Under Evaluation', 'Resolved', 'Closed', 'Backlog'],
  category: ['Bug', 'Enhancement'],
  featureDecision: ['Accepted as a feature', 'Rejected', 'Backlog', 'Under Evaluation'],
};

export const settingLabels = {
  priority: 'Priorities', status: 'Statuses', category: 'Issue categories', featureDecision: 'Feature decisions',
};

export const emptyRecord = () => Object.fromEntries(columns.map(([key]) => [key, '']));
export const isClosed = (record) => ['closed', 'resolved'].includes(record.status?.toLowerCase());

export function validateRecord(input, settings, allowUnknown = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('A record must be an object.');
  const record = emptyRecord();
  if (input.srNumber !== undefined && input.srNumber !== null && input.srNumber !== '') {
    const value = input.srNumber;
    if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
      throw new Error('SR number must be a positive whole number.');
    }
    record.srNumber = Number(value);
  }
  for (const [key, label] of columns) {
    const value = input[key] ?? '';
    if (typeof value !== 'string') throw new Error(`${label} must be text.`);
    if (value.length > 20000) throw new Error(`${label} exceeds 20,000 characters.`);
    record[key] = value.trim();
    if (key.endsWith('Date') && record[key]) {
      const date = new Date(`${record[key]}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(record[key]) || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== record[key]) {
        throw new Error(`${label} must be a valid date (YYYY-MM-DD).`);
      }
    }
    if (!allowUnknown && defaultSettings[key] && record[key] && !settings[key].includes(record[key])) {
      throw new Error(`Add “${record[key]}” to ${settingLabels[key]} in Settings first.`);
    }
  }
  return record;
}