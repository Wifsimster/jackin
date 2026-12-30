import { expect, type Locator, type Page, test } from "@playwright/test"

type Call = { command: string; args: Record<string, unknown> }
declare global {
  interface Window {
    calls: Call[]
    clipboard: string
    output: (text: string) => void
    emit: (event: unknown) => void
    /** Peint un rectangle d'une couleur sur le Bureau à distance. */
    paint: (size: number[], area: number[], color: number[]) => void
    /** Un événement de Rust destiné à toute la fenêtre. */
    fire: (event: string, payload: unknown) => void
    maximized: boolean
    saved: {
      id: string
      name: string
      icon: string
      folder: string[]
      position?: number
      auth: unknown
    }[]
    folders: { path: string[]; icon: string; position?: number }[]
    keys: Record<string, unknown>[]
    agent: string[] | null
    finish: (error?: string) => void
    /** Pourquoi les sessions sont illisibles. */
    broken?: string
    /** Réponse de `open_link` si le tunnel échoue. */
    refusal?: string
  }
}

/** Remplace Rust : l'interface tourne telle quelle, seules les commandes sont simulées. */
async function fakeBackend(page: Page) {
  await page.addInitScript(() => {
    type FakeChannel = { onmessage: (message: unknown) => void }
    window.calls = []
    window.clipboard = ""
    window.saved = []
    window.folders = []
    window.keys = []
    window.agent = []
    const key = (name: string, more = {}) => ({
      path: `C:\\Users\\bob\\.ssh\\${name}`,
      name,
      format: "openssh",
      locked: true,
      public: {
        algorithm: "Ed25519",
        fingerprint: `SHA256:${name}-6xJm0Jc3sF2yN5b0cQ0i1n8u7o4p3l2k1j0h9g8`,
        comment: "bob@pc-bureau",
        line: `ssh-ed25519 AAAA${name} bob@pc-bureau`,
      },
      ...more,
    })
    const callbacks: ((message: unknown) => void)[] = []
    const listeners: Record<string, number> = {}
    window.fire = (event, payload) =>
      callbacks[listeners[event] ?? -1]?.({ payload })
    window.maximized = false
    const isInside = (path: string[], folder: string[]) =>
      folder.every((name, index) => path[index] === name)
    const move = (from: string[], to: string[]) => {
      const moved = (path: string[]) =>
        isInside(path, from) ? [...to, ...path.slice(from.length)] : path
      window.folders = window.folders.map((f) => ({
        ...f,
        path: moved(f.path),
      }))
      window.saved = window.saved.map((s) => ({
        ...s,
        folder: moved(s.folder),
      }))
    }
    /** Comme Rust : les dossiers cités par une session existent, une seule fois. */
    const complete = () => {
      const all = new Map(
        window.folders.map((f) => [JSON.stringify(f.path), f]),
      )
      const add = (path: string[]) => {
        const key = JSON.stringify(path)
        if (!all.has(key)) all.set(key, { path, icon: "" })
      }
      for (const path of [
        ...window.folders.map((f) => f.path),
        ...window.saved.map((s) => s.folder),
      ])
        path.forEach((_, index) => {
          add(path.slice(0, index + 1))
        })
      window.folders = [...all.values()]
    }
    const invoke = async (command: string, args: Record<string, unknown>) => {
      window.calls.push({ command, args })
      switch (command) {
        case "start_session":
          window.output = (text) =>
            (args.output as FakeChannel).onmessage(
              new TextEncoder().encode(text).buffer,
            )
          window.emit = (event) => (args.events as FakeChannel).onmessage(event)
          return null
        case "start_screen":
          window.paint = (size, [x, y, w, h], color) => {
            const tile = new Uint8Array(12 + w * h * 4)
            new Uint16Array(tile.buffer, 0, 6).set([...size, x, y, w, h])
            for (let i = 12; i < tile.length; i += 4) tile.set(color, i)
            ;(args.output as FakeChannel).onmessage(tile.buffer)
          }
          window.emit = (event) => (args.events as FakeChannel).onmessage(event)
          return null
        case "plugin:event|listen":
          listeners[String(args.event)] = Number(args.handler)
          return args.handler
        case "plugin:window|is_maximized":
          return window.maximized
        case "set_agents":
          if (!args.enabled) return null
          return {
            url: "http://127.0.0.1:47822/mcp",
            token: args.renew ? "neuf" : "secret",
          }
        case "list_backups":
          return [
            {
              id: "b2",
              at: Date.UTC(2026, 11, 26, 9, 5),
              reason: "precaution",
              sessions: 1,
            },
            {
              id: "b1",
              at: Date.UTC(2026, 11, 25, 8),
              reason: "daily",
              sessions: 12,
            },
          ]
        case "restore_backup":
          window.broken = undefined
          window.folders = []
          window.saved = [
            {
              id: "r1",
              name: "retrouvée",
              icon: "",
              folder: ["Prod"],
              host: "10.0.0.9",
              port: 22,
              user: "bob",
              auth: { kind: "agent" },
              jumps: [],
            } as (typeof window.saved)[number],
          ]
          return null
        case "export_library":
          return "D:\\connexions-jackin.toml"
        case "is_portable":
          return window.name === "portable"
        case "import_ssh_config":
          return { added: 2, known: 0, skipped: { "dépôt Git": 1 } }
        case "import_backup":
          return { added: 0, known: 3, skipped: {} }
        case "read_library":
          if (window.broken) throw window.broken
          complete()
          return structuredClone({
            folders: window.folders,
            sessions: window.saved,
          })
        case "save_folder": {
          const from = args.from as string[] | null
          const folder = args.folder as (typeof window.folders)[number]
          const same = (path: string[]) =>
            JSON.stringify(path) === JSON.stringify(folder.path)
          if (!(from && same(from)) && window.folders.some((f) => same(f.path)))
            throw `Le dossier « ${folder.path.at(-1)} » existe déjà à cet endroit`
          if (from) move(from, folder.path)
          window.folders = window.folders.filter((f) => !same(f.path))
          window.folders.push(folder)
          return null
        }
        case "move_item": {
          type Item = { session?: string; folder?: string[] }
          const item = args.item as Item
          const folder = args.folder as string[]
          const place = ({ session, folder }: Item, position?: number) => {
            for (const s of window.saved)
              if (s.id === session) s.position = position
            for (const f of window.folders)
              if (JSON.stringify(f.path) === JSON.stringify(folder))
                f.position = position
          }
          const name = item.folder?.at(-1)
          if (item.folder && name) {
            const to = [...folder, name]
            const known = window.folders.map((f) => JSON.stringify(f.path))
            const from = JSON.stringify(item.folder)
            if (from !== JSON.stringify(to)) {
              if (known.includes(JSON.stringify(to)))
                throw `Le dossier « ${name} » existe déjà à cet endroit`
              move(item.folder, to)
            }
            place({ folder: to })
          }
          for (const s of window.saved)
            if (s.id === item.session) s.folder = folder
          place({ session: item.session })
          for (const [index, i] of (args.order as Item[]).entries())
            place(i, index)
          return null
        }
        case "delete_folder": {
          const path = args.path as string[]
          window.folders = window.folders.filter(
            (f) => f.path.length !== path.length || !isInside(f.path, path),
          )
          if (args.keepContent) move(path, path.slice(0, -1))
          window.folders = window.folders.filter((f) => !isInside(f.path, path))
          window.saved = window.saved.filter((s) => !isInside(s.folder, path))
          return null
        }
        case "save_session": {
          const session = structuredClone(
            args.session,
          ) as (typeof window.saved)[number]
          session.id ||= `s${window.calls.length}`
          window.saved = [
            ...window.saved.filter((s) => s.id !== session.id),
            session,
          ]
          return session
        }
        case "delete_session":
          window.saved = window.saved.filter((s) => s.id !== args.id)
          return null
        case "pick_import":
          return "C:\\Users\\bob\\Documents\\MobaXterm.mxtsessions"
        case "import_sessions":
          window.saved.push(
            ...(
              [
                ["web10", ["Prod", "Web"], "root"],
                ["web2", ["Prod", "Web"], "root"],
                ["base de données", ["Prod"], ""],
                ["labo", ["Tests"], "bob"],
              ] as [string, string[], string][]
            ).map(([name, folder, user], index) => ({
              id: `m${index}`,
              name,
              icon: "",
              folder,
              host: `10.0.0.${index + 1}`,
              port: 22,
              user,
              auth: { kind: "password" },
              jumps: [],
            })),
          )
          return { added: 4, known: 1, skipped: { RDP: 2 } }
        case "list_keys":
          return {
            folder: "C:\\Users\\bob\\.ssh",
            keys: structuredClone(window.keys),
            agent: window.agent,
            comment: "bob@pc-bureau",
          }
        case "generate_key":
          if (window.keys.some((k) => k.name === args.name))
            throw `${args.name} existe déjà`
          window.keys.push(
            key(String(args.name), { locked: args.passphrase !== "" }),
          )
          return window.keys.at(-1)
        case "pick_key":
          return "D:\\Clés\\Démo prod.ppk"
        case "describe_key":
          return key("Démo prod.ppk", {
            path: args.path,
            format: "putty",
          })
        case "import_key":
          if (args.passphrase !== "123") throw "Passphrase incorrecte"
          window.keys.push(key(String(args.name)))
          return window.keys.at(-1)
        case "change_passphrase":
          for (const k of window.keys)
            if (k.path === args.path) k.locked = args.next !== ""
          return null
        case "key_to_agent":
        case "test_session":
        case "install_key":
          window.emit = (event) => (args.events as FakeChannel).onmessage(event)
          return new Promise((resolve, reject) => {
            window.finish = (error) =>
              error ? reject(error) : resolve({ added: true, refused: null })
          })
        case "key_from_agent":
          window.agent = []
          return null
        case "default_key":
          return "C:\\Users\\bob\\.ssh\\id_ed25519"
        case "read_clipboard":
          return window.clipboard
        case "write_clipboard":
          window.clipboard = String(args.text)
          return null
        case "open_link":
          if (window.refusal) throw window.refusal
          return String(args.url).includes("localhost") ? 3000 : null
        case "measure":
          return {
            version: "0.1.0",
            startupMs: 412,
            appBytes: 31e6,
            totalBytes: 148e6,
            processes: 7,
          }
        default:
          return null
      }
    }
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        invoke,
        transformCallback: (handler: (message: unknown) => void) =>
          callbacks.push(handler) - 1,
        unregisterCallback: () => {},
        convertFileSrc: (path: string, protocol: string) =>
          `http://${protocol}.localhost/${path}`,
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    })
  })
  await page.route("http://input.localhost/*", async (route) => {
    const id = route.request().url().split("/").at(-1)
    const data = route.request().postData() ?? ""
    const bytes = [...(route.request().postDataBuffer() ?? [])]
    await page.evaluate(
      (args) => {
        const isScreen = window.calls.some(
          (c) => c.command === "start_screen" && c.args.id === args.id,
        )
        window.calls.push({ command: isScreen ? "gestures" : "input", args })
      },
      { id, data, bytes },
    )
    await route.fulfill()
  })
  await page.goto("/")
}

const sent = (page: Page) =>
  page.evaluate(() =>
    window.calls
      .filter((call) => call.command === "input")
      .map((call) => call.args.data)
      .join(""),
  )

const opened = (page: Page) =>
  page.evaluate(() =>
    window.calls
      .filter((call) => call.command === "open_link")
      .map((call) => call.args.url),
  )

async function connect(page: Page) {
  await fakeBackend(page)
  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "emit" in window)
  await page.evaluate(() => window.emit({ type: "connected" }))
  await expect(
    page.getByRole("contentinfo").getByText("bob@demo-web:2222"),
  ).toBeVisible()
}

/** Position d'une cellule du terminal, ligne et colonne à partir de 0. */
async function cell(page: Page, row: number, column: number) {
  const box = await page.locator(".xterm-screen").boundingBox()
  if (!box) throw new Error("terminal absent")
  const size = await page.evaluate(() => {
    const start = window.calls.find((c) => c.command === "start_session")
    return start?.args as { cols: number; rows: number }
  })
  return {
    x: box.x + (box.width / size.cols) * (column + 0.5),
    y: box.y + (box.height / size.rows) * (row + 0.5),
  }
}

async function select(page: Page, row: number, from: number, to: number) {
  const start = await cell(page, row, from)
  const end = await cell(page, row, to)
  await page.mouse.move(start.x - 3, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x + 3, end.y, { steps: 5 })
  await page.mouse.up()
}

const answers = (page: Page) =>
  page.evaluate(() =>
    window.calls
      .filter((c) => c.command === "answer_prompt")
      .map((c) => c.args),
  )
const started = (page: Page) =>
  page.evaluate(() =>
    window.calls
      .filter((c) => c.command === "start_session")
      .map((c) => (c.args.session as { host: string }).host),
  )

