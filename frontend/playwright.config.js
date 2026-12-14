// Test end-to-end: il browser vero sull'interfaccia vera (vite), collegata a un back end con il modello finto
// dei test (e2e/server.mjs). Nessuna chiamata a OpenRouter, Chroma o data agent.
//   npx playwright install chromium   # la prima volta
//   npm run test:e2e
import { defineConfig, devices } from "@playwright/test";

const BACKEND = 3901;
const FRONTEND = 5199;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  retries: 0,
  use: { baseURL: `http://127.0.0.1:${FRONTEND}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    { command: `node e2e/server.mjs ${BACKEND}`, url: `http://127.0.0.1:${BACKEND}/api/health`, reuseExistingServer: false },
    {
      command: `npx vite --strictPort --port ${FRONTEND} --host 127.0.0.1`,
      url: `http://127.0.0.1:${FRONTEND}`,
      env: { BACKEND_URL: `http://127.0.0.1:${BACKEND}` },
      reuseExistingServer: false,
    },
  ],
});
