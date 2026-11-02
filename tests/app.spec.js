import { test, expect } from '@playwright/test';
import ExcelJS from 'exceljs';

test('persistent public storage shows accurate status and shared-data warning after refresh', async ({ page }) => {
  await page.route('**/api/health', (route) => route.fulfill({ json: {
    ok: true, database: 'PostgreSQL', evidence: 'S3', persistent: true, temporary: false, publicDemo: true,
  } }));
  await page.goto('/');
  await expect(page.getByText('Saved in external storage', { exact: true })).toBeVisible();
  await expect(page.getByText(/anyone can view, add, edit, delete, or download/)).toBeVisible();
  await expect(page.getByText(/Saved records and evidence survive application restarts and redeploys/)).toBeVisible();
  await expect(page.getByText(/Free demo: records and uploaded evidence are temporary/)).toHaveCount(0);
  await expect(page.getByText(/Password-protected demo/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Saved in external storage', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
});

test('one-page form supports optional records, free-text names, evidence, edit, search and export', async ({ page }) => {
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Validation Tool', exact: true })).toBeVisible();
  await expect(page.getByText('Turn observations into', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Your validation workspace', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Add a record', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('[required]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('1');
  await page.screenshot({ path: 'test-results/simple-desktop.png', fullPage: true });

  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Untitled record', exact: true })).toBeVisible();

  await expect(page.getByLabel('SR number', { exact: true })).toBeEditable();
  await expect(page.locator('.form-grid input').first()).toHaveAttribute('id', 'srNumber');
  await expect(page.getByLabel('Testing source', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add application', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: 'Application', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('2');
  await page.getByRole('textbox', { name: 'Application', exact: true }).fill('Customer Portal');
  await expect(page.getByLabel('Application', { exact: true })).toHaveValue('Customer Portal');
  await expect(page.getByRole('combobox', { name: 'Tested by', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add tested by', exact: true })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Tested by', exact: true }).fill('Alex Taylor');
  await expect(page.getByLabel('Tested by', { exact: true })).toHaveValue('Alex Taylor');
  await page.getByLabel('PCR number', { exact: true }).fill('PCR-127');
  await page.getByLabel('Description', { exact: true }).fill('Customer loses delivery address in checkout');
  await page.getByLabel('Actual behavior / issues', { exact: true }).fill('Returning to basket clears the address');
  await page.getByLabel('Expected behavior', { exact: true }).fill('Keep the customer address');
  await page.getByLabel('Priority', { exact: true }).selectOption('High');
  await page.getByLabel('Status', { exact: true }).selectOption('In Progress');
  await page.getByText('More details', { exact: false }).click();
  await page.getByLabel('Reported date', { exact: true }).fill('2026-10-29');
  await page.getByLabel('Suggestion to feature', { exact: true }).fill('Remember saved addresses');
  await page.getByLabel('Upload evidence', { exact: true }).setInputFiles({ name: 'customer-journey.txt', mimeType: 'text/plain', buffer: Buffer.from('Customer journey evidence') });
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('cell', { name: /Customer loses delivery address/ })).toBeVisible();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('3');
  await page.getByRole('searchbox', { name: 'Search records', exact: true }).fill('PCR-127');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Edit record/ }).click();
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('2');
  await expect(page.locator('tbody tr td').first()).toHaveText('2');
  await expect(page.getByRole('link', { name: 'customer-journey.txt', exact: true })).toBeVisible();
  await expect(page.getByLabel('Suggestion to feature', { exact: true })).toHaveValue('Remember saved addresses');
  await expect(page.getByRole('textbox', { name: 'Tested by', exact: true })).toHaveValue('Alex Taylor');
  await page.getByRole('textbox', { name: 'Tested by', exact: true }).fill('Sam Morgan');
  await page.getByLabel('Status', { exact: true }).selectOption('Closed');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Closed', exact: true })).toBeVisible();
  const exportEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  const exported = await exportEvent;
  expect(exported.suggestedFilename()).toMatch(/Validation_.*\.xlsx/);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await exported.path());
  expect(workbook.worksheets[0].getCell('K2').text).toBe('Sam Morgan');
  await page.screenshot({ path: 'test-results/simple-records.png', fullPage: true });
  expect(errors).toEqual([]);
});

test('simple mobile form restores drafts and handles clear and delete', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByLabel('Description', { exact: true }).fill('Recover my customer observation');
  await page.getByRole('textbox', { name: 'Tested by', exact: true }).fill('Draft tester');
  await page.reload();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Recover my customer observation');
  await expect(page.getByRole('textbox', { name: 'Tested by', exact: true })).toHaveValue('Draft tester');
  await page.screenshot({ path: 'test-results/simple-mobile.png', fullPage: true });
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('');
  await page.getByLabel('Description', { exact: true }).fill('Delete this sample');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Delete this sample', exact: true })).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search records', exact: true }).fill('Delete this sample');
  await page.getByRole('button', { name: /Delete record/ }).click();
  await expect(page.getByText('No matching records.', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('switching records protects unsaved changes and cancel leaves a clean form', async ({ page }) => {
  const response = await page.request.post('/api/records', { data: { description: 'Switching record sample' } });
  const record = await response.json();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await page.getByLabel('Description', { exact: true }).fill('Unfinished new draft');
  await page.getByRole('searchbox').fill('Switching record sample');

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: `Edit record ${record.id}`, exact: true }).click();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Unfinished new draft');

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: `Edit record ${record.id}`, exact: true }).click();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Switching record sample');
  await expect(page.getByLabel('PCR number', { exact: true })).toBeFocused();
  await page.getByLabel('Description', { exact: true }).fill('Unsaved edit');

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Cancel editing', exact: true }).click();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Unsaved edit');

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Cancel editing', exact: true }).click();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('');
  await expect(page.getByRole('searchbox')).toHaveValue('Switching record sample');
  await page.reload();
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('');
});