test("connexion, empreinte, passphrase et saisie", async ({ page }) => {
  await fakeBackend(page)
  await expect(page.getByLabel("Clé privée", { exact: true })).toHaveValue(
    /id_ed25519$/,
  )
  await page.screenshot({ path: "test-results/formulaire.png" })
  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await page.getByLabel("Dossier", { exact: true }).fill("Prod / Web")
  await page.getByRole("button", { name: "Passer par un bastion" }).click()
  await page.getByLabel("Bastion 1", { exact: true }).fill("saut@bastion")
  await page.getByLabel("Authentification du bastion 1").selectOption("agent")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "emit" in window)
  const session = await page.evaluate(
    () => window.calls.find((c) => c.command === "start_session")?.args.session,
  )
  expect(session).toMatchObject({
    host: "demo-web",
    port: 2222,
    user: "bob",
    folder: ["Prod", "Web"],
    auth: { kind: "key", path: "C:\\Users\\bob\\.ssh\\id_ed25519" },
    jumps: [
      { host: "bastion", port: 22, user: "saut", auth: { kind: "agent" } },
    ],
  })
  // Enregistrée sans rien demander, dans un dossier déplié.
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  await expect(
    saved.getByRole("button", { name: "bob@demo-web:2222", exact: true }),
  ).toBeVisible()

  await page.evaluate(() =>
    window.emit({
      type: "hostKey",
      id: 5,
      host: "demo-web",
      port: 2222,
      algorithm: "ssh-ed25519",
      fingerprint: "SHA256:6xJm0Jc3sF2yN5b0cQ0i1n8u7o4p3l2k1j0h9g8f7e6",
      knownWithOtherType: false,
    }),
  )
  await expect(page.getByText("SHA256:6xJm0")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/empreinte.png" })
  await page.getByRole("button", { name: "Faire confiance" }).click()

  const secret = { type: "secret", label: "Passphrase de id_ed25519" }
  await page.evaluate(
    (event) => window.emit({ ...event, id: 6, refused: false }),
    secret,
  )
  await page.getByLabel("Passphrase de id_ed25519").fill("raté")
  await page.keyboard.press("Enter")
  await page.evaluate(
    (event) => window.emit({ ...event, id: 7, refused: true }),
    secret,
  )
  await expect(page.getByText("Ce n'est pas le bon")).toBeVisible()
  await expect(page.getByLabel("Passphrase de id_ed25519")).toHaveValue("")
  await page.getByLabel("Passphrase de id_ed25519").fill("s3cret")
  await page.getByRole("checkbox", { name: "Retenir" }).click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/passphrase.png" })
  await page.getByRole("button", { name: "Valider" }).click()
  expect(await answers(page)).toEqual([
    { id: 5, answers: [], remember: false },
    { id: 6, answers: ["raté"], remember: false },
    { id: 7, answers: ["s3cret"], remember: true },
  ])
  const stored = await page.evaluate(() => JSON.stringify(localStorage))
  expect(stored).not.toContain("s3cret")

  // Le terminal reprend le clavier dès que le dialogue se ferme.
  await page.evaluate(() => window.emit({ type: "connected" }))
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused()
  await page.keyboard.type("ls -l")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent(page)).toBe("ls -l\r")
})

test("après une seule question, le terminal prend le clavier", async ({
  page,
}) => {
  await fakeBackend(page)
  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "emit" in window)
  await page.evaluate(() =>
    window.emit({
      type: "questions",
      id: 5,
      title: "",
      instructions: "",
      questions: [
        { label: "Mot de passe", echo: false },
        { label: "Code", echo: true },
      ],
    }),
  )
  await expect(page.getByLabel("Mot de passe")).toBeFocused()
  await page.keyboard.type("s3cret")
  await page.keyboard.press("Tab")
  await page.keyboard.type("123456")
  await page.keyboard.press("Enter")
  await page.evaluate(() => window.emit({ type: "connected" }))
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused()
  expect(await answers(page)).toEqual([
    { id: 5, answers: ["s3cret", "123456"], remember: false },
  ])
})

test("une session en échec se corrige et se relance", async ({ page }) => {
  await fakeBackend(page)
  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "emit" in window)
  await page.evaluate(() =>
    window.emit({ type: "failed", message: "Authentification refusée" }),
  )
  await expect(page.getByRole("alert")).toHaveText("Authentification refusée")
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/echec.png" })
  await page.getByRole("button", { name: "Modifier la session" }).click()
  await expect(page.getByLabel("Serveur")).toHaveValue("demo-web")
  await expect(
    page.locator("form").getByRole("button", {
      name: /^(Tester|Enregistrer|Se connecter)$/,
    }),
  ).toHaveText(["Tester", "Enregistrer", "Se connecter"])
  await page.screenshot({ path: "test-results/modifier.png" })
  await page.getByLabel("Serveur").fill("demo-api")
  await page.keyboard.press("Enter")
  await expect.poll(() => started(page)).toEqual(["demo-web", "demo-api"])
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  await expect(open.getByRole("listitem")).toHaveCount(1)
})

test("tester une session ne l'enregistre pas", async ({ page }) => {
  await fakeBackend(page)
  const tester = page.getByRole("button", { name: "Tester" })
  const passed = page.getByText("Connexion réussie")
  const commands = (command: string) =>
    page.evaluate(
      (name) => window.calls.filter((c) => c.command === name),
      command,
    )
  const secret = (id: number) =>
    page.evaluate(
      (id) =>
        window.emit({
          type: "secret",
          id,
          label: "Mot de passe de bob",
          refused: false,
        }),
      id,
    )

  // Une saisie incomplète n'appelle pas le serveur.
  await tester.click()
  await expect(page.getByRole("alert")).toHaveText("Adresse invalide")
  expect(await commands("test_session")).toEqual([])

  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await tester.click()
  await expect(tester).toBeDisabled()
  await expect(page.getByRole("alert")).toBeHidden()
  await page.screenshot({ path: "test-results/test-en-cours.png" })
  await secret(5)
  await page.getByLabel("Mot de passe de bob").fill("s3cret")
  await page.keyboard.press("Enter")
  await page.evaluate(() => window.finish())
  await expect(passed).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/test-reussi.png" })
  const [call] = await commands("test_session")
  expect(call?.args.session).toMatchObject({
    host: "demo-web",
    port: 2222,
    user: "bob",
  })
  expect(await commands("save_session")).toEqual([])
  expect(await started(page)).toEqual([])

  // Le résultat ne vaut plus dès que la saisie change.
  await page.getByLabel("Utilisateur").fill("eve")
  await expect(passed).toBeHidden()

  await tester.click()
  await page.evaluate(() => window.finish("Authentification refusée"))
  await expect(page.getByRole("alert")).toHaveText("Authentification refusée")
  await expect(tester).toBeEnabled()
  await page.screenshot({ path: "test-results/test-echec.png" })

  // Modifié en plein test : son résultat et ses questions ne concernent plus la saisie.
  await tester.click()
  await page.getByLabel("Utilisateur").fill("bob")
  await expect(tester).toBeEnabled()
  await secret(6)
  await page.evaluate(() => window.finish())
  await expect
    .poll(() => answers(page))
    .toEqual([
      { id: 5, answers: ["s3cret"], remember: false },
      { id: 6, answers: null, remember: false },
    ])
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(passed).toBeHidden()

  // La question attend la palette ; quitter le formulaire y répond.
  await tester.click()
  await page.keyboard.press("Control+k")
  await secret(7)
  const field = page.getByLabel("Session ou action")
  await expect(field).toBeFocused()
  await expect(page.getByLabel("Mot de passe de bob")).toBeHidden()
  await field.fill("cles")
  await page.keyboard.press("Enter")
  await expect
    .poll(async () => (await answers(page)).at(-1))
    .toEqual({ id: 7, answers: null, remember: false })
})

test("importer, ouvrir et passer d'une session à l'autre", async ({ page }) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  await expect(
    page.getByText("4 sessions importées · 1 déjà présente · ignorées : 2 RDP"),
  ).toBeVisible()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  await expect(saved.getByText("web2")).toBeHidden()
  await saved.getByRole("button", { name: "Prod", exact: true }).click()
  await saved.getByRole("button", { name: "Web", exact: true }).click()

  await saved.getByRole("button", { name: /^web2/ }).click()
  await page.waitForFunction(() => "emit" in window)
  await page.evaluate(() => {
    window.emit({ type: "connected" })
    window.output("première session")
  })
  await saved.getByRole("button", { name: /^web10/ }).click()
  await expect.poll(() => started(page)).toHaveLength(2)
  await page.evaluate(() => {
    window.emit({ type: "connected" })
    window.output("deuxième session")
  })
  await expect(page.locator(".xterm-rows:visible")).toContainText("deuxième")
  await expect(open.getByRole("listitem")).toHaveCount(2)

  // Un clic sur une session déjà ouverte y revient au lieu d'en ouvrir une autre.
  await saved.getByRole("button", { name: /^web2/ }).click()
  await expect(page.locator(".xterm-rows:visible")).toContainText("première")
  await expect(page.locator(".xterm-helper-textarea:visible")).toBeFocused()
  expect(await started(page)).toEqual(["10.0.0.2", "10.0.0.1"])

  await saved.getByRole("button", { name: /^web2/ }).click({ button: "right" })
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/sessions.png" })
  await page.getByRole("menuitem", { name: /nouvelle session/ }).click()
  await expect(open.getByRole("listitem")).toHaveCount(3)

  // Sans utilisateur dans l'export, il est demandé avant de se connecter.
  await page.getByLabel("Rechercher une session").fill("donnees")
  await page.keyboard.press("Enter")
  await expect(page.getByLabel("Serveur")).toHaveValue("10.0.0.3")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await expect(page.getByRole("alert")).toHaveText("Il manque l'utilisateur")

  const first = open.getByRole("button", { name: "Connectée web2" })
  await first.click({ button: "middle" })
  await expect(open.getByRole("listitem")).toHaveCount(2)

  await saved.getByRole("button", { name: "Tests", exact: true }).click()
  await saved.getByRole("button", { name: /^labo/ }).click({ button: "right" })
  await page.getByRole("menuitem", { name: "Supprimer" }).click()
  await page.getByRole("button", { name: "Supprimer" }).click()
  await expect(saved.getByText("labo")).toBeHidden()
  expect(await page.evaluate(() => window.saved.length)).toBe(3)
})

test("l'import ne s'affiche que sans session, puis se range dans un menu", async ({
  page,
}) => {
  await fakeBackend(page)
  const button = page.getByRole("button", { name: "Importer depuis MobaXterm" })
  await expect(button).toBeVisible()
  await page.screenshot({ path: "test-results/sans-session.png" })
  await page.getByLabel("Serveur").fill("demo-web")
  await page.getByLabel("Utilisateur").fill("bob")
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click()
  await expect(button).toBeHidden()

  await page.getByRole("button", { name: "Importer et sauvegarder" }).click()
  const item = page.getByRole("menuitem", { name: "Importer depuis MobaXterm" })
  await expect(item).toBeVisible()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/autres-actions.png" })
  await item.click()
  await expect(page.getByText(/^4 sessions importées/)).toBeVisible()
})

/** Quatre sessions importées, dont web2 puis labo ouvertes et connectées. */
async function openTwo(page: Page) {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  await expect(page.getByText(/^4 sessions importées/)).toBeVisible()
  for (const [index, name] of ["web2", "labo"].entries()) {
    await page.keyboard.press("Control+k")
    await page.getByLabel("Session ou action").fill(name)
    await page.keyboard.press("Enter")
    await expect.poll(async () => (await started(page)).length).toBe(index + 1)
    await page.evaluate(() => window.emit({ type: "connected" }))
  }
}
const shown = (page: Page) =>
  page
    .getByRole("region", { name: "Sessions ouvertes" })
    .locator("[aria-current]")
async function openAbout(page: Page) {
  await page.getByRole("button", { name: "Réglages" }).click()
  await page.getByRole("tab", { name: "À propos" }).click()
}
const terminalInput = (page: Page) =>
  page.getByTestId("terminal").locator(".xterm-helper-textarea")

test("les connexions se sauvegardent et se restaurent", async ({ page }) => {
  await fakeBackend(page)
  const footer = page.getByRole("contentinfo")
  const open = async () => {
    await page.getByRole("button", { name: "Importer et sauvegarder" }).click()
    await page.getByRole("menuitem", { name: /Sauvegardes/ }).click()
  }
  const dialog = page.getByRole("dialog")
  await open()
  await dialog.getByRole("button", { name: /Exporter/ }).click()
  await expect(footer.getByText(/exportées dans D:/)).toBeVisible()
  await open()
  await dialog.getByRole("button", { name: /Importer/ }).click()
  await expect(
    footer.getByText("0 session importée · 3 déjà présentes"),
  ).toBeVisible()

  await open()
  const copy = dialog.getByRole("listitem").filter({ hasText: "12 sessions" })
  await expect(copy).toContainText("vendredi 25 décembre 2026")
  // Tout remplacer demande un second clic.
  await copy.getByRole("button", { name: "Restaurer" }).click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/sauvegardes.png" })
  await copy.getByRole("button", { name: "Tout remplacer" }).click()
  await expect(dialog).toBeHidden()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  await saved.getByRole("button", { name: "Prod", exact: true }).click()
  await expect(saved.getByText("retrouvée")).toBeVisible()
  expect(
    await page.evaluate(
      () => window.calls.find((c) => c.command === "restore_backup")?.args,
    ),
  ).toEqual({ id: "b1" })
})

test("des sessions illisibles proposent une sauvegarde", async ({ page }) => {
  await page.addInitScript(() => {
    window.broken = "sessions.toml est illisible"
  })
  await fakeBackend(page)
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByRole("alert")).toContainText("est illisible")
  await expect(dialog.getByRole("button", { name: /Exporter/ })).toBeDisabled()
  await dialog.getByRole("button", { name: "Restaurer" }).first().click()
  await dialog.getByRole("button", { name: "Tout remplacer" }).click()
  await expect(dialog).toBeHidden()
  await expect(
    page.getByRole("button", { name: "Prod", exact: true }),
  ).toBeVisible()
})

test("les serveurs de .ssh/config s'importent en un clic", async ({ page }) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer .ssh/config" }).click()
  await expect(
    page.getByText("2 sessions importées · ignorées : 1 dépôt Git"),
  ).toBeVisible()
})

