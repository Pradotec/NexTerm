/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

// The frontend is compiled into static assets embedded in the native binary.
// The dev server below is only used during development (`tauri dev`).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    chunkSizeWarningLimit: 2000,
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    // The e2e/ folder holds Playwright specs (own runner + webServer); keep them
    // out of the jsdom unit-test run. `npm run e2e` drives those separately.
    exclude: [...configDefaults.exclude, "e2e/**"],
    // Several tests render the whole <App/> (xterm, lazy views, onboarding). Under
    // the suite's parallel CPU load that can exceed vitest's 5s default and flake,
    // so give heavy renders headroom; fast tests are unaffected.
    testTimeout: 20000,
  },
});
