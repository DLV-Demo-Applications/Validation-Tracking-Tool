import ExcelJS from 'exceljs';
import { columns, emptyRecord } from '../shared/recordSchema.js';

const normalize = (text) => String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const textOf = (cell) => {
  if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
  return cell.text?.trim() || '';
};

export async function previewWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error('The workbook has no worksheets.');
  if (sheet.rowCount > 5001 || sheet.columnCount > 100) throw new Error('Import supports up to 5,000 rows and 100 columns.');
  const header = sheet.getRow(1);
  const mapping = columns.map(([key, label]) => {
    let index = 0;
    header.eachCell((cell, number) => { if (normalize(cell.text) === normalize(label)) index = number; });
    return [key, index];
  }).filter(([, index]) => index);
  if (!mapping.length) throw new Error('No matching template headers found. Use an exported workbook or the supplied template.');
  const records = [];
  const warnings = [];
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = sheet.getRow(i);
    const record = emptyRecord();
    for (const [key, index] of mapping) {
      const cell = row.getCell(index);
      if (key.endsWith('Date') && typeof cell.value === 'number') {
        record[key] = new Date(Date.UTC(1899, 11, 30) + cell.value * 86400000).toISOString().slice(0, 10);
      } else record[key] = textOf(cell);
    }
    if (record.priority === 'High -> Medium' && record.status === 'pcr status') {
      warnings.push(`Row ${i}: skipped original template guidance.`); continue;
    }
    if (Object.values(record).some(Boolean)) records.push({ row: i, data: record });
  }
  return { records, warnings, sheet: sheet.name, matchedColumns: mapping.length };
}

export async function exportWorkbook(records, templatePath) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);
  // ExcelJS spliceRows does not reliably clear trailing rows. Rebuild the data
  // sheet inside the loaded workbook so original guidance never leaks to export.
  const original = workbook.worksheets[0];
  const name = original.name;
  workbook.removeWorksheet(original.id);
  const sheet = workbook.addWorksheet(name);
  sheet.getRow(1).values = ['SR No', ...columns.map(([, label]) => label), 'Evidence Files'];
  for (const record of records) {
    sheet.addRow([record.srNumber ?? record.id, ...columns.map(([key]) => record[key] || ''), record.attachments.map((file) => file.name).join('; ')]);
  }
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(sheet.rowCount, 1), column: sheet.columnCount } };
  sheet.getRow(1).height = 30;
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF185F50' } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  sheet.columns.forEach((column, index) => {
    column.width = [3, 4, 5, 12].includes(index) ? 42 : 23;
    column.alignment = { vertical: 'top', wrapText: true };
  });
  return workbook.xlsx.writeBuffer();
}