test("Ctrl+K ouvre une session ou lance une action sans la souris", async ({
  page,
}) => {
  await openTwo(page)
  await expect(terminalInput(page)).toBeFocused()

  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Aller à…" })
  const search = page.getByLabel("Session ou action")
  await expect(search).toBeFocused()
  const open = palette.getByRole("group", { name: "Ouvertes" })
  await expect(open.getByRole("option")).toHaveCount(2)
  // Une session ouverte n'est pas proposée deux fois.
  const saved = palette.getByRole("group", { name: "Enregistrées" })
  await expect(saved.getByRole("option")).toHaveText([/^web10/, /^base de/])
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/palette.png" })

  // La frappe va à la palette, puis revient au terminal, jamais aux deux.
  await page.keyboard.type("introuvable")
  await expect(palette.getByText("Aucun résultat.")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(palette).toBeHidden()
  await expect(terminalInput(page)).toBeFocused()
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")

  // Le dossier et l'adresse se cherchent aussi, sans accents.
  await page.keyboard.press("Control+k")
  await search.fill("prod web 10.0.0.2")
  await expect(palette.getByRole("option")).toHaveText([/^web2/])
  await page.keyboard.press("Enter")
  await expect(shown(page)).toHaveText("web2")
  await expect(terminalInput(page)).toBeFocused()
  expect(await started(page)).toEqual(["10.0.0.2", "10.0.0.4"])

  // Même déjà affichée, la session choisie reprend le clavier.
  await page.getByRole("button", { name: "Prod", exact: true }).focus()
  await page.keyboard.press("Control+k")
  await page.keyboard.press("Enter")
  await expect(terminalInput(page)).toBeFocused()

  // Un dialogue ouvert depuis la palette rend aussi le clavier au terminal.
  for (const [query, title] of [
    ["mesures", "Réglages"],
    ["dossier", "Nouveau dossier"],
  ] as const) {
    await page.keyboard.press("Control+k")
    await search.fill(query)
    await page.keyboard.press("Enter")
    // Un dialogue prend le clavier juste après son affichage, puis le garde.
    const dialog = page.getByRole("dialog", { name: title })
    await expect(dialog.locator(":focus")).toBeVisible()
    await page.keyboard.press("Control+k")
    await expect(palette).toBeHidden()
    await page.keyboard.press("Escape")
    await expect(terminalInput(page)).toBeFocused()
  }

  await page.keyboard.press("Control+k")
  await search.fill("cles")
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("heading", { name: "Clés SSH", exact: true }),
  ).toBeVisible()

  // Le même raccourci referme la palette ; les autres la remplacent.
  await page.keyboard.press("Control+k")
  await expect(palette).toBeVisible()
  await page.keyboard.press("Control+k")
  await expect(palette).toBeHidden()
  await page.keyboard.press("Control+k")
  await page.keyboard.press("Control+Shift+T")
  await expect(palette).toBeHidden()
  await expect(page.getByLabel("Serveur")).toBeFocused()
  // Le serveur n'a reçu que ce qui lui était destiné.
  expect(await sent(page)).toBe("ls")
})

test("un dialogue qui finit de se fermer ne retient plus les raccourcis", async ({
  page,
}) => {
  await openTwo(page)
  const palette = page.getByRole("dialog", { name: "Aller à…" })
  await page.evaluate(() => {
    window.clipboard = "ls\npwd"
  })
  await page.keyboard.press("Control+v")
  const paste = page.getByRole("dialog", { name: "Coller 2 lignes ?" })
  await expect(paste.locator(":focus")).toBeVisible()
  // La fermeture dure 200 ms au plus : allongée, le test ne peut pas la manquer.
  await page.addStyleTag({
    content: `
      @keyframes lente { from { opacity: 1 } }
      [role=dialog][data-ending-style] { animation: lente 2s }`,
  })
  await page.keyboard.press("Escape")
  await expect(page.locator("[role=dialog][data-ending-style]")).toHaveCount(1)
  await page.keyboard.press("Control+k")
  await expect(palette).toBeVisible()
  await expect(page.getByLabel("Session ou action")).toBeFocused()
  // La fin de la fermeture ne reprend pas le clavier à la palette.
  await expect(page.locator("[role=dialog]")).toHaveCount(1)
  await expect(page.getByLabel("Session ou action")).toBeFocused()
  await page.keyboard.type("web2")
  await page.keyboard.press("Enter")
  await expect(shown(page)).toHaveText("web2")
  await expect(terminalInput(page)).toBeFocused()
  expect(await sent(page)).toBe("")
})

test("passer d'une session à l'autre au clavier", async ({ page }) => {
  await openTwo(page)
  await expect(shown(page)).toHaveText("labo")
  await page.keyboard.press("Control+Tab")
  await expect(shown(page)).toHaveText("web2")
  await expect(terminalInput(page)).toBeFocused()
  await page.keyboard.press("Control+Shift+Tab")
  await expect(shown(page)).toHaveText("labo")
  await page.keyboard.press("Control+1")
  await expect(shown(page)).toHaveText("web2")
  // Aucune troisième session : rien ne bouge.
  await page.keyboard.press("Control+3")
  await expect(shown(page)).toHaveText("web2")

  await page.keyboard.press("Control+Shift+B")
  await expect(page.getByRole("navigation")).toBeHidden()
  await expect(terminalInput(page)).toBeFocused()
  await page.keyboard.press("Control+Shift+B")

  // Depuis un autre écran, on entre par la dernière ou par la première.
  await page.keyboard.press("Control+Shift+T")
  await expect(page.getByLabel("Serveur")).toBeFocused()
  await page.keyboard.press("Control+Shift+Tab")
  await expect(shown(page)).toHaveText("labo")
  await page.keyboard.press("Control+Shift+T")
  await page.keyboard.press("Control+Tab")
  await expect(shown(page)).toHaveText("web2")

  // Une touche maintenue ne ferme qu'une session.
  await page.keyboard.down("Control")
  await page.keyboard.down("Shift")
  await page.keyboard.down("W")
  await page.keyboard.down("W")
  await page.keyboard.up("W")
  await page.keyboard.up("Shift")
  await page.keyboard.up("Control")
  await expect(shown(page)).toHaveText("labo")
  await expect(terminalInput(page)).toBeFocused()
  // Le serveur n'a rien reçu de tout cela.
  expect(await sent(page)).toBe("")
})

test("une question du serveur garde le clavier, et attend la palette", async ({
  page,
}) => {
  await openTwo(page)
  const palette = page.getByRole("dialog", { name: "Aller à…" })
  const secret = page.getByLabel("Mot de passe de bob@labo")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("web")
  await page.evaluate(() =>
    window.emit({
      type: "secret",
      id: 9,
      label: "Mot de passe de bob@labo",
      refused: false,
    }),
  )
  await page.keyboard.type("10")
  await expect(page.getByLabel("Session ou action")).toHaveValue("web10")
  await expect(secret).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(secret).toBeFocused()

  await page.keyboard.press("Control+k")
  await page.keyboard.press("Control+Tab")
  await expect(palette).toBeHidden()
  await expect(secret).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(secret).toBeHidden()
  await expect(shown(page)).toHaveText("labo")
  await expect(terminalInput(page)).toBeFocused()
})

test("créer, renommer, déplacer et supprimer des dossiers", async ({
  page,
}) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const button = (name: string | RegExp) =>
    saved.getByRole("button", { name, exact: true })
  const menu = async (name: string, action: string) => {
    await button(name).click({ button: "right" })
    await page.getByRole("menuitem", { name: action }).click()
  }
  const dialog = page.getByRole("dialog")
  const icon = page.getByRole("combobox", { name: "Icône", exact: true })

  // Un dossier peut être vide, avec son icône, choisie au clavier.
  await button("Nouveau dossier").click()
  await expect(dialog.getByLabel("Nom")).toBeFocused()
  await page.keyboard.type("Client")
  await icon.click()
  await expect(page.getByLabel("Rechercher une icône")).toBeFocused()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/icones.png" })
  await page.keyboard.type("entrep")
  await page.keyboard.press("Enter")
  await expect(icon).toHaveAttribute("title", "Icône : Entreprise")
  // Échap ferme le choix d'icône, pas le dialogue.
  await icon.click()
  await expect(page.getByLabel("Rechercher une icône")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByLabel("Rechercher une icône")).toBeHidden()
  await expect(dialog.getByLabel("Nom")).toHaveValue("Client")
  await dialog.getByRole("button", { name: "Créer" }).click()
  await expect(dialog).toBeHidden()
  await expect(button("Client").locator(".lucide-building-2")).toBeVisible()

  await menu("Client", "Nouveau dossier")
  await expect(dialog.getByLabel("Emplacement")).toHaveValue('["Client"]')
  await dialog.getByLabel("Nom").fill("Prod")
  await page.keyboard.press("Enter")
  await expect(dialog).toBeHidden()
  await expect(button("Prod")).toHaveCount(2)
  await menu("Client", "Supprimer")
  await expect(dialog).toContainText("Il contient 1 sous-dossier.")
  await dialog.getByRole("button", { name: "Tout supprimer" }).click()
  await expect(button("Client")).toBeHidden()

  // Un dossier déplié, renommé et déplacé, le reste ; le formulaire ouvert le suit.
  await button("Prod").click()
  await button("Web").click()
  await button("Modifier web2").click()
  await menu("Prod", "Modifier")
  await expect(dialog.locator("option")).toHaveText(["Premier niveau", "Tests"])
  await dialog.getByLabel("Nom").fill("Tests")
  await dialog.getByRole("button", { name: "Enregistrer" }).click()
  await expect(dialog.getByRole("alert")).toHaveText(
    "Le dossier « Tests » existe déjà à cet endroit",
  )
  await dialog.getByLabel("Nom").fill("Production")
  await dialog.getByLabel("Emplacement").selectOption("Tests")
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/dossier.png" })
  await dialog.getByRole("button", { name: "Enregistrer" }).click()
  await expect(dialog).toBeHidden()
  await expect(button(/^web2/)).toBeVisible()
  const field = page.getByLabel("Dossier", { exact: true })
  await expect(field).toHaveValue("Tests / Production / Web")
  await icon.click()
  await page.getByRole("gridcell", { name: "Base de données" }).click()
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click()
  await expect(button(/^web2/).locator(".lucide-database")).toBeVisible()
  // Les logos se choisissent comme les autres icônes.
  await icon.click()
  await expect(page.getByLabel("Rechercher une icône")).toBeFocused()
  await page.keyboard.type("hyperviseur")
  await expect(page.getByLabel("Rechercher une icône")).toHaveValue(
    "hyperviseur",
  )
  await expect(page.getByRole("gridcell", { name: /^VMware/ })).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/logos.png" })
  await page.getByRole("gridcell", { name: /^Proxmox/ }).click()
  await page.getByRole("button", { name: "Enregistrer", exact: true }).click()
  await expect(button(/^web2/).locator(".logo-proxmox")).toBeVisible()
  const paths = await page.evaluate(() =>
    window.folders.map((f) => f.path.join("/")).sort(),
  )
  expect(paths).toEqual(["Tests", "Tests/Production", "Tests/Production/Web"])

  await button("Production").hover()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/dossiers.png" })

  await menu("Production", "Nouvelle session")
  await expect(field).toHaveValue("Tests / Production")

  // Garder le contenu le remonte d'un niveau, tout supprimer l'emporte.
  await menu("Production", "Supprimer")
  await expect(dialog).toContainText(
    "Il contient 3 sessions et 1 sous-dossier.",
  )
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/dossier-supprimer.png" })
  await dialog.getByRole("button", { name: "Garder le contenu" }).click()
  await expect(button("Production")).toBeHidden()
  await expect(button(/^web2/)).toBeVisible()
  await expect(field).toHaveValue("Tests")

  await page.getByLabel("Rechercher une session").fill("web")
  await expect(button(/^labo/)).toBeHidden()
  await button(/^Modifier web2/).click()
  await menu("Web", "Supprimer")
  await dialog.getByRole("button", { name: "Tout supprimer" }).click()
  await expect(saved.getByText("Aucun résultat.")).toBeVisible()
  await expect(page.getByLabel("Serveur")).toHaveValue("")
  expect(await page.evaluate(() => window.saved.map((s) => s.name))).toEqual([
    "base de données",
    "labo",
  ])
})

