import { execFileSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium } from "@playwright/test"

/** Se raccorde à la fenêtre de JackIn, ouverte avec le port de pilotage. */
export async function openedWindow() {
  let browser
  for (let attempt = 0; !browser; attempt++) {
    try {
      browser = await chromium.connectOverCDP("http://127.0.0.1:9222")
    } catch (error) {
      if (attempt > 60) throw error
      await sleep(500)
    }
  }
  // Le port répond avant que la fenêtre existe.
  const [context] = browser.contexts()
  const page = context.pages()[0] ?? (await context.waitForEvent("page"))
  // L'animation de lancement doit s'effacer d'elle-même.
  await page.locator("#splash").waitFor({ state: "detached" })
  return page
}

/** Ferme JackIn comme son bouton, puis attend que WebView2 s'arrête aussi. */
export async function closedWindow(page) {
  // La fenêtre disparaît souvent avant de répondre.
  await page
    .evaluate(() => window.__TAURI_INTERNALS__.invoke("press_window_button", { button: "close" }))
    .catch(() => {})
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(500)
    try {
      await fetch("http://127.0.0.1:9222/json/version")
    } catch {
      // Tant que l'ancien tourne, un nouveau JackIn lui laisserait la place.
      if (!execFileSync("tasklist").toString().includes("jackin.exe")) return
    }
  }
  throw new Error("JackIn tourne toujours, 30 s après sa fermeture")
}
