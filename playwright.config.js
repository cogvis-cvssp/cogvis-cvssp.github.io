const { defineConfig } = require('@playwright/test');

// BASE_URL=https://cogvis-cvssp.github.io npm test  -> test the live site.
// Without it, the site is served locally (it's static HTML).
const BASE_URL = process.env.BASE_URL;
const LOCAL = 'http://localhost:8123';

module.exports = defineConfig({
  testDir: './tests',
  timeout: 120_000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: BASE_URL || LOCAL,
    // SLOWMO=500 delays each browser action (ms); use with --headed to watch.
    launchOptions: { slowMo: Number(process.env.SLOWMO) || 0 },
  },
  webServer: BASE_URL ? undefined : {
    command: 'python3 -m http.server 8123',
    url: LOCAL + '/',
    reuseExistingServer: true,
  },
});
