import { defineConfig } from "@playwright/test"

export default defineConfig({
  testDir: "e2e",
  use: {
    baseURL: "http://localhost:4173",
    viewport: { width: 1200, height: 760 },
    launchOptions: { executablePath: process.env.CHROMIUM },
  },
  webServer: {
    command: "npx vite preview --port 4173 --strictPort",
    url: "http://localhost:4173",
  },
})