test("glisser une session ou un dossier le place où on veut", async ({
  page,
}) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const button = (name: string | RegExp) =>
    saved.getByRole("button", { name, exact: true })
  /** Lignes affichées, de haut en bas. */
  const rows = () =>
    saved
      .locator("li button:not([aria-label])")
      .evaluateAll((all) =>
        all.map((b) => b.querySelector("span.truncate")?.textContent),
      )
  /** Pendant un dépliage, une ligne n'est pas encore là où elle sera : viser attend la fin. */
  const settled = () =>
    saved.evaluate(async (list) => {
      for (let frame = 0; frame < 3; frame++)
        await new Promise(requestAnimationFrame)
      const animations = list.getAnimations({ subtree: true })
      await Promise.allSettled(animations.map((a) => a.finished))
    })
  /** Prend une ligne et la tient sur une autre, à cette hauteur de 0 à 1. */
  const hold = async (
    from: string | RegExp,
    to: string | RegExp,
    at: number,
  ) => {
    await settled()
    await button(from).hover()
    await page.mouse.down()
    const box = await button(to).boundingBox()
    if (!box) throw new Error(`${to} absent`)
    const y = box.y + box.height * at
    await page.mouse.move(box.x + 60, y - 2, { steps: 4 })
    await page.mouse.move(box.x + 60, y, { steps: 2 })
  }
  const line = saved.locator("[data-slot=drop-line]")
  const drag = async (
    from: string | RegExp,
    to: string | RegExp,
    at: number,
  ) => {
    await hold(from, to, at)
    await page.mouse.up()
    await expect(line).toBeHidden()
  }
  await button("Prod").click()
  await button("Web").click()
  await expect
    .poll(rows)
    .toEqual(["Prod", "Web", "web2", "web10", "base de données", "Tests"])

  // Dans son dossier, puis dans un autre, au-dessus des sous-dossiers.
  await drag(/^web10/, /^web2/, 0.1)
  await expect
    .poll(rows)
    .toEqual(["Prod", "Web", "web10", "web2", "base de données", "Tests"])
  await button(/^Modifier web2/).click()
  const field = page.getByLabel("Dossier", { exact: true })
  await expect(field).toHaveValue("Prod / Web")
  await hold(/^web2/, "Web", 0.1)
  await expect(line).toBeVisible()
  await page.screenshot({ path: "test-results/glisser-ligne.png" })
  await page.mouse.up()
  await expect
    .poll(rows)
    .toEqual(["Prod", "web2", "Web", "web10", "base de données", "Tests"])
  // Le formulaire ouvert suit : l'enregistrer ne la remet pas à l'ancienne place.
  await expect(field).toHaveValue("Prod")

  // S'attarder sur un dossier replié l'ouvre.
  await hold(/^base de données/, "Tests", 0.5)
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/glisser-dossier.png" })
  await expect(button(/^labo/)).toBeVisible()
  await page.mouse.up()
  await expect
    .poll(rows)
    .toEqual([
      "Prod",
      "web2",
      "Web",
      "web10",
      "Tests",
      "base de données",
      "labo",
    ])

  // Un dossier déplié part avec son contenu et le reste ; sous la liste, il va à la fin.
  await settled()
  await button("Web").hover()
  await page.mouse.down()
  const end = await button(/^labo/).boundingBox()
  await page.mouse.move(80, (end?.y ?? 0) + 90, { steps: 5 })
  await page.mouse.up()
  await expect
    .poll(rows)
    .toEqual([
      "Prod",
      "web2",
      "Tests",
      "base de données",
      "labo",
      "Web",
      "web10",
    ])

  // Un dossier refuse d'aller dans lui-même ; Échap abandonne.
  const moves = () =>
    page.evaluate(
      () => window.calls.filter((c) => c.command === "move_item").length,
    )
  const before = await moves()
  await drag("Web", /^web10/, 0.5)
  await hold(/^labo/, /^web2/, 0.1)
  await expect(line).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(line).toBeHidden()
  await page.mouse.up()
  expect(await moves()).toBe(before)

  // Un clic reste un clic.
  await button(/^web2/).click()
  await expect.poll(() => started(page)).toEqual(["10.0.0.2"])
})

test("la barre latérale s'élargit et retient sa largeur", async ({ page }) => {
  await connect(page)
  const bar = page.getByRole("navigation", { name: "Sessions" })
  const width = async () => (await bar.boundingBox())?.width
  const handle = page.getByRole("separator", { name: /^Largeur/ })
  const columns = () =>
    page.evaluate(() => {
      const last = window.calls.findLast((c) => c.command === "resize")
      return Number(last?.args.cols)
    })
  expect(await width()).toBe(256)
  // La poignée ne recouvre pas la barre de défilement, collée au bord.
  expect((await handle.boundingBox())?.x).toBe(255)

  await page.mouse.move(256, 400)
  await page.mouse.down()
  await page.mouse.move(400, 420, { steps: 5 })
  const narrow = await columns()
  await page.mouse.move(360, 420, { steps: 5 })
  await page.mouse.up()
  await page.mouse.move(700, 420)
  expect(await width()).toBe(360)
  await page.screenshot({ path: "test-results/barre-large.png" })
  // Le terminal suit, et garde le clavier.
  await expect.poll(columns).toBeGreaterThan(narrow)
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")

  await page.reload()
  expect(await width()).toBe(360)
  await handle.focus()
  await page.keyboard.press("ArrowRight")
  expect(await width()).toBe(376)
  await page.mouse.move(376, 400)
  await page.mouse.down()
  await page.mouse.move(20, 400, { steps: 5 })
  await page.mouse.up()
  expect(await width()).toBe(180)
  await handle.dblclick()
  expect(await width()).toBe(256)
})

test("créer, protéger et importer des clés", async ({ page }) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Clés SSH" }).click()
  await expect(page.getByText("Aucune clé sur ce PC")).toBeVisible()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/cles-vide.png" })

  await page.getByRole("button", { name: "Nouvelle clé" }).click()
  await expect(page.getByLabel("Nom du fichier")).toHaveValue("id_ed25519")
  await page.getByLabel("Passphrase", { exact: true }).fill("s3cret")
  await page.getByLabel("Confirmation").fill("s3cre")
  await page.getByRole("button", { name: "Créer la clé" }).click()
  await expect(page.getByRole("alert")).toHaveText(/sont différentes/)
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/cles-creer.png" })
  await page.getByLabel("Confirmation").fill("s3cret")
  await page.getByRole("button", { name: "Créer la clé" }).click()
  const key = page.getByRole("listitem", { name: "id_ed25519", exact: true })
  await expect(key.getByText("Protégée")).toBeVisible()

  // Le nom suivant est libre, et suit le type choisi.
  await page.getByRole("button", { name: "Nouvelle clé" }).click()
  await expect(page.getByLabel("Nom du fichier")).toHaveValue("id_ed25519_2")
  await page.getByRole("radio", { name: "RSA 4096" }).click()
  await expect(page.getByLabel("Nom du fichier")).toHaveValue("id_rsa")
  await page.getByRole("button", { name: "Créer la clé" }).click()
  const rsa = page.getByRole("listitem", { name: "id_rsa" })
  await expect(rsa.getByText("Sans passphrase")).toBeVisible()

  await rsa.getByRole("button", { name: /^Autres actions/ }).click()
  await page.getByRole("menuitem", { name: "Ajouter une passphrase" }).click()
  await page.getByRole("button", { name: "Enregistrer" }).click()
  await expect(page.getByRole("alert")).toHaveText(
    "Indique la nouvelle passphrase",
  )
  await page.getByLabel("Nouvelle passphrase").fill("abc")
  await page.getByLabel("Confirmation").fill("abc")
  await page.getByRole("button", { name: "Enregistrer" }).click()
  await expect(rsa.getByText("Protégée")).toBeVisible()

  await page.getByRole("button", { name: "Importer", exact: true }).click()
  await expect(page.getByLabel("Nom du fichier")).toHaveValue("Demo_prod")
  await page.getByLabel("Passphrase actuelle").fill("124")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("Passphrase incorrecte")
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/cles-importer.png" })
  await page.getByLabel("Passphrase actuelle").fill("123")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("listitem", { name: "Demo_prod" })).toBeVisible()
  await expect(page.getByRole("dialog")).toBeHidden()

  await key.getByRole("button", { name: /^Copier la clé publique/ }).click()
  await expect
    .poll(() => page.evaluate(() => window.clipboard))
    .toBe("ssh-ed25519 AAAAid_ed25519 bob@pc-bureau")
})

test("installer une clé sur un serveur et la charger dans l'agent", async ({
  page,
}) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  await page.getByRole("button", { name: "Clés SSH" }).click()
  await page.getByRole("button", { name: "Nouvelle clé" }).click()
  await page.getByRole("button", { name: "Créer la clé" }).click()
  const key = page.getByRole("listitem", { name: "id_ed25519" })
  await expect(key.getByText("aucune session")).toBeVisible()

  await key.getByRole("button", { name: "Installer" }).click()
  // Une session sans utilisateur ne peut pas se connecter : elle n'est pas proposée.
  await expect(page.getByLabel("Session", { exact: true })).not.toContainText(
    "base de données",
  )
  await page
    .getByLabel("Session", { exact: true })
    .selectOption({ label: "labo (bob@10.0.0.4)" })
  await page.getByRole("button", { name: "Installer", exact: true }).click()
  await page.waitForFunction(() => "finish" in window)
  await page.evaluate(() =>
    window.emit({
      type: "secret",
      id: 9,
      label: "Mot de passe de bob@10.0.0.4",
      refused: false,
    }),
  )
  await page.getByLabel("Mot de passe de bob@10.0.0.4").fill("azerty")
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/cles-installer.png" })
  await page.keyboard.press("Enter")
  await expect
    .poll(() => answers(page))
    .toEqual([{ id: 9, answers: ["azerty"], remember: false }])
  // En plein travail, le dialogue ne se ferme pas.
  await page.keyboard.press("Escape")
  await page.evaluate(() => window.finish())
  await expect(
    page.getByText("id_ed25519 installée et vérifiée sur labo"),
  ).toBeVisible()
  await expect(key.getByText("1 session")).toBeVisible()
  const saved = await page.evaluate(
    () => window.saved.find((s) => s.name === "labo")?.auth,
  )
  expect(saved).toEqual({
    kind: "key",
    path: "C:\\Users\\bob\\.ssh\\id_ed25519",
  })

  await key.getByRole("button", { name: /^Autres actions/ }).click()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/cles-menu.png" })
  await page.getByRole("menuitem", { name: "Charger dans l'agent" }).click()
  await page.waitForFunction(() =>
    window.calls.some((c) => c.command === "key_to_agent"),
  )
  await page.evaluate(() => {
    const [key] = window.keys as { public: { fingerprint: string } }[]
    window.agent = key ? [key.public.fingerprint] : []
    window.finish()
  })
  await expect(key.getByText("Dans l'agent")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/cles.png" })
  await key.getByRole("button", { name: /^Autres actions/ }).click()
  await page.getByRole("menuitem", { name: "Retirer de l'agent" }).click()
  await expect(key.getByText("Dans l'agent")).toBeHidden()

  // Un refus du serveur reste affiché et ne change pas la session.
  await key.getByRole("button", { name: "Installer" }).click()
  await page
    .getByLabel("Session", { exact: true })
    .selectOption({ label: "web2 (root@10.0.0.2)" })
  await page.getByRole("button", { name: "Installer", exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () => window.calls.filter((c) => c.command === "install_key").length,
      ),
    )
    .toBe(2)
  await page.evaluate(() => window.finish("Clé non installée : menu"))
  await expect(page.getByRole("alert")).toHaveText("Clé non installée : menu")
})

