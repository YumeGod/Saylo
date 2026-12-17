import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const baseURL = "http://127.0.0.1:3298";
export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  timeout: 30000,
  workers: 2,
  reporter: "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: [3298, 3299].map((port) => ({
    command: "npm run start -- -p " + port,
    url: "http://127.0.0.1:" + port,
    reuseExistingServer: false,
    env: {
      SAYLO_DATA_DIR: (process.env["SAYLO_TEST_DB_" + port] ||= mkdtempSync(
        join(tmpdir(), "saylo-playwright-"),
      )),
      OPENROUTER_API_KEY: "",
      SAYLO_ACCESS_PASSWORD: port === 3299 ? "saylo-test-only" : "",
    },
  })),
});
