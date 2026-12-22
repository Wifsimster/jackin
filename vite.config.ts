import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": resolve(import.meta.dirname, "./src") } },
  // Port attendu par Tauri en développement.
  server: { port: 1420, strictPort: true },
  // WebView2 suit Edge : inutile de viser des navigateurs plus anciens.
  build: { target: "chrome120" },
  clearScreen: false,
})