test("le moniteur suit la session affichée et se règle", async ({ page }) => {
  await connect(page)
  const bar = page.getByRole("region", { name: "Moniteur" })
  await expect(bar.getByText("Mesures en attente…")).toBeVisible()
  const watched = () =>
    page.evaluate(() =>
      window.calls
        .filter((c) => c.command === "set_monitor")
        .map((c) => c.args.visible),
    )
  await expect.poll(watched).toEqual([true])

  await page.evaluate(() => {
    const go = 1024 ** 3
    for (let i = 0; i < 70; i++)
      window.emit({
        type: "reading",
        host: "demo-web",
        os: "Debian GNU/Linux 13 (trixie)",
        cores: 8,
        cpu: i === 0 ? null : 0.3 + 0.25 * Math.sin(i / 4),
        load: [0.42, 0.3, 0.25],
        memory: {
          total: 15.6 * go,
          used: 13 * go,
          swapTotal: 2 * go,
          swapUsed: 0,
        },
        network: { interface: "eth0", down: 1_234_567, up: 20_400 },
        uptime: 86_400 * 12 + 3_600 * 4,
        disks: [
          { mount: "/", total: 100 * go, used: 45 * go, percent: 45 },
          { mount: "/data", total: 900 * go, used: 828 * go, percent: 92 },
        ],
      })
  })
  await expect(bar.getByRole("group", { name: "Mémoire" })).toHaveText(
    /13 Go \/ 15,6 Go/,
  )
  await expect(bar.getByText("1,23 Mo/s")).toBeVisible()
  await expect(bar.getByText("12 j 4 h")).toBeVisible()
  const disk = (name: string) => bar.getByRole("group", { name, exact: true })
  await expect(disk("Disque /data").getByLabel("Critique")).toBeVisible()

  await bar.getByRole("group", { name: "Processeur" }).hover()
  await expect(page.getByText("Charge 1, 5, 15 min")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/moniteur.png" })

  // Fenêtre étroite : les dernières mesures disparaissent en entier.
  await page.setViewportSize({ width: 960, height: 640 })
  await page.mouse.move(500, 200)
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/moniteur-etroit.png" })
  await expect(disk("Disque /")).toBeInViewport({ ratio: 1 })
  await expect(disk("Utilisateur")).not.toBeInViewport()

  // Cliquer sur une mesure laisse le clavier au terminal.
  await disk("Disque /").click()
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")

  await bar.getByRole("button", { name: "Régler le moniteur" }).click()
  await page.getByRole("menuitemcheckbox", { name: "Utilisateur" }).click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/moniteur-reglages.png" })
  await expect(bar.getByRole("group", { name: "Utilisateur" })).toBeHidden()
  await page.keyboard.press("Escape")
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused()

  // Rien n'est mesuré quand la session n'est plus à l'écran.
  await page.getByRole("button", { name: "Nouvelle session" }).click()
  await expect.poll(watched).toEqual([true, false])
  await page.getByRole("button", { name: /^Connectée/ }).click()
  await expect.poll(watched).toEqual([true, false, true])
  await page
    .getByRole("contentinfo")
    .getByRole("button", { name: "Moniteur" })
    .click()
  await expect(bar).toBeHidden()
  await expect.poll(watched).toEqual([true, false, true, false])
})

test("un serveur sans mesures n'a pas de moniteur", async ({ page }) => {
  await connect(page)
  const bar = page.getByRole("region", { name: "Moniteur" })
  await expect(bar).toBeVisible()
  await page.evaluate(() => window.emit({ type: "monitorUnavailable" }))
  await expect(bar).toBeHidden()
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")
})

test("copier et coller à la souris et au clavier", async ({ page }) => {
  await connect(page)
  await page.evaluate(() => window.output("erreur fatale ici\r\n$ "))
  await page.waitForTimeout(200)

  // Sélectionner suffit pour copier.
  const clipboard = () => page.evaluate(() => window.clipboard)
  await select(page, 0, 0, 5)
  await expect.poll(clipboard).toBe("erreur")
  // Un simple clic, lui, garde le presse-papiers.
  const middle = await cell(page, 0, 3)
  await page.mouse.click(middle.x, middle.y)
  await page.waitForTimeout(100)
  expect(await clipboard()).toBe("erreur")

  await select(page, 0, 0, 5)
  await page.mouse.click(middle.x, middle.y, { button: "right" })
  expect(await sent(page)).toBe("")

  // Sans sélection, le clic droit colle.
  await page.mouse.click(middle.x, middle.y, { button: "right" })
  await expect.poll(() => sent(page)).toBe("erreur")

  await select(page, 0, 7, 12)
  await page.keyboard.press("Control+c")
  await expect.poll(() => page.evaluate(() => window.clipboard)).toBe("fatale")
  expect(await sent(page)).toBe("erreur")

  await page.keyboard.press("Control+c")
  await expect.poll(() => sent(page)).toBe("erreur\x03")
  await page.keyboard.press("Control+v")
  await expect.poll(() => sent(page)).toBe("erreur\x03fatale")
})

test("chercher dans le terminal et enregistrer son affichage", async ({
  page,
}) => {
  await connect(page)
  const long = "x".repeat(300)
  await page.evaluate((long) => {
    window.output(`Erreur 1\r\n${long}fin\r\n`)
    window.output("rien\r\n".repeat(200))
    window.output("erreur 2\r\n$ ")
  }, long)
  await page.waitForTimeout(200)
  await page.keyboard.press("Control+Shift+F")
  const field = page.getByLabel("Rechercher dans le terminal")
  await expect(field).toBeFocused()
  await field.fill("erreur")
  const bar = page.getByRole("search")
  await expect(bar.getByText("2/2")).toBeVisible()
  await page.keyboard.press("Enter")
  await expect(bar.getByText("1/2")).toBeVisible()
  await expect(page.locator(".xterm-rows")).toContainText("Erreur 1")
  await page.screenshot({ path: "test-results/recherche.png" })
  await field.fill("introuvable")
  await expect(bar.getByText("Aucun")).toBeVisible()
  // Chercher ne copie rien.
  expect(await page.evaluate(() => window.clipboard)).toBe("")
  await page.keyboard.press("Escape")
  await expect(bar).toBeHidden()
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused()

  await page.keyboard.press("Control+k")
  await page.getByLabel("Session ou action").fill("affichage")
  await page.keyboard.press("Enter")
  const saved = () =>
    page.evaluate(
      () => window.calls.find((c) => c.command === "save_text")?.args,
    )
  await expect.poll(saved).toMatchObject({
    name: expect.stringMatching(/^bob@demo-web-2222 .*\.txt$/),
  })
  // Une ligne plus large que la fenêtre reste entière.
  expect((await saved())?.text).toContain(`Erreur 1\r\n${long}fin\r\nrien`)
})

test("les réglages s'appliquent tout de suite et sont retenus", async ({
  page,
}) => {
  await connect(page)
  await page.evaluate(() => window.output("erreur fatale ici\r\n$ "))
  const terminal = page.getByTestId("terminal")
  const size = () =>
    terminal
      .locator(".xterm-rows")
      .evaluate((rows) => getComputedStyle(rows).fontSize)
  await expect.poll(size).toBe("14px")

  await page.keyboard.press("Control+,")
  const dialog = page.getByRole("dialog", { name: "Réglages" })
  await dialog.getByRole("button", { name: "Augmenter la taille" }).click()
  await expect.poll(size).toBe("15px")
  await dialog.getByRole("radio", { name: "Dracula" }).click()
  await expect(terminal).toHaveCSS("background-color", "rgb(40, 42, 54)")

  // Une police choisie n'empêche pas d'en voir et d'en choisir une autre.
  const font = dialog.getByRole("combobox", { name: "Police" })
  const options = page.getByRole("option")
  const family = () =>
    terminal
      .locator(".xterm-rows")
      .evaluate((rows) => getComputedStyle(rows).fontFamily)
  for (const name of ["Cascadia Mono", "Consolas"]) {
    await font.click()
    await expect(options).toHaveCount(6)
    if (name === "Consolas") {
      await page.waitForTimeout(200)
      await page.screenshot({ path: "test-results/reglages-police.png" })
    }
    await options.filter({ hasText: name }).click()
    await expect(font).toHaveValue(name)
    await expect(options).toHaveCount(0)
    await expect.poll(family).toContain(name)
  }
  // La frappe filtre, et Échap ne ferme que la liste.
  await font.fill("casc")
  await expect(options).toHaveCount(2)
  await page.keyboard.press("Escape")
  await expect(options).toHaveCount(0)
  await font.fill("Fira Code")
  await expect.poll(family).toContain("Fira Code")
  await dialog.getByRole("tab", { name: "Comportement" }).click()
  await dialog.getByText("Copier le texte dès").click()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/reglages.png" })

  await dialog.getByRole("tab", { name: "Raccourcis" }).click()
  // Le raccourci pris est refusé, le suivant remplace l'ancien.
  await dialog.getByRole("button", { name: /^Nouvelle session/ }).click()
  await page.keyboard.press("Control+k")
  await expect(dialog.getByText(/^Ctrl\+K sert déjà/)).toBeVisible()
  await page.screenshot({ path: "test-results/reglages-raccourcis.png" })
  await page.keyboard.press("Control+Shift+N")
  await expect(
    dialog.getByRole("button", { name: "Nouvelle session : Ctrl+Maj+N" }),
  ).toBeVisible()
  // Échap garde les touches, sans fermer les réglages.
  await dialog.getByRole("button", { name: /^Barre latérale/ }).click()
  await page.keyboard.press("Escape")
  await expect(
    dialog.getByRole("button", { name: "Barre latérale : Ctrl+Maj+B" }),
  ).toBeVisible()
  await dialog.getByRole("button", { name: "Terminé" }).click()
  await expect(dialog).toBeHidden()

  await select(page, 0, 0, 5)
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.clipboard)).toBe("")
  await page.keyboard.press("Control+Shift+N")
  await expect(page.getByLabel("Serveur")).toBeVisible()

  await page.reload()
  await page.getByRole("button", { name: "Réglages" }).click()
  await expect(dialog.getByRole("radio", { name: "Dracula" })).toBeChecked()
  await expect(font).toHaveValue("Fira Code")
  await dialog.getByRole("button", { name: "Tout rétablir" }).click()
  await expect(dialog.getByRole("radio", { name: "JackIn" })).toBeChecked()
})

test("deux sessions s'affichent côte à côte", async ({ page }) => {
  await openTwo(page)
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  const row = (name: string) =>
    open.getByRole("button", { name: `Connectée ${name}` })
  const terminals = page.locator(".xterm:visible")
  await page.evaluate(() => window.output("affichage de labo"))
  await expect(terminals).toHaveCount(1)

  await row("web2").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Afficher à droite" }).click()
  await expect(terminals).toHaveCount(2)
  await expect(shown(page)).toContainText("web2")
  const labo = page.getByRole("region", { name: "labo", exact: true })
  const web2 = page.getByRole("region", { name: "web2", exact: true })
  await expect(web2.locator(".xterm-helper-textarea")).toBeFocused()
  const x = async (pane: typeof labo) => (await pane.boundingBox())?.x ?? 0
  expect(await x(labo)).toBeLessThan(await x(web2))
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/ecran-divise.png" })

  // Cliquer dans l'autre lui donne le clavier.
  await labo.locator(".xterm-screen").click()
  await expect(labo.locator(".xterm-helper-textarea")).toBeFocused()
  await expect(shown(page)).toContainText("labo")

  // La recherche garde le clavier quand on y revient d'un clic.
  await page.keyboard.press("Control+Shift+F")
  await web2.locator(".xterm-screen").click()
  await expect(web2.locator(".xterm-helper-textarea")).toBeFocused()
  const field = labo.getByLabel("Rechercher dans le terminal")
  await field.click()
  await expect(field).toBeFocused()
  await expect(shown(page)).toContainText("labo")
  await page.keyboard.press("Escape")

  // Un autre écran, puis retour : les deux sont toujours là.
  await page.keyboard.press("Control+Shift+T")
  await expect(terminals).toHaveCount(0)
  await row("web2").click()
  await expect(terminals).toHaveCount(2)

  await web2.getByRole("button", { name: "N'afficher que web2" }).click()
  await expect(terminals).toHaveCount(1)
  await expect(shown(page)).toContainText("web2")

  // Le raccourci ouvre une seconde session sur le même serveur, puis réunit l'écran.
  await page.keyboard.press("Control+Shift+D")
  await expect(terminals).toHaveCount(2)
  await expect(open.getByRole("listitem")).toHaveCount(3)
  await page.keyboard.press("Control+Shift+D")
  await expect(terminals).toHaveCount(1)

  // Fermer l'une laisse l'autre seule à l'écran.
  await row("labo").click({ button: "right" })
  await page.getByRole("menuitem", { name: "Afficher à droite" }).click()
  await expect(terminals).toHaveCount(2)
  await page.keyboard.press("Control+Shift+W")
  await expect(terminals).toHaveCount(1)
  await expect(shown(page)).toContainText("web2")
})

/** Prend un élément et le lâche dans une zone, à cet endroit de 0 à 1. */
async function dropAt(
  page: Page,
  from: Locator,
  to: Locator,
  [x, y]: [number, number],
  before = async () => {},
) {
  // Pendant un dépliage, une ligne n'est pas encore là où elle sera.
  await page.getByRole("navigation").evaluate(async (bar) => {
    for (let frame = 0; frame < 3; frame++)
      await new Promise(requestAnimationFrame)
    const animations = bar.getAnimations({ subtree: true })
    // Celle d'un point « Connexion… » ne finit jamais.
    const ending = animations.filter(
      (a) => a.effect?.getComputedTiming().endTime !== Infinity,
    )
    await Promise.allSettled(ending.map((a) => a.finished))
  })
  await from.hover()
  await page.mouse.down()
  const box = await to.boundingBox()
  if (!box) throw new Error("zone absente")
  const at = { x: box.x + box.width * x, y: box.y + box.height * y }
  await page.mouse.move(at.x - 4, at.y - 4, { steps: 5 })
  await page.mouse.move(at.x, at.y, { steps: 2 })
  await expect(page.locator("[data-slot=drop-preview]")).toBeVisible()
  await before()
  await page.mouse.up()
  await expect(page.locator("[data-slot=drop-preview]")).toHaveCount(0)
}

/** Sessions à l'écran : nom, puis place en pour cent. */
const panes = (page: Page) =>
  page.locator("main, section").evaluateAll((all) =>
    all
      .filter((e) => e.matches("section[style]") && e.checkVisibility())
      .map((e) => {
        const { left, top, width, height } = (e as HTMLElement).style
        const place = [left, top, width, height].map((v) =>
          Math.round(Number.parseFloat(v)),
        )
        return `${e.getAttribute("aria-label")} ${place.join(" ")}`
      })
      .sort(),
  )

test("glisser des sessions sur l'écran le divise en colonnes", async ({
  page,
}) => {
  await openTwo(page)
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  const pane = (name: string) => page.getByRole("region", { name, exact: true })
  const row = (name: string) =>
    open.getByRole("button", { name: `Connectée ${name}` })
  await page.evaluate(() => window.output("affichage de labo"))

  // Une session ouverte, à gauche de celle qui est affichée.
  await dropAt(page, row("web2"), pane("labo"), [0.05, 0.5])
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 50 0 50 100", "web2 0 0 50 100"])
  await expect(pane("web2").locator(".xterm-helper-textarea")).toBeFocused()

  // Une session enregistrée se connecte là où elle est lâchée.
  await saved.getByRole("button", { name: "Prod", exact: true }).click()
  await saved.getByRole("button", { name: "Web", exact: true }).click()
  await dropAt(
    page,
    saved.getByRole("button", { name: /^web10/ }),
    pane("labo"),
    [0.5, 0.95],
    async () => {
      await page.waitForTimeout(200)
      await page.screenshot({ path: "test-results/glisser-ecran.png" })
    },
  )
  await expect.poll(async () => (await started(page)).length).toBe(3)
  await page.evaluate(() => window.emit({ type: "connected" }))
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 50 0 50 50", "web10 50 50 50 50", "web2 0 0 50 100"])
  await expect(pane("web10").locator(".xterm-helper-textarea")).toBeFocused()

  // Déjà ouverte, elle vient au lieu de se connecter à nouveau ; au milieu, elles s'échangent.
  await dropAt(
    page,
    saved.getByRole("button", { name: /^web10/ }),
    pane("web2"),
    [0.5, 0.5],
  )
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 50 0 50 50", "web10 0 0 50 100", "web2 50 50 50 50"])

  // Par son en-tête, et sans perdre son affichage ni sa connexion.
  await dropAt(page, pane("labo").locator("header"), pane("web10"), [0.05, 0.5])
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 0 25 100", "web10 25 0 25 100", "web2 50 0 50 100"])
  await expect(pane("labo").locator(".xterm-rows")).toContainText("affichage")
  expect(await started(page)).toHaveLength(3)
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/trois-colonnes.png" })

  // Échap abandonne et rend l'écran.
  await row("web2").hover()
  await page.mouse.down()
  await page.mouse.move(500, 300, { steps: 5 })
  await expect(page.locator("[data-slot=drop-preview]")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator("[data-slot=drop-preview]")).toHaveCount(0)
  await page.mouse.up()
  await pane("web10").locator(".xterm-screen").click()
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")

  // Sur la session qui la montre déjà, on en ouvre une seconde.
  await dropAt(
    page,
    saved.getByRole("button", { name: /^web10/ }),
    pane("web10"),
    [0.5, 0.95],
  )
  await expect.poll(async () => (await started(page)).length).toBe(4)
})

test("glisser une session sur un formulaire l'affiche", async ({ page }) => {
  await openTwo(page)
  await page.keyboard.press("Control+Shift+T")
  const row = page
    .getByRole("region", { name: "Sessions ouvertes" })
    .getByRole("button", { name: "Connectée web2" })
  await dropAt(page, row, page.locator("main"), [0.5, 0.5])
  await expect(shown(page)).toContainText("web2")
  await expect(terminalInput(page)).toBeFocused()
})

