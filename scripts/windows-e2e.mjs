import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { openedWindow } from "./windows-page.mjs"

const page = await openedWindow()
const shot = (name) => page.screenshot({ path: `windows-e2e/${name}.png` })

try {
  await page.getByLabel("Serveur").fill(`${process.env.USERNAME}@127.0.0.1`)
  const key = page.getByLabel("Clé privée", { exact: true })
  assert.match(await key.inputValue(), /id_ed25519$/)
  await page.getByLabel("Nom").fill("ce PC")
  await shot("1-formulaire")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.getByRole("button", { name: "Faire confiance" }).click()
  await page.getByLabel(/Passphrase/).fill("sesame")
  await page.getByRole("checkbox", { name: "Retenir" }).click()
  await page.getByRole("button", { name: "Valider" }).click()
  await page.getByRole("img", { name: "Connectée" }).first().waitFor()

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
  // Windows n'a pas de /proc : la barre doit mesurer ou disparaître, jamais rester en attente.
  await page.getByText("Mesures en attente…").waitFor({ state: "hidden" })
  const bar = page.getByRole("region", { name: "Moniteur" })
  if (await bar.isVisible())
    assert.notEqual(await bar.getByRole("group", { name: "Hôte" }).innerText(), "")
  console.log("Moniteur :", (await bar.isVisible()) ? await bar.innerText() : "absent")
  await shot("2-terminal")

  await page.getByRole("button", { name: "À propos et mesures" }).click()
  await page.locator("dd").first().waitFor()
  console.log(await page.locator("dl").innerText())
  await shot("3-mesures")
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Déconnecter" }).click()

  // Le sélecteur de fichiers est une fenêtre de Windows, hors de portée d'ici.
  const file = resolve("windows-e2e/export.mxtsessions")
  const lines = [
    "[Bookmarks]",
    "SubRep=",
    "ImgNum=42",
    "[Bookmarks_1]",
    "SubRep=Prod\\Données",
    "ImgNum=41",
    "web= #109#0%10.0.0.1%2222%root%%-1%-1%%%%%0%0%0%%%-1%0%0%0%%1080%%0%0%1#",
    "bureau= #91#4%10.0.0.2%3389%bob%0#",
  ]
  writeFileSync(file, lines.join("\r\n"), "latin1")
  const report = await page.evaluate(
    (path) => window.__TAURI_INTERNALS__.invoke("import_sessions", { path }),
    file,
  )
  assert.deepEqual(report, { added: 1, known: 0, skipped: { RDP: 1 } })

  // Après rechargement : sessions relues du disque, passphrase reprise du coffre.
  await page.reload()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  await saved.getByRole("button", { name: "Prod" }).click()
  await saved.getByRole("button", { name: "Données" }).click()
  await saved.getByRole("button", { name: /^web/ }).waitFor()
  await saved.getByRole("button", { name: /^ce PC/ }).click()
  await page.getByRole("img", { name: "Connectée" }).first().waitFor()
  await waitForText(">")
  await shot("4-sessions")
} catch (error) {
  await shot("echec")
  throw error
}
process.exit(0)
