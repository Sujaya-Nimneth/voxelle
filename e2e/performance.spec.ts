import { test, expect } from '@playwright/test';

// Opt-in diagnostic. Collect Chromium rendering and heap counters without
// imposing a hardware-dependent timing threshold on CI.
test('100 messages during a streamed reply', async ({ page }) => {
  test.skip(!process.env.VOXELLE_PROFILE);
  test.setTimeout(90000);
  await page.addInitScript(() => {
    localStorage.setItem('voxelle_auto_speak', 'false');
    let turns = 0;
    const transport = window.fetch;
    window.fetch = async (input, init) => {
      if (input !== '/api/chat' || init?.method !== 'POST') return transport(input, init);
      const turn = ++turns;
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream({
          async start(controller) {
            const emit = (value: unknown) =>
              controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
            if (turn === 50) {
              for (let i = 0; i < 12; i++) {
                emit({ type: 'delta', text: 'A sample chunk. ' });
                await new Promise((resolve) => setTimeout(resolve, 80));
              }
            }
            emit({ type: 'delta', text: 'Answer ' + turn + '.' });
            emit({ type: 'done' });
            controller.close();
          },
        }),
      );
    };
  });
  await page.goto('/');
  const composer = page.getByRole('textbox').first();
  const log = page.getByRole('log');
  await expect(page.getByText('New conversation', { exact: true }).last()).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(
      metrics
        .filter((m) =>
          ['LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'ScriptDuration'].includes(m.name),
        )
        .map((m) => [m.name, m.value]),
    );
  };
  for (let i = 1; i <= 50; i++) {
    if (i === 50) {
      await cdp.send('HeapProfiler.collectGarbage');
      console.log('before', await metrics());
    }
    await composer.fill('Prompt ' + i);
    await composer.press('Enter');
    await expect(log).toContainText('Answer ' + i + '.');
  }
  await cdp.send('HeapProfiler.collectGarbage');
  console.log('after', await metrics());
  await expect(log.getByRole('button', { name: 'Copy reply' })).toHaveCount(50);
});
