import assert from "node:assert/strict"
import { openedWindow } from "./windows-page.mjs"

const [action, expected] = process.argv.slice(2)
const page = await openedWindow()
if (action === "install") {
  const install = page.getByRole("button", { name: `Installer la ${expected}` })
  await install.waitFor({ timeout: 120_000 })
  await page.screenshot({ path: "windows-e2e/mise-a-jour.png" })
  // L'installeur ferme l'application : la réponse au clic peut ne jamais revenir.
  await install.click({ noWaitAfter: true }).catch(() => {})
} else {
  await page.getByRole("button", { name: "À propos et mesures" }).click()
  const title = page.getByRole("heading", { name: /^JackIn \d/ })
  assert.equal(await title.innerText(), `JackIn ${expected}`)
  await page.screenshot({ path: "windows-e2e/version-installee.png" })
}
process.exit(0)