test("le clic droit déplace une session d'une colonne à l'autre", async ({
  page,
}) => {
  await openTwo(page)
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  const saved = page.getByRole("region", { name: "Sessions enregistrées" })
  const pane = (name: string) => page.getByRole("region", { name, exact: true })
  const item = (name: string) => page.getByRole("menuitem", { name })
  const choose = async (target: Locator, name: string) => {
    await target.click({ button: "right" })
    await item(name).click()
    await expect(page.getByRole("menu")).toHaveCount(0)
  }
  const row = (name: string) =>
    open.getByRole("button", { name: `Connectée ${name}` })
  const input = (name: string) => pane(name).locator(".xterm-helper-textarea")

  // Seule à l'écran, elle n'a nulle part où aller.
  await row("labo").click({ button: "right" })
  await expect(item("Déplacer à droite")).toBeDisabled()
  await page.keyboard.press("Escape")

  await choose(row("web2"), "Afficher à gauche")
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 50 0 50 100", "web2 0 0 50 100"])
  await choose(row("web2"), "Déplacer à droite")
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 0 50 100", "web2 50 0 50 100"])
  await expect(input("web2")).toBeFocused()

  // Depuis son en-tête.
  await pane("labo").locator("header").click({ button: "right" })
  await expect(item("Déplacer à gauche")).toBeDisabled()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/menu-colonnes.png" })
  await item("Déplacer en bas").click()
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 50 100 50", "web2 0 0 100 50"])
  await expect(input("labo")).toBeFocused()

  // Une session enregistrée.
  await saved.getByRole("button", { name: "Prod", exact: true }).click()
  await saved.getByRole("button", { name: "Web", exact: true }).click()
  await choose(saved.getByRole("button", { name: /^web10/ }), "Ouvrir à droite")
  await expect.poll(async () => (await started(page)).length).toBe(3)
  await page.evaluate(() => window.emit({ type: "connected" }))
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 50 50 50", "web10 50 0 50 100", "web2 0 0 50 50"])

  // Retirée de l'écran, elle reste ouverte et peut y revenir.
  await choose(pane("web10").locator("header"), "Retirer de l'écran")
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 50 100 50", "web2 0 0 100 50"])
  await expect(input("labo")).toBeFocused()
  await row("web10").click()
  await expect.poll(() => panes(page)).toEqual(["web10 0 0 100 100"])
  await choose(row("web10"), "Afficher à gauche")
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 50 50 50 50", "web10 0 0 50 100", "web2 50 0 50 50"])
  expect(await started(page)).toHaveLength(3)

  // En fermer une laisse les autres ensemble.
  await page.keyboard.press("Control+Shift+W")
  await expect
    .poll(() => panes(page))
    .toEqual(["labo 0 50 100 50", "web2 0 0 100 50"])
})

test("la limite entre deux sessions se tire", async ({ page }) => {
  await openTwo(page)
  await page.keyboard.press("Control+Shift+D")
  const divider = page.getByRole("separator", { name: "Largeur des colonnes" })
  const size = () => divider.getAttribute("aria-valuenow")
  const columns = () =>
    page.evaluate(() =>
      Number(
        window.calls.findLast((c) => c.command === "resize")?.args.cols ?? 0,
      ),
    )
  expect(await size()).toBe("50")
  const box = await divider.boundingBox()
  if (!box) throw new Error("limite absente")
  await page.mouse.move(box.x + 4, 300)
  await page.mouse.down()
  await page.mouse.move(box.x - 200, 300, { steps: 5 })
  await page.mouse.up()
  expect(Number(await size())).toBeLessThan(35)
  // Le terminal suit et garde le clavier.
  await expect.poll(columns).toBeGreaterThan(0)
  await page.keyboard.type("ls")
  await expect.poll(() => sent(page)).toBe("ls")
  await divider.dblclick()
  expect(await size()).toBe("50")
  await divider.focus()
  await page.keyboard.press("ArrowRight")
  expect(await size()).toBe("52")
})

test("une question de l'autre côté dit de quel serveur elle vient", async ({
  page,
}) => {
  await openTwo(page)
  await page.keyboard.press("Control+Shift+D")
  await expect(page.locator(".xterm:visible")).toHaveCount(2)
  const [left] = await page.locator(".xterm-screen:visible").all()
  await left?.click()
  await expect(shown(page)).toHaveAccessibleName(/Connectée/)
  await page.evaluate(() =>
    window.emit({
      type: "secret",
      id: 1,
      label: "Mot de passe",
      refused: false,
      canRemember: false,
    }),
  )
  await expect(page.getByRole("dialog")).toBeVisible()
  // Le dialogue cache le reste aux lecteurs d'écran : pas de recherche par rôle.
  await expect(
    page.locator("[aria-current] [aria-label='Réponse attendue']"),
  ).toBeVisible()
})

test("un collage de plusieurs lignes demande confirmation", async ({
  page,
}) => {
  await connect(page)
  await page.evaluate(() => {
    window.clipboard = "echo un\necho deux"
  })
  await page.locator(".xterm-screen").click()
  await page.keyboard.press("Control+v")
  await expect(page.getByText("Coller 2 lignes ?")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/collage.png" })
  await page.keyboard.press("Escape")
  await expect(page.getByText("Coller 2 lignes ?")).toBeHidden()
  expect(await sent(page)).toBe("")
  await page.keyboard.press("Control+v")
  await page.getByRole("button", { name: "Coller" }).click()
  await expect.poll(() => sent(page)).toBe("echo un\recho deux")
})

test("les liens s'ouvrent avec Ctrl+clic seulement", async ({ page }) => {
  await connect(page)
  await page.evaluate(() =>
    window.output(
      [
        "\x1b[1;32mbob@demo-web\x1b[0m:\x1b[1;34m~/site\x1b[0m$ npm run dev",
        "  \x1b[32m➜\x1b[0m  Local: \x1b[36mhttp://localhost:3000/\x1b[0m",
        "  \x1b]8;;https://example.com/doc\x07documentation\x1b]8;;\x07",
        "\x1b[33m[attention]\x1b[0m café, 漢字, ┌─┐ │ └─┘",
        "\x1b[1;32mbob@demo-web\x1b[0m:\x1b[1;34m~/site\x1b[0m$ ",
      ].join("\r\n"),
    ),
  )
  await page.waitForTimeout(200)
  const url = await cell(page, 1, 20)
  await page.mouse.move(url.x, url.y)
  await expect(page.getByText("Ctrl+clic")).toBeVisible()
  await page.screenshot({ path: "test-results/terminal.png" })
  await page.mouse.click(url.x, url.y)
  expect(await opened(page)).toEqual([])
  await page.keyboard.down("Control")
  await page.mouse.click(url.x, url.y)
  await expect.poll(() => opened(page)).toEqual(["http://localhost:3000/"])
  await expect(page.getByText("Tunnel ouvert : 127.0.0.1:3000")).toBeVisible()

  const hidden = await cell(page, 2, 5)
  await page.mouse.move(hidden.x, hidden.y)
  await expect(page.getByText("https://example.com/doc")).toBeVisible()
  await page.mouse.click(hidden.x, hidden.y)
  await expect.poll(() => opened(page)).toHaveLength(2)
  await page.keyboard.up("Control")
})

test("le volume affiché est accusé, la session se ferme", async ({ page }) => {
  await connect(page)
  await page.evaluate(() => {
    for (let i = 0; i < 40; i++) window.output("x".repeat(100_000))
  })
  const acknowledged = () =>
    page.evaluate(() =>
      window.calls
        .filter((c) => c.command === "acknowledge")
        .reduce((sum, c) => sum + Number(c.args.bytes), 0),
    )
  await expect.poll(acknowledged).toBeGreaterThan(4_000_000 - 128 * 1024)

  await openAbout(page)
  await expect(page.getByText("412 ms")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/mesures.png" })
  await page.keyboard.press("Escape")

  await page.getByRole("button", { name: "Déconnecter" }).click()
  await expect(page.locator(".xterm")).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls.some((call) => call.command === "end_session"),
      ),
    )
    .toBe(true)
})

/** Coupe la connexion, clique sur « Reconnecter » et attend la nouvelle session. */
async function cutAndReconnect(page: Page) {
  const before = (await started(page)).length
  await page.evaluate(() =>
    window.emit({ type: "closed", status: null, lost: true }),
  )
  await expect(page.getByText("Connexion coupée")).toBeVisible()
  await page.getByRole("button", { name: "Reconnecter" }).click()
  await expect.poll(() => started(page)).toHaveLength(before + 1)
}

const screen = async (page: Page) =>
  (await page.locator(".xterm-rows").innerText()).replaceAll("\u00a0", " ")

test("se reconnecter garde l'affichage et remet le terminal d'aplomb", async ({
  page,
}) => {
  await connect(page)
  // Coupé en plein tmux : second écran, souris et collage encadré actifs, séquence incomplète.
  await page.evaluate(() =>
    window.output(
      "résultat précieux\r\n$ tmux\x1b[?1049h\x1b[?1000;1006;2004h\x1b[31mtmux\x1b[3",
    ),
  )
  await expect.poll(() => screen(page)).toContain("tmux")
  await cutAndReconnect(page)

  await page.evaluate(() => {
    window.emit({ type: "connected" })
    window.output("bob@demo-web:~$ ")
  })
  await expect.poll(() => screen(page)).toContain("bob@demo-web:~$")
  expect(await screen(page)).toMatch(
    /résultat précieux[\s\S]*Reconnexion[\s\S]*bob@demo-web/,
  )
  await page.screenshot({ path: "test-results/reconnexion.png" })

  // Le moniteur mesure la nouvelle session.
  await expect(page.getByText("Mesures en attente…")).toBeVisible()
  const watched = await page.evaluate(() => {
    const last = (command: string) =>
      window.calls.filter((c) => c.command === command).at(-1)?.args
    return [
      last("start_session")?.id === last("set_monitor")?.id,
      last("set_monitor")?.visible,
    ]
  })
  expect(watched).toEqual([true, true])

  // La souris sélectionne à nouveau au lieu d'être envoyée au serveur.
  await select(page, 0, 0, 7)
  await page.keyboard.press("Control+c")
  await expect
    .poll(() => page.evaluate(() => window.clipboard))
    .toBe("résultat")
  await page.keyboard.press("Control+v")
  await expect.poll(() => sent(page)).toBe("résultat")
})

test("un serveur qui efface l'écran à l'ouverture ne perd rien", async ({
  page,
}) => {
  await connect(page)
  await page.evaluate(() => window.output("résultat précieux\r\n"))
  await cutAndReconnect(page)
  await page.evaluate(() => window.output("\x1b[2J\x1b[HC:\\>"))
  await expect.poll(() => screen(page)).toContain("C:\\>")
  expect(await screen(page)).not.toContain("résultat précieux")
  await page.locator(".xterm-screen").hover()
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, -2000)
      return screen(page)
    })
    .toContain("résultat précieux")
})

test("une reconnexion impossible garde le terminal et dit pourquoi", async ({
  page,
}) => {
  await connect(page)
  await page.evaluate(() => window.output("résultat précieux\r\n"))
  await cutAndReconnect(page)
  await page.evaluate(() =>
    window.emit({ type: "failed", message: "Le serveur ne répond pas" }),
  )
  await expect(page.getByRole("alert")).toHaveText("Le serveur ne répond pas")
  expect(await screen(page)).toContain("résultat précieux")
  await page.screenshot({ path: "test-results/reconnexion-impossible.png" })
  await page.getByRole("button", { name: "Réessayer" }).click()
  await expect(page.getByRole("alert")).toBeHidden()
  await expect.poll(() => started(page)).toHaveLength(3)
  expect(await screen(page)).toContain("résultat précieux")
})

test("une coupure se répare toute seule, un refus arrête les essais", async ({
  page,
}) => {
  await connect(page)
  await page.evaluate(() => window.output("résultat précieux\r\n"))
  const emit = (event: object) => page.evaluate((e) => window.emit(e), event)
  const sessions = async () => (await started(page)).length
  const bar = page.getByRole("contentinfo")

  await emit({ type: "closed", status: null, lost: true })
  await expect(bar.getByText(/coupée, nouvel essai à \d/)).toBeVisible()
  await page.screenshot({ path: "test-results/nouvel-essai.png" })
  await expect.poll(sessions).toBe(2)
  // Serveur encore absent : on réessaie, sans rien ajouter dans le terminal.
  await emit({ type: "failed", message: "Injoignable", temporary: true })
  await expect(page.getByRole("alert")).toBeHidden()
  await expect.poll(sessions).toBe(3)
  await emit({ type: "connected" })
  await expect(
    page.getByRole("img", { name: "Connectée" }).first(),
  ).toBeVisible()
  expect((await screen(page)).match(/Reconnexion/g)).toHaveLength(1)

  // Le retour du réseau n'attend pas la fin du délai.
  await emit({ type: "closed", status: null, lost: true })
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect.poll(sessions, { timeout: 3000 }).toBe(4)
  await emit({ type: "failed", message: "Authentification refusée" })
  await expect(page.getByRole("alert")).toHaveText("Authentification refusée")

  await page.getByRole("button", { name: "Réessayer" }).click()
  await expect.poll(sessions).toBe(5)
  await emit({ type: "connected" })
  await emit({ type: "closed", status: null, lost: true })
  await bar.getByRole("button", { name: "Arrêter" }).click()
  await expect(bar.getByText(/nouvel essai/)).toBeHidden()
  await page.waitForTimeout(1500)
  expect(await sessions()).toBe(5)

  // Quitter le shell n'est pas une coupure.
  await bar.getByRole("button", { name: "Reconnecter" }).click()
  await expect.poll(sessions).toBe(6)
  await emit({ type: "connected" })
  await emit({ type: "closed", status: null })
  await expect(bar.getByText("Session terminée")).toBeVisible()
  await page.waitForTimeout(1500)
  expect(await sessions()).toBe(6)
})

