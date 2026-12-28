// Pilote JackIn face à un vrai Bureau à distance : voir `windows-rdp.ps1`.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { setTimeout as sleep } from "node:timers/promises"
import { openedWindow } from "./windows-page.mjs"

/** Mémoire de JackIn et de WebView2 avec un bureau en plein écran, en Mo : voir docs/PLAN.md. */
const MEMORY_LIMIT = 700
const password = process.env.RDP_PASSWORD

const page = await openedWindow()
page.on("pageerror", (e) => console.log("erreur de page :", e.message))
const shot = (name) => page.screenshot({ path: `windows-e2e/rdp-${name}.png` })
/** Ce que la fenêtre ouverte dans le bureau distant a reçu. */
const received = () => {
  const path = "C:\\essai\\bureau.txt"
  return existsSync(path) ? readFileSync(path, "utf8") : ""
}
async function until(what, seconds, test) {
  for (let i = 0; i < seconds * 4; i++) {
    if (await test()) return
    await sleep(250)
  }
  assert.fail(`${what} : toujours pas après ${seconds} s. Reçu :\n${received()}`)
}
const button = (name) => page.getByRole("button", { name, exact: true })
const status = page.getByRole("contentinfo")
async function giveSecret(secret, remember) {
  const field = page.getByLabel(/^Mot de passe de/)
  await field.fill(secret)
  if (remember) await page.getByRole("checkbox", { name: "Retenir" }).click()
  await button("Valider").click()
}
async function newDesktop(
  user,
  { nla = true, program = "", clipboard = true } = {},
) {
  await page.keyboard.press("Control+Shift+T")
  await page.getByRole("radio", { name: "Bureau à distance" }).click()
  await page.getByLabel("Serveur").fill("127.0.0.1")
  await page.getByLabel("Utilisateur").fill(user)
  await page.getByLabel("Programme de démarrage").fill(program)
  if (!nla) await page.getByRole("checkbox", { name: /NLA/ }).click()
  if (!clipboard) await page.getByRole("checkbox", { name: /presse-papiers/ }).click()
  await button("Se connecter").click()
}

