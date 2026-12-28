import { defineConfig, devices } from "@playwright/test";
import { chromium } from "playwright";

// NexTerm E2E layer.
//
// These tests drive the REAL built web UI (`npm run build` → `dist/`, served by
// `vite preview`) in a headless Chromium. In the browser there is no Tauri
// runtime, so the app transparently falls back to the mock backend
// (`src/lib/mock-backend.ts` + mock-files/net/tools). Appending `?demo` to the
// URL seeds the in-memory store with demo folders, sessions and history, so the
// full React UI renders a populated workspace — no Rust, no real SSH, no network.
//
// This exercises things jsdom unit tests cannot: lazy/Suspense chunk loading,
// real keyboard shortcuts, Radix/cmdk portals, and the appearance engine writing
// data-* attributes on <html>.
const PORT = 4318;

// Reuse the pre-installed Chromium. The sandbox ships a matching browser under
// PLAYWRIGHT_BROWSERS_PATH; resolving the path from the `playwright` package
// guarantees we launch it regardless of where @playwright/test would look, and
// never triggers a download.
const executablePath = (() => {
  try {
    return chromium.executablePath();
  } catch {
    return undefined;
  }
})();

export default defineConfig({
  testDir: ".",
  // Keep traces/screenshots alongside the HTML report, both under e2e/ (gitignored).
  outputDir: new URL("./test-results", import.meta.url).pathname,
  // Build the app, then serve dist/ with vite preview on a fixed, strict port.
  // A single preview server is shared by all specs.
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    cwd: "..",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
  },
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      args: ["--no-sandbox"],
      ...(executablePath ? { executablePath } : {}),
    },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // The whole suite is single-browser and CPU-light; a short global timeout keeps
  // a hung selector from stalling CI. One retry absorbs rare startup jitter.
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: 1,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  fullyParallel: true,
});
