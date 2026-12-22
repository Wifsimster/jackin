import { expect, type Page, test } from "@playwright/test"

type Call = { command: string; args: Record<string, unknown> }
declare global {
  interface Window {
    calls: Call[]
    clipboard: string
    output: (text: string) => void
    emit: (event: unknown) => void
  }
}

/** Remplace Rust : l'interface tourne telle quelle, seules les commandes sont simulées. */
async function fakeBackend(page: Page) {
  await page.addInitScript(() => {
    type FakeChannel = { onmessage: (message: unknown) => void }
    window.calls = []
    window.clipboard = ""
    let callback = 0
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
        case "default_key":
          return "C:\\Users\\bob\\.ssh\\id_ed25519"
        case "read_clipboard":
          return window.clipboard
        case "write_clipboard":
          window.clipboard = String(args.text)
          return null
        case "open_link":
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
        invoke,
        transformCallback: () => ++callback,
        unregisterCallback: () => {},
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    })
  })
  await page.goto("/")
}

const sent = (page: Page) =>
  page.evaluate(() =>
    window.calls
      .filter((call) => call.command === "send_input")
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
  await expect(page.getByText("bob@demo-web:2222")).toBeVisible()
}

/** Position d'une cellule du terminal, ligne et colonne à partir de 0. */
async function cell(page: Page, row: number, column: number) {
  const box = await page.locator(".xterm-screen").boundingBox()
  if (!box) throw new Error("terminal absent")
  const size = await page.evaluate(() => {
    const start = window.calls.find((c) => c.command === "start_session")
    return start?.args.request as { cols: number; rows: number }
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

test("connexion, empreinte et saisie", async ({ page }) => {
  await fakeBackend(page)
  await expect(page.getByLabel("Clé privée")).toHaveValue(/id_ed25519$/)
  await page.screenshot({ path: "test-results/formulaire.png" })
  await page.getByLabel("Serveur").fill("bob@demo-web:2222")
  await page.getByRole("radio", { name: "Mot de passe" }).click()
  await page.getByRole("textbox", { name: "Mot de passe" }).fill("s3cret")
  await page.getByRole("button", { name: "Se connecter" }).click()
  await page.waitForFunction(() => "emit" in window)
  const request = await page.evaluate(
    () => window.calls.find((c) => c.command === "start_session")?.args.request,
  )
  expect(request).toMatchObject({
    host: "demo-web",
    port: 2222,
    user: "bob",
    auth: { kind: "password", password: "s3cret" },
  })
  const stored = await page.evaluate(() => JSON.stringify(localStorage))
  expect(stored).not.toContain("s3cret")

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
  const answer = await page.evaluate(
    () => window.calls.find((c) => c.command === "answer_prompt")?.args,
  )
  expect(answer).toEqual({ id: 5, answers: [] })

  await page.evaluate(() => window.emit({ type: "connected" }))
  await page.locator(".xterm-screen").click()
  await page.keyboard.type("ls -l")
  await page.keyboard.press("Enter")
  await expect.poll(() => sent(page)).toBe("ls -l\r")
})

test("un échec ramène au formulaire avec le message", async ({ page }) => {
  await connect(page)
  await page.evaluate(() =>
    window.emit({ type: "failed", message: "Authentification refusée" }),
  )
  await expect(page.getByRole("alert")).toHaveText("Authentification refusée")
  await expect(page.getByLabel("Serveur")).toHaveValue("demo-web")
})

test("copier et coller à la souris et au clavier", async ({ page }) => {
  await connect(page)
  await page.evaluate(() => window.output("erreur fatale ici\r\n$ "))
  await page.waitForTimeout(200)

  await select(page, 0, 0, 5)
  const middle = await cell(page, 0, 3)
  await page.mouse.click(middle.x, middle.y, { button: "right" })
  await expect.poll(() => page.evaluate(() => window.clipboard)).toBe("erreur")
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

  await page.getByRole("button", { name: "À propos et mesures" }).click()
  await expect(page.getByText("412 ms")).toBeVisible()
  await page.waitForTimeout(300)
  await page.screenshot({ path: "test-results/mesures.png" })
  await page.keyboard.press("Escape")

  await page.evaluate(() => window.emit({ type: "closed", status: null }))
  await expect(page.getByText("Connexion coupée")).toBeVisible()
  await page.getByRole("button", { name: "Reconnecter" }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () => window.calls.filter((c) => c.command === "start_session").length,
      ),
    )
    .toBe(2)
})
