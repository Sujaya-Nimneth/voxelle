import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('voxelle_auto_speak', 'false'));
  await page.goto('/');
  await expect(page.getByRole('textbox').first()).toBeVisible();
  await page.waitForFunction(() => !!localStorage.getItem('voxelle_conversations'));
});

test('keyboard focus, thread isolation, calendar download and mobile width', async ({ page }) => {
  const composer = page.getByRole('textbox').first();
  await expect(page.getByText('New conversation', { exact: true }).last()).toBeVisible();
  await page.keyboard.press('/');
  await expect(composer).toBeFocused();
  await composer.fill('private draft');
  await page
    .getByRole('button', { name: 'New conversation', exact: true })
    .first()
    .click({ timeout: 3000 });
  await expect(composer).toHaveText('');
  await composer.fill('Schedule a team sync tomorrow at 10:00 AM for 30 minutes');
  await composer.press('Enter');
  const download = page.waitForEvent('download', { timeout: 8000 });
  await page
    .getByRole('button', { name: /Download .*ics/ })
    .first()
    .click({ timeout: 5000 });
  expect(await readFile(await (await download).path(), 'utf8')).toContain('SUMMARY:Team sync');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(composer).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('interruption exposes one retry without duplicating history', async ({ page }) => {
  let attempts = 0;
  await page.route('**/api/chat', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    expect(route.request().postDataJSON().messages).toHaveLength(1);
    await route.fulfill({
      contentType: 'application/x-ndjson',
      body:
        ++attempts === 1
          ? '{"type":"delta","text":"partial"}\n{"type":"error","message":"Lost connection"}\n{"type":"done"}'
          : '{"type":"delta","text":"Recovered"}\n{"type":"done"}',
    });
  });
  const composer = page.getByRole('textbox').first();
  await composer.fill('test');
  await composer.press('Enter');
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toHaveCount(1);
  await retry.click();
  await expect(page.getByRole('log').getByText('Recovered')).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('HTTP status codes gate invalid requests before dispatch', async ({ request }) => {
  const post = (data: string) => request.post('/api/chat', { data });
  expect((await post('null')).status()).toBe(400);
  expect(
    (
      await post(JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(4001) }] }))
    ).status(),
  ).toBe(413);
  const image = await post(
    JSON.stringify({
      messages: [{ role: 'user', content: '' }],
      image: 'data:image/png;base64,YQ==',
    }),
  );
  expect(await image.text()).toContain('cannot inspect images');
  for (let i = 0; i < 30; i++) await post('null');
  const limited = await post('null');
  expect(limited.status()).toBe(429);
  expect(limited.headers()['retry-after']).toBe('60');
});
