import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { expect } from "@playwright/test"
import { closedWindow, openedWindow } from "./windows-page.mjs"

/** Au-delà, la version est refusée. Valeurs et mesures de départ dans docs/PLAN.md. */
const BUDGET = {
  /** WebView2 lu pour la première fois : dépend surtout du disque. N'arrête qu'un vrai blocage. */
  firstStartupMs: 45_000,
  /** Meilleure des relances. */
  startupMs: 3_000,
  appMb: 60,
  totalMb: 450,
  /** Pendant l'affichage de 500 Mo. */
  reactionMs: 2_000,
  interruptMs: 5_000,
}

let page = await openedWindow()
const shot = (name) => page.screenshot({ path: `windows-e2e/${name}.png` })
const screen = async () =>
  (await page.locator(".xterm-rows").innerText()).replaceAll("\u00a0", " ")

async function waitForScreen(expected, matches) {
  for (let i = 0; i < 60; i++) {
    if (matches(await screen())) return
    await sleep(500)
  }
  throw new Error(`« ${expected} » absent de :\n${await screen()}`)
}
const waitForText = (text) => waitForScreen(text, (shown) => shown.includes(text))
const waitForPrompt = () =>
  waitForScreen("invite >", (shown) => shown.trimEnd().endsWith(">"))
async function run(command) {
  await page.keyboard.type(command)
  await page.keyboard.press("Enter")
}

async function measured() {
  const { startupMs, appBytes, totalBytes } = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("measure"),
  )
  const mb = (bytes) => Math.round(bytes / 1024 / 1024)
  return { startupMs, appMb: mb(appBytes), totalMb: mb(totalBytes) }
}
/** Milieu d'un élément, ou une autre hauteur de 0 à 1, en coordonnées de l'écran. */
async function center(locator, at = 0.5) {
  const { x, y, width, height } = await locator.boundingBox()
  const [left, top] = await page.evaluate(() => [window.screenX, window.screenY])
  return `${Math.round(left + x + width / 2)} ${Math.round(top + y + height * at)}`
}
/** Ce que Rust sait de la fenêtre. */
const inWindow = (question) =>
  page.evaluate(
    (command) => window.__TAURI_INTERNALS__.invoke(command, { label: "main" }),
    `plugin:window|${question}`,
  )
async function openAbout() {
  await page.getByRole("button", { name: "Réglages" }).click()
  await page.getByRole("tab", { name: "À propos" }).click()
}
/** Fait un vrai geste et retourne la réponse de windows-hand.ps1. */
async function openHand() {
  const { stdin, stdout } = spawn("pwsh", ["-NoProfile", "-File", "scripts/windows-hand.ps1"], {
    stdio: ["pipe", "pipe", "inherit"],
  })
  const answers = createInterface({ input: stdout })[Symbol.asyncIterator]()
  const gesture = async (line) => {
    stdin.write(`${line}\n`)
    return Number((await answers.next()).value)
  }
  await gesture("prêt ?")
  return gesture
}
/** Se présente comme un agent MCP, et rend de quoi appeler ses outils. */
async function openAgent({ url, token }) {
  let session
  const post = async (message) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(session && { "Mcp-Session-Id": session }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    })
    assert.ok(response.ok, `l'accès des agents répond ${response.status}`)
    session ??= response.headers.get("mcp-session-id")
    const events = (await response.text()).matchAll(/^data: *(\{.*)$/gm)
    const answers = [...events].map(([, data]) => JSON.parse(data))
    return answers.find((answer) => answer.id === message.id)?.result
  }
  const clientInfo = { name: "ci", version: "1" }
  const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo }
  await post({ id: 0, method: "initialize", params })
  await post({ method: "notifications/initialized" })
  let id = 0
  return (name, args = {}) =>
    post({ id: ++id, method: "tools/call", params: { name, arguments: args } })
}
const exceeded = []
function compare(measures) {
  for (const [name, value] of Object.entries(measures)) {
    console.log(`${name} : ${value} (budget ${BUDGET[name]})`)
    if (!(value <= BUDGET[name])) exceeded.push(name)
  }
}