/** Relance JackIn : les sessions enregistrées et les préférences restent. */
async function restart(page: Page) {
  const saved = await page.evaluate(() => window.saved)
  await page.addInitScript((saved) => {
    window.saved = saved
  }, saved)
  await page.reload()
}
/** Un événement pour la session de ce rang, même si une autre s'est ouverte depuis. */
const emitTo = (page: Page, index: number, event: object) =>
  page.evaluate(
    ([index, event]) => {
      const call = window.calls.filter((c) => c.command === "start_session")[
        index
      ]
      const events = call?.args.events as { onmessage: (e: object) => void }
      events.onmessage(event)
    },
    [index, event] as const,
  )

test("les sessions ouvertes se reconnectent au lancement", async ({ page }) => {
  await openTwo(page)
  const hosts = await started(page)
  const open = page.getByRole("region", { name: "Sessions ouvertes" })
  const row = (name: string) => open.getByRole("button", { name })

  await restart(page)
  await expect.poll(() => started(page)).toEqual(hosts)
  await expect(shown(page)).toContainText("web2")
  await expect(terminalInput(page)).toBeFocused()
  await emitTo(page, 0, { type: "connected" })
  await expect(row("Connectée web2")).toBeVisible()
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/reprise.png" })

  // La seconde s'ouvre en arrière-plan : une taille courante, puis la vraie une fois affichée.
  const sizes = () =>
    page.evaluate(() => {
      const last = window.calls.filter((c) => c.command === "start_session")[1]
      const resized = window.calls.findLast(
        (c) => c.command === "resize" && c.args.id === last?.args.id,
      )
      return [last?.args.cols, last?.args.rows, resized?.args.cols]
    })
  expect(await sizes()).toEqual([80, 24, undefined])
  await emitTo(page, 1, { type: "connected" })
  await row("Connectée labo").click()
  await expect.poll(async () => Number((await sizes())[2])).toBeGreaterThan(80)
  await page.evaluate(() => window.output("de retour\r\n"))
  await expect
    .poll(() => page.getByTestId("terminal").locator(".xterm-rows").innerText())
    .toMatch(/de\sretour/)

  // Quittée, une session ne se rouvre pas d'elle-même.
  await emitTo(page, 0, { type: "closed", status: 0 })
  await expect(row("Terminée web2")).toBeVisible()
  await restart(page)
  await expect.poll(() => started(page)).toEqual(hosts.slice(1))
  await expect(shown(page)).toContainText("labo")
  await row("Non connectée web2").click()
  await page.screenshot({ path: "test-results/onglet-repris.png" })
  await expect(page.getByRole("button", { name: "Se connecter" })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect.poll(() => started(page)).toHaveLength(2)
  await expect(open.getByRole("listitem")).toHaveCount(2)
})

test("sans réseau au lancement, la reconnexion se répète", async ({ page }) => {
  await connect(page)
  await restart(page)
  await expect.poll(() => started(page)).toHaveLength(1)
  await emitTo(page, 0, {
    type: "failed",
    message: "Injoignable",
    temporary: true,
  })
  const bar = page.getByRole("contentinfo")
  await expect(
    bar.getByText(/^Connexion impossible, nouvel essai à \d/),
  ).toBeVisible()
  await page.screenshot({ path: "test-results/reprise-sans-reseau.png" })
  await expect.poll(() => started(page)).toHaveLength(2)
  // Un refus arrête les essais, et le lancement suivant ne les reprend pas.
  await emitTo(page, 1, { type: "failed", message: "Authentification refusée" })
  await expect(page.getByRole("alert")).toHaveText("Authentification refusée")
  await restart(page)
  await expect(
    page.getByRole("button", { name: /^Non connectée/ }),
  ).toBeVisible()
  expect(await started(page)).toEqual([])
})

test("la version portable propose de télécharger la nouvelle", async ({
  page,
}) => {
  // `window.name` survit au chargement : l'interface pose la question dès son lancement.
  await page.addInitScript(() => {
    window.name = "portable"
  })
  await fakeBackend(page)
  await page.evaluate(() => window.fire("update-ready", "0.9.0"))
  await page.getByRole("button", { name: "Télécharger la 0.9.0" }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls.some((call) => call.command === "install_update"),
      ),
    )
    .toBe(true)
})

test("un champ déjà rempli propose encore tous ses choix", async ({ page }) => {
  await fakeBackend(page)
  await page.getByRole("button", { name: "Importer depuis MobaXterm" }).click()
  await expect(page.getByText(/^4 sessions importées/)).toBeVisible()
  const folder = page.getByLabel("Dossier", { exact: true })
  const options = page.getByRole("option")
  await folder.click()
  const all = await options.count()
  expect(all).toBeGreaterThan(1)
  await options.filter({ hasText: /^Tests$/ }).click()
  await expect(folder).toHaveValue("Tests")
  await folder.click()
  await expect(options).toHaveCount(all)
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/dossiers-proposes.png" })
  await page.keyboard.press("Escape")

  // La clé par défaut remplit le champ : les autres restent proposées.
  const key = page.getByLabel("Clé privée", { exact: true })
  await expect(key).not.toHaveValue("")
  await key.click()
  await expect(options).toHaveCount(
    await page.evaluate(() => window.keys.length),
  )
})

test("un tunnel impossible est expliqué", async ({ page }) => {
  await connect(page)
  await page.evaluate(() => {
    window.refusal = "Rien ne répond sur localhost:3000 côté serveur"
    window.output("http://localhost:3000/")
  })
  await page.waitForTimeout(200)
  const url = await cell(page, 0, 10)
  await page.mouse.move(url.x, url.y)
  await page.keyboard.down("Control")
  await page.mouse.click(url.x, url.y)
  await page.keyboard.up("Control")
  await expect(
    page.getByText("Rien ne répond sur localhost:3000"),
  ).toBeVisible()
  await expect(page.getByText("Tunnel ouvert")).toBeHidden()
})

test("la barre de titre montre la session et pilote la fenêtre", async ({
  page,
}) => {
  await connect(page)
  const bar = page.getByRole("banner")
  await expect(bar.getByText("bob@demo-web:2222")).toBeVisible()

  // Sous Windows, une fenêtre posée sur les boutons reçoit la souris : il lui faut leur taille.
  const area = await bar.locator("div:has(> button)").boundingBox()
  const placed = await page.evaluate(
    () =>
      window.calls.findLast((c) => c.command === "place_window_buttons")?.args,
  )
  expect(placed).toEqual({ width: area?.width, height: area?.height })
  expect((area?.x ?? 0) + (area?.width ?? 0)).toBe(1200)
  await page.evaluate(() => window.fire("window-button-hover", "close"))
  await expect(bar.getByLabel("Fermer la fenêtre")).toHaveAttribute(
    "data-hovered",
  )
  await page.waitForTimeout(200)
  await page.screenshot({ path: "test-results/barre-de-titre.png" })
  await page.evaluate(() => window.fire("window-button-hover", null))
  await expect(bar.locator("[data-hovered]")).toHaveCount(0)

  await bar.getByLabel("Agrandir la fenêtre").click()
  await page.evaluate(() => {
    window.maximized = true
    window.dispatchEvent(new Event("resize"))
  })
  await bar.getByLabel("Restaurer la fenêtre").click()
  await bar.getByLabel("Réduire la fenêtre").click()
  await bar.getByLabel("Fermer la fenêtre").click()
  const pressed = await page.evaluate(() =>
    window.calls
      .filter((c) => c.command === "press_window_button")
      .map((c) => c.args.button),
  )
  expect(pressed).toEqual(["maximize", "maximize", "minimize", "close"])
  await page.mouse.click(300, 18)
  await expect(page.locator(".xterm-helper-textarea")).toBeFocused()

  // Attraper la fenêtre pendant une question n'y répond pas.
  await page.evaluate(() =>
    window.emit({ type: "secret", id: 6, label: "Code", refused: false }),
  )
  const code = page.getByLabel("Code")
  await code.fill("12")
  await page.mouse.click(300, 18)
  await expect(code).toBeFocused()
  await page.mouse.click(300, 700)
  await expect(code).toBeHidden()
  expect(await answers(page)).toEqual([
    { id: 6, answers: null, remember: false },
  ])
})

test("le journal s'ouvre depuis À propos", async ({ page }) => {
  await fakeBackend(page)
  await openAbout(page)
  await page.getByRole("button", { name: "Ouvrir le journal" }).click()
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.calls.some((call) => call.command === "show_journal"),
      ),
    )
    .toBe(true)
})

