import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:3197', reducedMotion: 'reduce' },
  webServer: {
    command: 'npm run start -- --hostname 127.0.0.1 --port 3197',
    url: 'http://127.0.0.1:3197',
    env: { AI_PROVIDER: 'mock', VOXELLE_PUBLIC: '0' },
  },
});
