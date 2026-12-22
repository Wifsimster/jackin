import assert from "node:assert/strict"
import { setTimeout as sleep } from "node:timers/promises"
import { chromium } from "@playwright/test"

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
const shot = (name) => page.screenshot({ path: `windows-e2e/${name}.png` })

try {
  await page.getByLabel("Serveur").fill(`${process.env.USERNAME}@127.0.0.1`)
  assert.match(await page.getByLabel("Clé privée").inputValue(), /id_ed25519$/)
  await page.getByLabel("Passphrase").fill("sesame")
  await shot("1-formulaire")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.getByRole("button", { name: "Faire confiance" }).click()
  await page.getByRole("button", { name: "Déconnecter" }).waitFor()

  const screen = page.locator(".xterm-rows")
  const waitForText = async (text) => {
    for (let i = 0; i < 60; i++) {
      if ((await screen.innerText()).replaceAll("\u00a0", " ").includes(text)) return
      await sleep(500)
    }
    throw new Error(`« ${text} » absent de :\n${await screen.innerText()}`)
  }
  await page.locator(".xterm-screen").click()
  await waitForText(">")
  await page.keyboard.type("cmd /c set /a 1300+37")
  await page.keyboard.press("Enter")
  await waitForText("1337")
  await shot("2-terminal")

  await page.getByRole("button", { name: "À propos et mesures" }).click()
  await page.locator("dd").first().waitFor()
  console.log(await page.locator("dl").innerText())
  await shot("3-mesures")
} catch (error) {
  await shot("echec")
  throw error
}
process.exit(0)