try {
  await page.getByLabel("Serveur").fill(`${process.env.USERNAME}@127.0.0.1`)
  const key = page.getByLabel("Clé privée", { exact: true })
  // Remplie un instant après l'ouverture du formulaire.
  await expect(key).toHaveValue(/id_ed25519$/)
  await page.getByLabel("Nom").fill("ce PC")
  await shot("1-formulaire")
  // Le test ne retient que l'empreinte : la passphrase sera redemandée.
  await page.getByRole("button", { name: "Tester" }).click()
  await page.getByRole("button", { name: "Faire confiance" }).click()
  await page.getByLabel(/Passphrase/).fill("sesame")
  await page.getByRole("button", { name: "Valider" }).click()
  await page.getByText("Connexion réussie").waitFor()
  await shot("1-test")
  const { sessions } = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("read_library"),
  )
  assert.deepEqual(sessions, [], "le test a enregistré la session")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.getByLabel(/Passphrase/).fill("sesame")
  await page.getByRole("checkbox", { name: "Retenir" }).click()
  await page.getByRole("button", { name: "Valider" }).click()
  await page.getByRole("img", { name: "Connectée" }).first().waitFor()

  await page.locator(".xterm-screen").click()
  await waitForPrompt()
  await run("cmd /c set /a 1300+37")
  await waitForText("1337")
  // Windows n'a pas de /proc : la barre doit mesurer ou disparaître, jamais rester en attente.
  await page.getByText("Mesures en attente…").waitFor({ state: "hidden" })
  const bar = page.getByRole("region", { name: "Moniteur" })
  if (await bar.isVisible())
    assert.notEqual(await bar.getByRole("group", { name: "Hôte" }).innerText(), "")
  console.log("Moniteur :", (await bar.isVisible()) ? await bar.innerText() : "absent")
  await shot("2-terminal")
  const { startupMs: firstStartupMs, ...memory } = await measured()
  compare({ firstStartupMs, ...memory })

  // La barre de titre est dessinée par la page, mais Windows doit y reconnaître la sienne.
  const hand = await openHand()
  assert.equal(await inWindow("is_decorated"), false, "la barre de titre de Windows est revenue")
  const [grow, shrink] = ["Agrandir", "Restaurer"].map((l) => page.getByLabel(`${l} la fenêtre`))
  const zones = { Réduire: 8, Agrandir: 9, Fermer: 20 } // HTMINBUTTON, HTMAXBUTTON, HTCLOSE
  for (const [label, zone] of Object.entries(zones)) {
    const spot = await center(page.getByLabel(`${label} la fenêtre`))
    assert.equal(await hand(`zone ${spot}`), zone, `Windows ne voit pas « ${label} »`)
  }
  await hand(`survole ${await center(grow)}`)
  await page.locator("[data-hovered]").and(grow).waitFor()
  await sleep(1500) // Le temps que Windows 11 propose ses dispositions.
  await hand("photo windows-e2e/barre-de-titre.png")
  await hand(`clic ${await center(grow)}`)
  await shrink.waitFor()
  assert.equal(await inWindow("is_maximized"), true)
  await hand("photo windows-e2e/barre-de-titre-agrandie.png")
  // Un dialogue bloque la page, jamais la fenêtre.
  await openAbout()
  await page.locator("dl").waitFor()
  await hand(`clic ${await center(shrink)}`)
  await grow.waitFor()
  assert.ok(await page.locator("dl").isVisible(), "le bouton a fermé le dialogue")
  await page.keyboard.press("Escape")
  await page.locator("dl").waitFor({ state: "hidden" })
  await page.locator(".xterm-screen").click()

  const before = await inWindow("outer_position")
  const grip = await center(page.getByRole("banner").getByText("JackIn"))
  const [x, y] = grip.split(" ").map(Number)
  await hand(`glisse ${grip} ${x + 40} ${y + 24}`)
  const after = await inWindow("outer_position")
  const missed = Math.hypot(after.x - before.x - 40, after.y - before.y - 24)
  assert.ok(missed < 6, `la fenêtre n'a pas suivi la souris, à ${missed} pixels près`)
  for (const shown of [shrink, grow]) {
    await sleep(1000) // Sinon, Windows y verrait la suite du geste précédent.
    const title = await center(page.getByRole("banner").getByText("JackIn"))
    await hand(`clic ${title}`)
    await hand(`clic ${title}`)
    await shown.waitFor()
  }
  // Le vrai clavier est resté au terminal.
  const prompts = (shown) => shown.split(/^\S+ .*>/m).length
  const known = prompts(await screen())
  await hand("ctrl+c")
  await waitForScreen("invite après Ctrl+C", (shown) => prompts(shown) > known)

  // 500 Mo : l'interface doit rester utilisable et Ctrl+C répondre. Le port de pilotage se bloque
  // pendant un tel flot, pas l'application : de vraies entrées, et des mesures prises dans la page.
  const add = await center(page.getByRole("button", { name: "Nouvelle session" }))
  const tab = await center(page.locator("button[aria-current]"))
  await page.evaluate(() => {
    window.seen = {}
    const look = () => {
      const { seen } = window
      const form = document.querySelector("form")
      const shown = document.querySelector(".xterm-rows").textContent.trimEnd()
      if (form) seen.form ??= Date.now()
      else if (seen.form) seen.back ??= Date.now()
      if (seen.back && shown.endsWith(">")) seen.prompt ??= Date.now()
      if (!seen.prompt) requestAnimationFrame(look)
    }
    look()
  })
  await run("type gros.txt")
  await sleep(10_000)
  const left = await hand(`clic ${add}`)
  await sleep(3000)
  const returned = await hand(`clic ${tab}`)
  await sleep(3000)
  const interrupted = await hand("ctrl+c")
  await waitForPrompt()
  const seen = await page.evaluate(() => window.seen)
  assert.ok(seen.prompt > interrupted, "500 Mo affichés avant Ctrl+C : le test ne prouve rien")
  compare({
    reactionMs: Math.max(seen.form - left, seen.back - returned),
    interruptMs: seen.prompt - interrupted,
  })
  await openAbout()
  await page.locator("dd").first().waitFor()
  console.log(await page.locator("dl").innerText())
  await shot("3-mesures")
  await page.keyboard.press("Escape")
  await page.locator("dl").waitFor({ state: "hidden" })
  await page.locator(".xterm-screen").click()
  await run("cmd /c set /a 2600+74")
  await waitForText("2674")

  // Un agent se sert de la session, sans que personne ne valide.
  await page.getByRole("button", { name: "Réglages" }).click()
  await page.getByRole("tab", { name: "Agents" }).click()
  await page.getByRole("switch", { name: /agents/ }).click()
  await page.getByRole("button", { name: "Copier la configuration" }).waitFor()
  await shot("3-agents")
  await page.getByRole("button", { name: "Terminé" }).click()
  const agent = await openAgent(
    await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("set_agents", { enabled: true, renew: false }),
    ),
  )
  const [{ session: ours }] = (await agent("list_servers")).structuredContent.sessions
  const terminal = await agent("read_terminal", { session: ours })
  assert.match(terminal.content[0].text, /2674/)
  const command = "cmd /c set /a 4200+42"
  const ran = await agent("run_command", { session: ours, command })
  assert.match(ran.structuredContent.stdout, /4242/)
  // Tout ce qu'il a fait se retrouve dans l'historique.
  await page.getByRole("button", { name: "Réglages" }).click()
  await page.getByRole("tab", { name: "Agents" }).click()
  await page.getByRole("button", { name: "Voir l'historique" }).click()
  const history = page.getByRole("dialog", { name: "Historique des agents" })
  await expect(history.getByRole("listitem")).toHaveCount(3)
  await expect(history.getByRole("listitem").first()).toContainText(command)
  await expect(history.getByRole("listitem").first()).toContainText("Réussie")
  await shot("3-historique")
  await history.getByRole("button", { name: "Terminé" }).click()
  await page.locator(".xterm-screen").click()

  // La reconnexion garde l'affichage, même si OpenSSH pour Windows efface l'écran.
  await run("exit")
  await page.getByRole("button", { name: "Reconnecter" }).click()
  await page.getByRole("button", { name: "Déconnecter" }).waitFor()
  await waitForPrompt()
  await shot("4-reconnexion")
  await page.locator(".xterm-screen").hover()
  for (let i = 0; i < 60 && !(await screen()).includes("2674"); i++) {
    await page.mouse.wheel(0, -200)
    await sleep(100)
  }
  assert.match(await screen(), /2674/, "affichage perdu à la reconnexion")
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
  assert.deepEqual(report, { added: 2, known: 0, skipped: {} })

  // L'import a gardé une copie de ce qui le précédait. Restaurer se défait aussi.
  const invoke = (command, args) =>
    page.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [command, args])
  const count = async () => (await invoke("read_library")).sessions.length
  const [beforeImport] = await invoke("list_backups")
  assert.deepEqual([beforeImport.reason, beforeImport.sessions, await count()], ["precaution", 1, 3])
  await invoke("restore_backup", { id: beforeImport.id })
  assert.equal(await count(), 1)
  await invoke("restore_backup", { id: (await invoke("list_backups"))[0].id })
  assert.equal(await count(), 3)

  // Après rechargement : sessions relues du disque, passphrase reprise du coffre.
  await page.reload()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const prod = saved.getByRole("button", { name: "Prod", exact: true })
  const here = saved.getByRole("button", { name: /^ce PC/ })
  await prod.click()
  await saved.getByRole("button", { name: "Données", exact: true }).click()
  await saved.getByRole("button", { name: /^web/ }).waitFor()

  // Glissée par une vraie souris, la session passe au-dessus du dossier.
  await sleep(500) // Fin du dépliage : les lignes ne bougent plus.
  await hand(`glisse ${await center(here)} ${await center(prod, 0.1)}`)
  const isAbove = async () => (await here.boundingBox()).y < (await prod.boundingBox()).y
  for (let i = 0; i < 20 && !(await isAbove()); i++) await sleep(100)
  assert.ok(await isAbove(), "la session n'a pas changé de place")
  await here.click()
  await page.getByRole("img", { name: "Connectée" }).first().waitFor()
  await waitForText(">")
  await shot("5-sessions")

  // Une clé créée ici, déposée sur le serveur, puis ouverte par l'agent de Windows.
  await page.getByRole("button", { name: "Clés SSH" }).click()
  const row = (name) => page.getByRole("listitem", { name, exact: true })
  await row("id_ed25519").getByText("Protégée").waitFor()
  await page.getByRole("button", { name: "Nouvelle clé" }).click()
  await page.getByLabel("Passphrase", { exact: true }).fill("premiere")
  await page.getByLabel("Confirmation").fill("premiere")
  await page.getByRole("button", { name: "Créer la clé" }).click()
  const created = row("id_ed25519_2")
  await created.getByRole("button", { name: "Installer" }).click()
  const session = page.getByLabel("Session", { exact: true })
  const option = session.locator("option", { hasText: "ce PC" })
  await session.selectOption(await option.getAttribute("value"))
  await page.getByRole("button", { name: "Installer", exact: true }).click()
  await page.getByLabel(/^Passphrase de .*id_ed25519_2$/).fill("premiere")
  await page.getByRole("button", { name: "Valider" }).click()
  await page.getByText("id_ed25519_2 installée et vérifiée sur ce PC").waitFor()

  const menu = async (action) => {
    await created.getByRole("button", { name: /^Autres actions/ }).click()
    await page.getByRole("menuitem", { name: action }).click()
  }
  await menu("Changer la passphrase")
  await page.getByLabel("Passphrase actuelle").fill("premiere")
  await page.getByLabel("Nouvelle passphrase").fill("seconde")
  await page.getByLabel("Confirmation").fill("seconde")
  await page.getByRole("button", { name: "Enregistrer" }).click()
  await page.getByText("Passphrase de id_ed25519_2 enregistrée").waitFor()
  const file2 = `${process.env.USERPROFILE}\\.ssh\\id_ed25519_2`
  const read = execFileSync("ssh-keygen", ["-y", "-P", "seconde", "-f", file2])
  assert.match(read.toString(), /^ssh-ed25519 /)

  await menu("Charger dans l'agent")
  await page.getByLabel(/^Passphrase de .*id_ed25519_2$/).fill("seconde")
  await page.getByRole("button", { name: "Valider" }).click()
  await created.getByText("Dans l'agent").waitFor()

  const start = Date.now()
  await page.getByRole("button", { name: "Nouvelle clé" }).click()
  await page.getByRole("radio", { name: "RSA 4096" }).click()
  await page.getByRole("button", { name: "Créer la clé" }).click()
  await row("id_rsa").getByText("Sans passphrase").waitFor()
  console.log(`Clé RSA 4096 créée en ${Date.now() - start} ms`)
  await shot("6-cles")

  await page.getByRole("button", { name: "Modifier ce PC" }).click()
  await page.getByRole("radio", { name: "Agent SSH" }).click()
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.getByRole("img", { name: "Connectée" }).nth(1).waitFor()
  await shot("7-agent")

  // De vraies touches : WebView2 pourrait garder ces raccourcis pour lui.
  await page.locator(".xterm-screen:visible").click()
  const opened = page.getByRole("region", { name: "Sessions ouvertes" }).getByRole("listitem")
  const isShown = (index) => opened.nth(index).locator("[aria-current]").waitFor()
  await isShown(1)
  await hand("ctrl+tab")
  await isShown(0)
  await hand("ctrl+maj+tab")
  await isShown(1)
  await hand("ctrl+1")
  await isShown(0)
  await hand("ctrl+k")
  const palette = page.getByLabel("Session ou action")
  await palette.waitFor()
  await shot("8-palette")
  await palette.fill("cles")
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Nouvelle clé" }).waitFor()
  await hand("ctrl+maj+b")
  await page.getByRole("navigation").waitFor({ state: "hidden" })
  await hand("ctrl+maj+b")
  await hand("ctrl+maj+t")
  await page.getByLabel("Serveur").waitFor()
  await hand("ctrl+2")
  await isShown(1)
  await hand("ctrl+maj+w")
  await opened.nth(1).waitFor({ state: "detached" })
  await isShown(0)

  // Relancé, JackIn ramène sa fenêtre au lieu d'en ouvrir une autre.
  const program = `${process.env.LOCALAPPDATA}\\JackIn\\jackin.exe`
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("press_window_button", { button: "minimize" }),
  )
  for (let i = 0; i < 20 && !(await inWindow("is_minimized")); i++) await sleep(100)
  assert.ok(await inWindow("is_minimized"), "la fenêtre ne s'est pas réduite")
  const second = spawn(program, { stdio: "ignore" })
  const stopped = once(second, "exit").then(() => true)
  assert.ok(await Promise.race([stopped, sleep(15_000, false)]), "un second JackIn est resté ouvert")
  for (let i = 0; i < 20 && (await inWindow("is_minimized")); i++) await sleep(100)
  assert.equal(await inWindow("is_minimized"), false, "la fenêtre n'est pas revenue")

  // Un ralentissement de JackIn touche toutes les relances, un à-coup de la machine rarement les trois.
  const startups = []
  for (let i = 0; i < 3; i++) {
    await closedWindow(page)
    spawn(program, { detached: true, stdio: "ignore" })
    page = await openedWindow()
    startups.push((await measured()).startupMs)
  }
  // La session laissée ouverte revient et se reconnecte d'elle-même.
  await page.getByRole("img", { name: "Connectée", exact: true }).first().waitFor()
  await waitForPrompt()
  await shot("9-relance")
  console.log(`Relances : ${startups.join(", ")} ms`)
  compare({ startupMs: Math.min(...startups) })

  assert.deepEqual(exceeded, [], "budget dépassé")
} catch (error) {
  await shot("echec").catch(() => {})
  throw error
}
process.exit(0)
