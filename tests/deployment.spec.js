import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/httpApp.js';

test('built hosted UI runs under Helmet headers and authenticates every proxied request', async ({ page }) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'validation-hosted-browser-'));
  const origin = 'https://validation-hosted.example';
  const password = 'example-test-password-for-isolated-browser-only';
  const { app, store } = createApp({ dataDir, hosting: { origins: [origin], username: 'demo', password } });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  try {
    const violations = [];
    page.on('pageerror', (issue) => violations.push(issue.message));
    page.on('console', (message) => { if (/content security policy|violates.*directive/i.test(message.text())) violations.push(message.text()); });
    // Emulate Render's TLS termination without making external requests. The browser
    // sees HTTPS and the actual production security headers, assets and API responses.
    await page.route(`${origin}/**`, async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const response = await route.fetch({
        url: `http://127.0.0.1:${server.address().port}${url.pathname}${url.search}`,
        headers: { ...request.headers(), host: url.host, 'x-forwarded-proto': 'https', authorization: `Basic ${Buffer.from(`demo:${password}`).toString('base64')}` },
      });
      await route.fulfill({ response });
    });
    const response = await page.goto(`${origin}/`);
    expect(response.headers()['content-security-policy']).toContain("script-src 'self'");
    await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    await page.getByLabel('Description', { exact: true }).fill('Protected built application');
    await page.getByRole('button', { name: 'Save record', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'Protected built application', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('cell', { name: 'Protected built application', exact: true })).toBeVisible();
    expect(violations).toEqual([]);
  } finally {
    await page.close();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('file-free hosted demo hides evidence controls and still saves records', async ({ page }) => {
  await page.route('**/api/health', (route) => route.fulfill({ json: { ok: true, database: 'PostgreSQL', mode: 'protected demo', uploadsEnabled: false } }));
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeEnabled();
  await expect(page.getByText('Connected to PostgreSQL', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Upload evidence', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Evidence uploads are disabled on this demo', { exact: false })).toBeVisible();
  await page.getByLabel('Description', { exact: true }).fill('File-free deployment record');
  await page.getByRole('button', { name: 'Save record', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'File-free deployment record', exact: true })).toBeVisible();
});

test('static-only API failures explain the required backend instead of a generic 404 or JSON error', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, contentType: 'text/html', body: '<html>Not found</html>' }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('deploy as a Node Web Service (not a Static Site)');
  await expect(page.getByRole('button', { name: 'Save record', exact: true })).toBeDisabled();
  await page.unroute('**/api/**');
  await page.route('**/api/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<html>SPA fallback</html>' }));
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('webpage instead of API data');
});