test('failed evidence uploads can be retried without duplicating a record', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await page.getByLabel('Description', { exact: true }).fill('Retry evidence sample');
  await page.getByLabel('Upload evidence', { exact: true }).setInputFiles({
    name: 'retry.txt', mimeType: 'text/plain', buffer: Buffer.from('Evidence for retry'),
  });
  await page.route('**/api/records/*/attachments', (route) => route.fulfill({
    status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Temporary upload failure.' }),
  }), { times: 1 });
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Your record was saved, but the file changes failed.');
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Record saved.');
  await page.getByRole('searchbox').fill('Retry evidence sample');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Edit record/ }).click();
  await expect(page.getByRole('link', { name: 'retry.txt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remove retry.txt', exact: true }).click();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Record saved.');
  await page.getByRole('button', { name: /Edit record/ }).click();
  await expect(page.getByRole('link', { name: 'retry.txt', exact: true })).toHaveCount(0);
});

test('Excel import, pagination and filtered export work in the records component', async ({ page }) => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Records');
  sheet.addRow(['Description', 'Application Name']);
  for (let index = 1; index <= 12; index++) sheet.addRow([`Imported sample ${index}`, 'Import app']);

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Import Excel', exact: true })).toBeEnabled();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByLabel('Import workbook', { exact: true }).setInputFiles({
    name: 'records.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  });
  await expect(page.getByRole('status')).toHaveText('12 records imported.');
  await page.getByRole('searchbox').fill('Imported sample');
  await expect(page.locator('tbody tr')).toHaveCount(10);
  await page.getByRole('button', { name: 'Show more', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(12);
  await page.getByRole('searchbox').fill('Imported sample 12');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Edit record/ }).click();
  await expect(page.getByRole('textbox', { name: 'Application', exact: true })).toHaveValue('Import app');

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.readFile(await (await downloading).path());
  expect(exported.worksheets[0].rowCount).toBe(2);
  expect(exported.worksheets[0].getRow(2).getCell(4).text).toBe('Imported sample 12');
});

test('editable SR numbers survive drafts, save, edit, reload and Excel export', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await page.getByLabel('SR number', { exact: true }).fill('8123');
  await page.reload();
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('8123');
  await page.getByLabel('Description', { exact: true }).fill('Editable SR sample');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Record saved.');
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('8124');
  await page.getByRole('searchbox').fill('Editable SR sample');
  await expect(page.locator('tbody tr td').first()).toHaveText('8123');
  await page.getByRole('button', { name: /Edit record/ }).click();
  await page.getByLabel('SR number', { exact: true }).fill('9123');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.locator('tbody tr td').first()).toHaveText('9123');
  await page.reload();
  await page.getByRole('searchbox').fill('9123');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Edit record/ }).click();
  await expect(page.getByLabel('SR number', { exact: true })).toHaveValue('9123');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(await (await downloading).path());
  expect(workbook.worksheets[0].getCell('A2').value).toBe(9123);
});

test('polished layout stays responsive and preserves search reset and keyboard access', async ({ page }) => {
  await page.request.post('/api/records', { data: {
    description: 'Responsive design sample', application: 'Customer Portal',
    pcrNumber: 'PCR-204', priority: 'High', status: 'In Progress', testedBy: 'Alex Taylor',
  } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await page.getByLabel('SR number', { exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('PCR number', { exact: true })).toBeFocused();
  expect(await page.getByLabel('PCR number', { exact: true }).evaluate((input) => getComputedStyle(input).outlineStyle)).not.toBe('none');

  await page.getByRole('searchbox').fill('Nothing matches this query');
  await expect(page.getByText('No matching records.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show all records', exact: true }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.getByRole('searchbox').fill('Responsive design sample');
  await expect(page.locator('tbody tr')).toHaveCount(1);
  await expect(page.locator('.badge.red')).toHaveText('High');
  await expect(page.locator('.badge.amber')).toHaveText('In Progress');
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.getByRole('searchbox').fill('Responsive design sample');

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeVisible();
    if (width !== 320) await page.screenshot({ path: `test-results/polished-${width}.png`, fullPage: true });
  }
});