test("À propos écrit le débit en français, et la palette y mène", async ({
  page,
}) => {
  await connect(page)
  // Le débit se mesure sur un flux continu, d'au moins 250 ms.
  await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) {
      window.output("a".repeat(2_000))
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  })
  await page.keyboard.press("Control+k")
  await page.getByLabel("Session ou action").fill("mesures")
  await page.keyboard.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Réglages" })
  await expect(dialog.getByRole("tab", { name: "À propos" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(dialog.getByText(/^\d+(,\d+)?\sKo\/s$/)).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/a-propos.png" })

  // Rien à rétablir ici ; la recherche répond sans faire défiler l'onglet.
  const reset = dialog.getByRole("button", { name: "Tout rétablir" })
  await expect(reset).toBeHidden()
  await dialog.getByRole("button", { name: /^Rechercher une mise/ }).click()
  await expect(dialog.getByText("JackIn est à jour.")).toBeInViewport({
    ratio: 1,
  })
  await dialog.getByRole("tab", { name: "Terminal" }).click()
  await expect(reset).toBeVisible()
})

test("dans une fenêtre étroite, la barre d'état reste sur une ligne", async ({
  page,
}) => {
  await page.setViewportSize({ width: 720, height: 480 })
  await connect(page)
  await page.evaluate(() => {
    window.fire("update-ready", "0.6.0")
    window.emit({ type: "closed", status: 130 })
  })
  const bar = page.getByRole("contentinfo")
  await expect(bar.getByRole("button", { name: /^Installer/ })).toBeVisible()
  await page.screenshot({ path: "test-results/barre-etroite.png" })
  const message = bar.getByText("Session terminée (code 130)")
  // Une ligne de `text-xs` fait 16 px.
  expect((await message.boundingBox())?.height).toBeLessThan(20)
  await expect(bar.getByRole("button", { name: "Fermer" })).toBeInViewport({
    ratio: 1,
  })
  // L'adresse n'y tient plus : entière dans la barre de titre, plutôt qu'une lettre ici.
  await expect(bar.getByText("bob@demo-web:2222")).toBeHidden()
  await expect(
    page.getByRole("banner").getByText("bob@demo-web:2222"),
  ).toBeVisible()
})

test("sans effets d'animation dans Windows, rien ne se joue", async ({
  page,
}) => {
  await fakeBackend(page)
  await expect(page.getByLabel("Serveur")).toBeFocused()
  await expect(page.locator("#splash")).not.toBeAttached()
})

test.describe("animation de lancement", () => {
  test.use({ reducedMotion: "no-preference" })

  test("elle s'ouvre sur l'interface et disparaît", async ({ page }) => {
    // Relevé dans la page : sur une machine lente, tout peut être joué avant le premier contrôle.
    await page.addInitScript(() => {
      new MutationObserver((_, observer) => {
        const splash = document.getElementById("splash")
        if (splash?.dataset.open === undefined) return
        observer.disconnect()
        document.documentElement.dataset.opened = String(
          document.querySelector("form") !== null,
        )
      }).observe(document, { attributes: true, subtree: true })
    })
    await fakeBackend(page)
    await expect(page.locator("#splash")).not.toBeAttached()
    await expect(page.locator("html")).toHaveAttribute("data-opened", "true")
    await expect(page.getByLabel("Serveur")).toBeFocused()
  })

  test("elle ne fait attendre ni le clavier ni la souris", async ({ page }) => {
    // Ralentie à l'extrême : seul un geste peut l'écarter.
    await page.route("**/*.css", async (route) => {
      const response = await route.fetch()
      const body = `${await response.text()}
        #splash * { animation-duration: 10min !important }`
      await route.fulfill({ response, body })
    })
    await fakeBackend(page)
    const splash = page.locator("#splash")
    await expect(splash).toBeVisible()
    await page.keyboard.type("demo")
    await expect(splash).not.toBeAttached()
    await expect(page.getByLabel("Serveur")).toHaveValue("demo")

    await page.reload()
    await expect(splash).toBeVisible()
    await page.getByRole("button", { name: "Barre latérale" }).click()
    await expect(splash).not.toBeAttached()
    await expect(page.getByRole("navigation")).toBeHidden()
  })
})

/** Gestes reçus par le Bureau à distance : genre, puis trois valeurs. */
const gestures = (page: Page) =>
  page.evaluate(() => {
    const bytes = window.calls
      .filter((c) => c.command === "gestures")
      .flatMap((c) => c.args.bytes as number[])
    const values = [...new Uint16Array(Uint8Array.from(bytes).buffer)]
    return Array.from({ length: values.length / 4 }, (_, i) =>
      values.slice(i * 4, i * 4 + 4).join(" "),
    )
  })

async function openDesktop(page: Page) {
  await fakeBackend(page)
  await page.getByRole("radio", { name: "Bureau à distance" }).click()
  await page.getByLabel("Serveur").fill("win")
  await page.getByLabel("Utilisateur").fill("CORP\\bob")
  await page.getByLabel("Nom", { exact: true }).fill("compta")
}

test("un Bureau à distance s'enregistre et s'ouvre dans la fenêtre", async ({
  page,
}) => {
  await openDesktop(page)
  // Rien de ce qui ne vaut qu'en SSH.
  await expect(page.getByRole("button", { name: "Tester" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /bastion/ })).toHaveCount(0)
  await expect(page.getByLabel("Port", { exact: true })).toHaveValue("3389")
  await page
    .getByLabel("Programme de démarrage")
    .fill("psm /u root /a db /c PSM-SSH")
  await page.getByRole("checkbox", { name: /NLA/ }).click()
  await page.getByRole("checkbox", { name: /presse-papiers/ }).click()
  await page.screenshot({ path: "test-results/formulaire-rdp.png" })
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "paint" in window)
  const start = await page.evaluate(
    () => window.calls.find((c) => c.command === "start_screen")?.args,
  )
  expect(start?.session).toMatchObject({
    name: "compta",
    host: "win",
    port: 3389,
    user: "CORP\\bob",
    auth: { kind: "password" },
    jumps: [],
    rdp: {
      nla: false,
      program: "psm /u root /a db /c PSM-SSH",
      clipboard: false,
    },
  })
  const screen = page.getByTestId("screen")
  const area = await screen.locator("..").boundingBox()
  const size = start?.size as { width: number; height: number; scale: number }
  expect(size.width % 2).toBe(0)
  expect(Math.abs(size.width - (area?.width ?? 0))).toBeLessThan(2)
  expect(size.scale).toBe(100)

  await page.evaluate(() =>
    window.emit({
      type: "certificate",
      id: 3,
      host: "win",
      port: 3389,
      fingerprint: "AA:BB:CC",
      known: null,
    }),
  )
  await expect(page.getByText("AA:BB:CC")).toBeVisible()
  await page.getByRole("button", { name: "Faire confiance" }).click()
  // Changé depuis : l'ancienne empreinte s'affiche aussi.
  await page.evaluate(() =>
    window.emit({
      type: "certificate",
      id: 4,
      host: "win",
      port: 3389,
      fingerprint: "DD:EE:FF",
      known: "AA:BB:CC",
    }),
  )
  await expect(page.getByText("a changé")).toBeVisible()
  await expect(page.getByText("AA:BB:CC")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/certificat.png" })
  await page.getByRole("button", { name: "Accepter le nouveau" }).click()
  expect(await answers(page)).toEqual([
    { id: 3, answers: [], remember: false },
    { id: 4, answers: [], remember: false },
  ])

  // La première image tarde, le temps que Windows ouvre la session : l'écran a déjà la bonne taille,
  // et la redemander ferait tout rouvrir.
  await page.evaluate(() => window.emit({ type: "connected" }))
  await page.waitForTimeout(600)
  expect((await gestures(page)).filter((g) => g.startsWith("6 "))).toEqual([])

  await page.evaluate(({ width, height }) => {
    window.paint([width, height], [0, 0, width, height], [0, 90, 158, 255])
    window.paint([width, height], [100, 50, 20, 10], [255, 0, 0, 255])
  }, size)
  const pixel = (x: number, y: number) =>
    screen.evaluate(
      (canvas, [x, y]) => [
        ...((canvas as HTMLCanvasElement)
          .getContext("2d")
          ?.getImageData(x, y, 1, 1).data ?? []),
      ],
      [x, y],
    )
  await expect.poll(() => pixel(110, 55)).toEqual([255, 0, 0, 255])
  expect(await pixel(99, 55)).toEqual([0, 90, 158, 255])
  await page.screenshot({ path: "test-results/bureau.png" })
  // Chaque image dessinée en laisse partir une autre.
  await expect
    .poll(async () => (await gestures(page)).filter((g) => g === "0 0 0 0"))
    .toHaveLength(2)

  // Le moniteur et la recherche ne valent que pour un terminal.
  await page.keyboard.press("Control+Shift+F")
  await expect(page.getByLabel("Rechercher dans le terminal")).toHaveCount(0)
})

test("un Bureau à distance rouvert en arrière-plan a déjà sa taille", async ({
  page,
}) => {
  await connect(page)
  await page.keyboard.press("Control+Shift+T")
  await page.getByRole("radio", { name: "Bureau à distance" }).click()
  await page.getByLabel("Serveur").fill("win")
  await page.getByLabel("Utilisateur").fill("bob")
  await page.getByRole("button", { name: "Se connecter" }).click()
  const size = () =>
    page.evaluate(
      () => window.calls.find((c) => c.command === "start_screen")?.args.size,
    )
  await expect.poll(size).toBeTruthy()
  const shown = await size()
  await restart(page)
  await expect(page.getByTestId("terminal")).toBeVisible()
  await expect.poll(size).toEqual(shown)
})

test("la souris et le clavier vont au Bureau à distance", async ({ page }) => {
  await openDesktop(page)
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "paint" in window)
  const screen = page.getByTestId("screen")
  await page.evaluate(() => {
    const start = window.calls.find((c) => c.command === "start_screen")
    const size = start?.args.size as { width: number; height: number }
    window.emit({ type: "connected" })
    window.paint(
      [size.width, size.height],
      [0, 0, size.width, size.height],
      [0, 0, 0, 255],
    )
  })
  await expect(screen).toBeFocused()
  await screen.click({ position: { x: 30, y: 40 } })
  // La touche physique : le serveur lui donne sa lettre selon la disposition du PC.
  await page.keyboard.press("KeyQ")
  // F5 et Ctrl+F ne rechargent ni ne cherchent dans la page.
  await page.keyboard.press("F5")
  await page.mouse.wheel(0, 120)
  await expect
    .poll(() => gestures(page))
    .toEqual(
      expect.arrayContaining([
        "2 30 40 0",
        "3 0 1 0",
        "3 0 0 0",
        "7 0 0 0",
        "1 16 1 0",
        "1 16 0 0",
        "1 63 1 0",
        // -120 sur seize bits.
        "4 65416 1 0",
      ]),
    )

  // Windows garde Ctrl+Alt+Suppr : Ctrl+Alt+Fin ou la palette l'envoient.
  const cad = async () =>
    (await gestures(page)).filter((g) => g === "1 57427 1 0").length
  await page.keyboard.press("Control+Alt+End")
  await expect.poll(cad).toBe(1)
  // Le texte copié entre-temps est proposé à chaque retour sur l'écran.
  const offers = () =>
    page.evaluate(
      () => window.calls.filter((c) => c.command === "offer_clipboard").length,
    )
  const offered = await offers()
  expect(offered).toBeGreaterThan(0)
  await page.keyboard.press("Control+k")
  await page.keyboard.type("suppr")
  await page.keyboard.press("Enter")
  await expect.poll(cad).toBe(2)
  await expect(screen).toBeFocused()
  expect(await offers()).toBe(offered + 1)
  // En partant dans la palette, le clavier a relâché Ctrl.
  expect(await gestures(page)).toContain("5 0 0 0")
})

test("un Bureau à distance partage l'écran, puis dit pourquoi il se ferme", async ({
  page,
}) => {
  await openDesktop(page)
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "paint" in window)
  await page.evaluate(() => {
    window.emit({ type: "connected" })
    window.paint([800, 600], [0, 0, 800, 600], [0, 90, 158, 255])
  })
  const desktops = page.getByRole("region", { name: "compta", exact: true })
  await page.keyboard.press("Control+Shift+D")
  await expect(desktops).toHaveCount(2)
  // Le premier prend la moitié de la place.
  await expect
    .poll(async () =>
      (await gestures(page)).some((g) => /^6 \d+ \d+ 100$/.test(g)),
    )
    .toBe(true)
  await page.evaluate(() =>
    window.emit({
      type: "closed",
      status: null,
      lost: false,
      message: "Session reprise depuis un autre poste",
    }),
  )
  await expect(
    page.getByRole("contentinfo").getByText("depuis un autre poste"),
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Reconnecter" })).toBeVisible()

  // Fermée, elle se ferme aussi dans Rust.
  await page.getByRole("button", { name: "Fermer", exact: true }).click()
  await expect(desktops).toHaveCount(1)
  const ended = await page.evaluate(
    () => window.calls.filter((c) => c.command === "end_screen").length,
  )
  expect(ended).toBe(1)
})

const order = (id: number, more = {}) => ({
  id,
  server: "demo-web",
  address: "bob@demo-web:2222",
  command: "df -h",
  agent: "claude-code",
  seconds: 60,
  ...more,
})

test("l'accès des agents s'ouvre dans les réglages", async ({ page }) => {
  await fakeBackend(page)
  const asked = () =>
    page.evaluate(() =>
      window.calls
        .filter((c) => c.command === "set_agents")
        .map(({ args }) => [args.enabled, args.renew]),
    )
  // Fermé tant que personne ne l'a demandé.
  await expect.poll(asked).toEqual([[false, false]])
  await page.getByRole("button", { name: "Réglages" }).click()
  const settings = page.getByRole("dialog", { name: "Réglages" })
  await settings.getByRole("tab", { name: "Agents" }).click()
  await expect(settings.getByText("127.0.0.1:47822")).toBeHidden()
  await settings.getByRole("switch", { name: /agents/ }).click()
  await settings.getByRole("button", { name: "Copier la commande" }).click()
  await expect(settings.getByText("Commande copiée.")).toBeVisible()
  const clipboard = () => page.evaluate(() => window.clipboard)
  expect(await clipboard()).toBe(
    'claude mcp add --scope user --transport http jackin http://127.0.0.1:47822/mcp --header "Authorization: Bearer secret"',
  )
  // Le jeton ne s'affiche pas : l'écran peut être partagé.
  await expect(settings.getByText("secret")).toBeHidden()
  await page.screenshot({ path: "test-results/agents.png" })

  await settings.getByRole("button", { name: "Changer" }).click()
  await expect(settings.getByText("Jeton changé.")).toBeVisible()
  await settings
    .getByRole("button", { name: "Copier la configuration" })
    .click()
  await expect.poll(clipboard).toContain("Bearer neuf")
  await settings.getByRole("switch", { name: /agents/ }).click()
  await expect(settings.getByText("127.0.0.1:47822")).toBeHidden()
  expect(await asked()).toEqual([
    [false, false],
    [true, false],
    [true, true],
    [false, false],
  ])
})

test("une commande d'agent attend un vrai accord", async ({ page }) => {
  await connect(page)
  await page.locator(".xterm-screen").click()
  const command = "cd /srv/app\ngit pull\nsystemctl restart app"
  await page.evaluate(
    (o) => window.fire("agent-order", o),
    order(70, { command }),
  )
  const dialog = page.getByRole("dialog", {
    name: "Exécuter cette commande sur demo-web ?",
  })
  const run = dialog.getByRole("button", { name: "Exécuter" })
  // Ce qui était tapé dans le terminal ne répond pas à sa place.
  await expect(run).toBeDisabled()
  await expect(dialog.getByText("git pull")).toBeFocused()
  await expect(run).toBeEnabled()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Space")
  await run.focus()
  await page.keyboard.press("Enter")
  await page.keyboard.press("Space")
  await expect(dialog.getByText("bob@demo-web:2222")).toBeVisible()
  await expect(dialog.getByText("« claude-code »")).toBeVisible()
  expect(await answers(page)).toEqual([])
  await page.screenshot({ path: "test-results/commande-agent.png" })

  // La suivante repart d'un bouton inactif : un double clic n'en accepte pas deux.
  await page.evaluate((o) => window.fire("agent-order", o), order(71))
  await expect(dialog.getByText("1 autre demande en attente.")).toBeVisible()
  await run.dblclick()
  await expect(dialog.getByText("df -h")).toBeVisible()
  expect(await answers(page)).toEqual([
    { id: 70, answers: [], remember: false },
  ])
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  expect((await answers(page)).at(-1)).toEqual({
    id: 71,
    answers: null,
    remember: false,
  })
})

test("la fin d'une longue commande d'agent doit être vue", async ({ page }) => {
  await connect(page)
  const command = `df -h${"\n".repeat(40)}rm -rf /srv/app`
  await page.evaluate(
    (o) => window.fire("agent-order", o),
    order(75, { command }),
  )
  const dialog = page.getByRole("dialog", { name: /Exécuter cette commande/ })
  const run = dialog.getByRole("button", { name: "Exécuter" })
  await expect(dialog.getByText("La commande continue plus bas")).toBeVisible()
  await expect(run).toBeDisabled()
  await page.keyboard.press("Control+Enter")
  expect(await answers(page)).toEqual([])
  await page.keyboard.press("End")
  await expect(run).toBeEnabled()
  await page.keyboard.press("Control+Enter")
  await expect(dialog).toBeHidden()
  expect(await answers(page)).toEqual([
    { id: 75, answers: [], remember: false },
  ])
})

test("une commande que l'agent n'attend plus disparaît", async ({ page }) => {
  await connect(page)
  await page.evaluate((o) => window.fire("agent-order", o), order(80))
  const dialog = page.getByRole("dialog", { name: /Exécuter cette commande/ })
  await expect(dialog).toBeVisible()
  await page.evaluate(() => window.fire("agent-withdrawn", 80))
  await expect(dialog).toBeHidden()
  expect(await answers(page)).toEqual([])
})

test("un agent lit le terminal de la session demandée", async ({ page }) => {
  await connect(page)
  await page.evaluate(() => window.output("bonjour\r\nerreur 500\r\n"))
  await expect(page.locator(".xterm-rows, .xterm-screen").first()).toBeVisible()
  const read = (known: boolean, id: number) =>
    page.evaluate(
      ([known, id]) => {
        const start = window.calls.find((c) => c.command === "start_session")
        const session = known ? start?.args.id : "autre"
        window.fire("agent-read", { id, session })
      },
      [known, id] as const,
    )
  await read(false, 90)
  await expect
    .poll(async () => {
      await read(true, 91)
      return JSON.stringify((await answers(page)).at(-1))
    })
    .toContain("bonjour\\r\\nerreur 500")
  expect((await answers(page)).every(({ id }) => id === 91)).toBe(true)
})
