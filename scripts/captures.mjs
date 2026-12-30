// Refait les captures du README, avec des serveurs fictifs : npm run build, puis node scripts/captures.mjs
// Des noms de captures en arguments ne refont que celles-là.
import { chromium } from "@playwright/test"
import { preview } from "vite"

const FOLDERS = [
  [["Boutique en ligne"], "store"],
  [["Boutique en ligne", "Production"], "rocket"],
  [["Boutique en ligne", "Recette"], "flask"],
  [["Interne"], "building"],
].map(([path, icon]) => ({ path, icon }))
const [SHOP, PRODUCTION, STAGING, INTERNAL] = FOLDERS.map(({ path }) => path)
const KEY = "C:\\Users\\camille\\.ssh\\id_ed25519"
const SESSIONS = [
  ["Base clients", "database", "clients.boutique.example", PRODUCTION],
  ["Paiement", "shield", "paiement.boutique.example", PRODUCTION],
  ["Site vitrine", "globe", "web.boutique.example", PRODUCTION],
  ["Catalogue", "package", "catalogue.boutique.example", STAGING],
  ["Préproduction", "flask", "recette.boutique.example", STAGING],
  ["Messagerie", "mail", "mail.interne.example", INTERNAL],
  ["Sauvegardes", "archive", "sauvegardes.interne.example", INTERNAL],
  ["Supervision", "activity", "supervision.interne.example", INTERNAL],
].map(([name, icon, host, folder], index) => ({
  id: `s${index}`,
  name,
  icon,
  host,
  folder,
  port: 22,
  user: "camille",
  auth: index < 6 ? { kind: "key", path: KEY } : { kind: "password" },
  jumps: [],
}))
const KEYS = [
  ["id_ed25519", "openssh", true, "Ed25519", "q7Vd2mXbT0sYpL4cRz8uKf1WnJ6hGa3eEoB5iNtUv9M", "camille@pc-bureau"],
  ["prestataire", "openssh", false, "Ed25519", "Zk3tHw9PfC1xLr6QyMv0DjSg8NbUa5oIe2VhXpKs7Rc", "accès prestataire"],
  ["ancien-serveur.ppk", "putty", true, "RSA 4096", "mB8rNc4JxWq1TzYe6Lh0VdPu3GkSf7oAi5CvRt2XnEj", "ancien poste"],
].map(([name, format, locked, algorithm, print, comment]) => ({
  path: `C:\\Users\\camille\\.ssh\\${name}`,
  name,
  format,
  locked,
  public: { algorithm, fingerprint: `SHA256:${print}`, comment, line: "" },
}))

const [G, B, C, Y, D, X] = [32, 34, 36, 33, 90, 1].map((n) => `\x1b[${n}m`)
const R = "\x1b[0m"
const prompt = (host) => `${X}${G}camille@${host}${R}:${X}${B}~/boutique${R}$ `
const ok = (text, time) => ` ${G}✔${R} ${text.padEnd(39)}${D}${time}${R}\r\n`
const state = (name, text, since, color = G) =>
  `${name.padEnd(15)}${color}● ${text.padEnd(12)}${R}${since}\r\n`
const PUBLISHED = [
  `${prompt("web")}./publier.sh\r\n${X}Mise en ligne de la boutique${R}\r\n`,
  ok("Sauvegarde de la version actuelle", "4 s"),
  ok("Copie des nouvelles pages", "11 s"),
  ok("Vérification du panier et du paiement", "23 s"),
  ok("Bascule des visiteurs", "2 s"),
  `\r\n${X}${G}En ligne${R} sur ${C}https://boutique.example${R}\r\n\r\n`,
  `${prompt("web")}./etat.sh\r\n${D}${"SERVICE".padEnd(15)}${"ÉTAT".padEnd(14)}DEPUIS${R}\r\n`,
  state("Site", "en marche", "2 min"),
  state("Panier", "en marche", "41 jours"),
  state("Paiement", "en marche", "41 jours"),
  state("Recherche", "démarre", "5 s", Y),
  `\r\n${prompt("web")}`,
].join("")

/** Comme dans src/lib/sessions.ts. */
const folderKey = (path) =>
  path.reduce((parent, name) => JSON.stringify([parent, name]), "")