try {
  await page.waitForFunction(() => window.__TAURI_INTERNALS__ && document.querySelector("#root > *"))
  // L'écran de la machine de CI ne fait que 1024×768.
  await page.setViewportSize({ width: 1920, height: 1080 })
  // Compte les images dessinées, et celles que Rust a laissées dans la mémoire partagée.
  await page.evaluate(() => {
    window.drawn = { all: 0, shared: 0 }
    const { putImageData } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.putImageData = function (image, ...rest) {
      if (this.canvas.isConnected) {
        window.drawn.all++
        if (image.data.buffer.byteLength > image.data.byteLength + 12) window.drawn.shared++
      }
      return putImageData.call(this, image, ...rest)
    }
  })
  const drawn = () => page.evaluate(() => ({ ...window.drawn }))

  // Le mauvais mot de passe se redemande, le bon ouvre le bureau.
  await newDesktop("essai1")
  await giveSecret("faux", true)
  await page.getByText("Premier contact avec ce serveur").waitFor()
  await sleep(300)
  await shot("1-certificat")
  await button("Faire confiance et continuer").click()
  await page.getByText("Ce n'est pas le bon").waitFor()
  await giveSecret(password, true)
  await button("Déconnecter").waitFor()
  await sleep(5000)
  await shot("2-ouverture")
  await until("bureau ouvert", 120, () => received().includes("ouverte"))
  assert.equal(await button("Reconnecter").count(), 0, "la session s'est fermée")
  await sleep(2000)
  await shot("2-bureau")

  const screen = page.getByTestId("screen")
  await screen.click({ position: { x: 300, y: 400 } })
  await until("clic", 10, () => /clic Left (299|300|301) (399|400|401)/.test(received()))
  // Playwright donne la touche physique : Q est le « a » d'un clavier français, AltGr+0 l'arobase.
  for (const key of ["KeyQ", "KeyW", "Digit2", "Semicolon", "AltRight+Digit0"])
    await page.keyboard.press(key)
  const typed = () => [...received().matchAll(/touche (.)/g)].map((m) => m[1]).join("")
  await until("frappe en AZERTY", 10, () => typed() === "azém@")
  await page.mouse.wheel(0, -120)
  await until("molette", 10, () => /molette \d/.test(received()))

  // Copié sur ce PC, collé là-bas ; puis l'inverse. L'écran reprend le clavier entre les deux.
  const invoke = (command, args) =>
    page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [command, args])
  await page.getByPlaceholder("Rechercher").click()
  await invoke("write_clipboard", { text: "copié ici €" })
  await screen.click({ position: { x: 300, y: 400 } })
  await until("collage là-bas", 15, async () => {
    await page.keyboard.press("Control+KeyV")
    await sleep(500)
    return received().includes("colle copié ici €")
  })
  await page.keyboard.press("Control+KeyC")
  await until(
    "copie depuis là-bas",
    15,
    async () => (await invoke("read_clipboard")) === "copié là-bas €",
  )

  writeFileSync("C:\\essai\\anime", "")
  await sleep(1500)
  const before = await drawn()
  await sleep(8000)
  const after = await drawn()
  const rate = (after.all - before.all) / 8
  const { appBytes, totalBytes } = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("measure"),
  )
  const [app, total] = [appBytes, totalBytes].map((bytes) => Math.round(bytes / 2 ** 20))
  await shot("3-animation")
  rmSync("C:\\essai\\anime")
  console.log(`${rate.toFixed(0)} images/s, ${app} Mo pour JackIn, ${total} Mo avec WebView2`)
  assert.ok(after.shared > before.shared, "les images ne passent pas par la mémoire partagée")
  assert.ok(rate > 10, `affichage trop lent : ${rate} images/s`)
  assert.ok(total < MEMORY_LIMIT, `mémoire : ${total} Mo`)

  // Le même compte une seconde fois : mot de passe et certificat sont retenus, et Windows y
  // déplace la session. La première dit pourquoi, sans la reprendre à son tour.
  const seen = received().length
  await page.keyboard.press("Control+Shift+D")
  await until("taille de la moitié de l'écran", 60, () => {
    const [, width] = received().slice(seen).match(/taille (\d+)/) ?? []
    return width && Number(width) < 1000
  })
  await sleep(1500)
  await shot("4-deux-volets")
  await page.getByLabel("Écran de 127.0.0.1").first().click()
  await status.getByText("Session reprise depuis un autre poste").waitFor()
  await button("Fermer").click()
  await button("Déconnecter").waitFor()

  // Fermer sa session Windows n'est pas une coupure : JackIn ne la rouvre pas.
  const sessions = execFileSync("qwinsta").toString()
  const [, id] = sessions.match(/essai1\s+(\d+)/) ?? []
  assert.ok(id, sessions)
  execFileSync("logoff", [id])
  await button("Reconnecter").waitFor({ timeout: 60_000 })
  await shot("5-terminee")
  assert.equal(await button("Arrêter").count(), 0, "une reconnexion est prévue")
  await button("Fermer").click()

  // Sans NLA, avec un programme : Windows Server l'ignore sans le rôle Hôte de session, mais la
  // session s'ouvre. `.\` désigne un compte du serveur.
  rmSync("C:\\essai\\bureau.txt")
  await newDesktop(".\\essai1", {
    nla: false,
    program: "notepad.exe",
    clipboard: false,
  })
  await giveSecret(password, false)
  await button("Déconnecter").waitFor({ timeout: 60_000 })
  await sleep(8000)
  await shot("6-sans-nla")
  await button("Déconnecter").click()

  const { sessions: saved } = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("read_library"),
  )
  assert.deepEqual(
    saved.map((s) => [s.user, s.port, s.rdp]),
    [
      ["essai1", 3389, { nla: true, program: "", clipboard: true }],
      [".\\essai1", 3389, { nla: false, program: "notepad.exe", clipboard: false }],
    ],
  )
} catch (error) {
  await shot("erreur").catch(() => {})
  console.error(error)
  process.exit(1)
}
console.log("Bureau à distance : scénario réussi")
process.exit(0)