/** Remplace Rust : seules les commandes sont simulées. */
function fakeBackend({ data, expanded }) {
  localStorage.setItem("jackin.folders", JSON.stringify(expanded))
  const callbacks = []
  const answers = {
    read_library: { folders: data.folders, sessions: data.sessions },
    list_keys: {
      folder: "C:\\Users\\camille\\.ssh",
      keys: data.keys,
      agent: [data.keys[0].public.fingerprint],
      comment: "camille@pc-bureau",
    },
    default_key: data.keys[0].path,
    is_portable: false,
    "plugin:window|is_maximized": false,
    open_link: 3000,
  }
  window.started = 0
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" } },
    invoke: async (command, args) => {
      if (command === "start_session") {
        window.emit = (event) => args.events.onmessage(event)
        window.output = (text) =>
          args.output.onmessage(new TextEncoder().encode(text).buffer)
        window.started++
      }
      if (command === "plugin:event|listen")
        window.fire = {
          ...window.fire,
          [args.event]: (payload) => callbacks[args.handler]({ payload }),
        }
      return answers[command] ?? null
    },
    transformCallback: (handler) => callbacks.push(handler) - 1,
    unregisterCallback: () => {},
    convertFileSrc: (path, protocol) => `http://${protocol}.localhost/${path}`,
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} }
}

async function open(page, name) {
  const before = await page.evaluate(() => window.started)
  await page.keyboard.press("Control+k")
  await page.getByLabel("Session ou action").fill(name)
  await page.keyboard.press("Enter")
  await page.waitForFunction((n) => window.started > n, before)
}
const write = (page, text) => page.evaluate((t) => window.output(t), text)

async function connect(page, name, disks = [["/", 45]]) {
  await open(page, name)
  const { host } = SESSIONS.find((session) => session.name === name)
  await page.evaluate(
    ([host, disks]) => {
      const go = 1024 ** 3
      window.emit({ type: "connected" })
      for (let i = 0; i < 60; i++)
        window.emit({
          type: "reading",
          host,
          os: "Debian GNU/Linux 13 (trixie)",
          cores: 8,
          cpu: 0.36 + 0.13 * Math.sin(i / 5) + 0.05 * Math.sin(i / 2),
          load: [2.41, 2.18, 1.96],
          memory: { total: 15.6 * go, used: 9.4 * go, swapTotal: 0, swapUsed: 0 },
          network: { interface: "eth0", down: 2_480_000, up: 614_000 },
          uptime: 86_400 * 41 + 3_600 * 6 + i * 2,
          disks: disks.map(([mount, percent]) => ({
            mount,
            total: 100 * go,
            used: percent * go,
            percent,
          })),
        })
    },
    [host.split(".")[0], disks],
  )
}

const BAR = 36
/** Sauf mention contraire, la barre de titre est hors du cadre. */
const CAPTURES = {
  apercu: {
    size: [1200, 796],
    clip: { x: 0, y: 0, width: 1200, height: 796 },
    run: async (page) => {
      await connect(page, "Base clients")
      await connect(page, "Sauvegardes")
      await connect(page, "Site vitrine", [["/", 45], ["/data", 62]])
      await write(page, PUBLISHED)
    },
  },
  connexion: {
    size: [1000, 680],
    run: async (page) => {
      await page.getByLabel("Serveur").fill("statistiques.boutique.example")
      await page.getByLabel("Utilisateur").fill("camille")
      await page.getByRole("combobox", { name: "Icône", exact: true }).click()
      await page.getByRole("gridcell", { name: "Statistiques" }).click()
      await page.getByLabel("Nom", { exact: true }).fill("Statistiques")
      await page.getByLabel("Dossier", { exact: true }).fill("Interne")
      await page.keyboard.press("Escape")
      await page.evaluate(() => document.activeElement.blur())
    },
  },
  rangement: {
    size: [1000, 640],
    run: async (page) => {
      await page.getByRole("button", { name: "Nouveau dossier" }).click()
      const dialog = page.getByRole("dialog")
      await dialog.getByLabel("Nom", { exact: true }).fill("Client Martin")
      await dialog.getByRole("combobox", { name: "Icône", exact: true }).click()
    },
  },
  palette: {
    size: [1000, 640],
    run: async (page) => {
      await connect(page, "Base clients")
      await connect(page, "Site vitrine")
      await write(page, prompt("web"))
      await page.keyboard.press("Control+k")
      await page.getByLabel("Session ou action").fill("boutique")
    },
  },
  moniteur: {
    size: [1200, 640],
    clip: { x: 256, y: 325, width: 944, height: 279 },
    run: async (page) => {
      await connect(page, "Site vitrine", [["/", 45], ["/data", 92]])
      // Le bas du terminal seulement est dans le cadre.
      const monitor = page.getByRole("region", { name: "Moniteur" })
      await write(page, `\x1b[16;1H${prompt("web")}`)
      await monitor.getByRole("group", { name: "Processeur" }).hover()
    },
  },
  cles: {
    size: [1000, 480],
    expanded: [SHOP, PRODUCTION],
    run: (page) => page.getByRole("button", { name: "Clés SSH" }).click(),
  },
  lien: {
    size: [1000, 480],
    expanded: [SHOP, STAGING],
    run: async (page) => {
      await connect(page, "Préproduction")
      await write(
        page,
        `${prompt("recette")}./apercu.sh\r\n${G}✔${R} Nouvelle page d'accueil prête à relire\r\n\r\n  Aperçu : ${C}http://localhost:3000/${R}\r\n`,
      )
      const line = page.locator(".xterm-rows > div").nth(3)
      await line.getByText("localhost").first().waitFor()
      const { x, y, height } = await page.locator(".xterm-screen").boundingBox()
      const rows = await page.locator(".xterm-rows > div").count()
      const at = [x + 150, y + (height / rows) * 3.5]
      await page.mouse.move(...at)
      await page.keyboard.down("Control")
      await page.mouse.click(...at)
      await page.keyboard.up("Control")
      await page.mouse.move(at[0] + 4, at[1])
    },
  },
  agent: {
    size: [1000, 480],
    run: async (page) => {
      await connect(page, "Site vitrine", [["/", 45], ["/data", 62]])
      await write(page, PUBLISHED)
      await page.evaluate(() =>
        window.fire["agent-order"]({
          id: 1,
          server: "Site vitrine",
          address: "camille@web.boutique.example:22",
          command: "journalctl -u recherche --since '10 min ago' | tail -50",
          agent: "claude-code",
          seconds: 60,
        }),
      )
      const accept = page.getByRole("button", { name: "Exécuter" })
      await accept.and(page.locator(":enabled")).waitFor()
    },
  },
  confiance: {
    size: [1000, 480],
    run: async (page) => {
      await open(page, "Paiement")
      await page.evaluate(() =>
        window.emit({
          type: "hostKey",
          id: 1,
          host: "paiement.boutique.example",
          port: 22,
          algorithm: "ssh-ed25519",
          fingerprint: "SHA256:6xJm0Jc3sF2yN5b0cQ0i1n8u7o4p3l2k1j0h9g8f7e6",
          knownWithOtherType: false,
        }),
      )
      const accept = page.getByRole("button", { name: "Faire confiance" })
      await accept.waitFor()
      await page.waitForTimeout(300)
      await page.evaluate(() => document.activeElement.blur())
    },
  },
}

const server = await preview({ preview: { port: 4180, strictPort: true } })
const browser = await chromium.launch({ channel: "chrome" })
try {
  for (const [name, { size, clip, expanded, run }] of Object.entries(CAPTURES)) {
    if (process.argv.length > 2 && !process.argv.includes(name)) continue
    const [width, height] = size
    const page = await browser.newPage({
      deviceScaleFactor: 2,
      locale: "fr",
      reducedMotion: "reduce",
      viewport: { width, height: clip ? height : height + BAR },
    })
    page.setDefaultTimeout(5000)
    await page.addInitScript(fakeBackend, {
      data: { folders: FOLDERS, sessions: SESSIONS, keys: KEYS },
      expanded: (expanded ?? FOLDERS.map(({ path }) => path)).map(folderKey),
    })
    await page.route("http://input.localhost/*", (route) => route.fulfill())
    await page.goto("http://localhost:4180")
    await page.getByRole("button", { name: "Boutique en ligne", exact: true }).waitFor()
    await run(page)
    await page.waitForTimeout(500)
    await page.screenshot({
      caret: "hide",
      clip: clip ?? { x: 0, y: BAR, width, height },
      path: `docs/captures/${name}.png`,
    })
    await page.close()
    console.log(name)
  }
} finally {
  await browser.close()
  await server.close()
}
