import { FitAddon } from "@xterm/addon-fit"
import { Unicode11Addon } from "@xterm/addon-unicode11"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { WebglAddon } from "@xterm/addon-webgl"
import { type ITheme, Terminal } from "@xterm/xterm"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { MonitorBar, type MonitorSettings } from "@/components/monitor-bar"
import { PasteDialog } from "@/components/prompts"
import {
  type MonitorEvent,
  type Reading,
  readClipboard,
  type SavedSession,
  Session,
  type SessionEvent,
  writeClipboard,
} from "@/lib/backend"
import { hasFastWebgl } from "@/lib/gpu"
import { remember } from "@/lib/monitor"
import { cleanPaste, isMultiline } from "@/lib/paste"
import { countDisplayed } from "@/lib/throughput"

const FONT = '"JetBrains Mono Variable"'

const theme: ITheme = {
  background: "#0a0d0b",
  foreground: "#d5ddd8",
  cursor: "#3dfc8a",
  cursorAccent: "#0a0d0b",
  selectionBackground: "#3dfc8a40",
  scrollbarSliderBackground: "#f5f5f533",
  scrollbarSliderHoverBackground: "#f5f5f559",
  scrollbarSliderActiveBackground: "#f5f5f573",
  black: "#1b211d",
  red: "#ff6b6b",
  green: "#3dd977",
  yellow: "#f2c55c",
  blue: "#6aa5ff",
  magenta: "#cf8dfb",
  cyan: "#4fd6d2",
  white: "#d5ddd8",
  brightBlack: "#6b766f",
  brightRed: "#ff8f8f",
  brightGreen: "#3dfc8a",
  brightYellow: "#ffd97a",
  brightBlue: "#93beff",
  brightMagenta: "#deb0ff",
  brightCyan: "#7deae6",
  brightWhite: "#ffffff",
}

type Props = {
  saved: SavedSession
  /** Une session en arrière-plan reste connectée, sans être dessinée. */
  active: boolean
  monitor: MonitorSettings
  onMonitor: (settings: MonitorSettings) => void
  onEvent: (event: SessionEvent) => void
  onNotice: (message: string) => void
}

export function TerminalView({
  saved,
  active,
  monitor,
  onMonitor,
  onEvent,
  onNotice,
}: Props) {
  const container = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>(null)
  const fitted = useRef<FitAddon>(null)
  const connection = useRef<Session>(null)
  /** `null` : pas de mesures sur ce serveur, ou session finie. */
  const [readings, setReadings] = useState<Reading[] | null>([])
  const [ready, setReady] = useState(false)
  const [link, setLink] = useState<string | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const emit = useEffectEvent((event: SessionEvent | MonitorEvent) => {
    if (event.type === "reading") {
      setReadings((past) => remember(past ?? [], event))
      return
    }
    if (event.type === "monitorUnavailable") return setReadings(null)
    if (event.type === "closed") setReadings(null)
    onEvent(event)
  })
  const notify = useEffectEvent(onNotice)
  const begin = useEffectEvent(
    (session: Session, term: Terminal, onOutput: (data: Uint8Array) => void) =>
      session.start(
        saved,
        { cols: term.cols, rows: term.rows },
        onOutput,
        emit,
      ),
  )

  useEffect(() => {
    const element = container.current
    if (!element) return
    const session = new Session()
    const abort = new AbortController()
    let dispose = () => {}

    const setup = async () => {
      // Sans la police, WebGL mesurerait les cellules avec celle de secours.
      await document.fonts.load(`14px ${FONT}`).catch(() => {})
      if (abort.signal.aborted) return

      const openLink = (event: MouseEvent, url: string) => {
        if (!event.ctrlKey || event.button !== 0) return
        session
          .openLink(url)
          .then((port) => {
            if (port) notify(`Tunnel ouvert : 127.0.0.1:${port} → serveur`)
          })
          .catch((error) => notify(String(error)))
      }
      const hover = (_: MouseEvent, url: string) => setLink(url)
      const leave = () => setLink(null)

      const term = new Terminal({
        allowProposedApi: true,
        cursorBlink: true,
        fontFamily: `${FONT}, Consolas, monospace`,
        fontSize: 14,
        lineHeight: 1.15,
        scrollback: 10_000,
        theme,
        linkHandler: { activate: openLink, hover, leave },
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.loadAddon(new Unicode11Addon())
      term.unicode.activeVersion = "11"
      term.loadAddon(new WebLinksAddon(openLink, { hover, leave }))
      term.open(element)
      fit.fit()

      const copy = () => {
        const text = term.getSelection()
        term.clearSelection()
        writeClipboard(text).catch((error) => notify(String(error)))
      }
      const paste = async () => {
        const text = cleanPaste(await readClipboard())
        if (isMultiline(text)) setPending(text)
        else if (text) term.paste(text)
      }

      term.attachCustomKeyEventHandler((event) => {
        // AltGr se présente comme Ctrl+Alt sur les claviers français.
        if (event.type !== "keydown" || event.altKey) return true
        const key = event.key.toLowerCase()
        const wantsCopy =
          event.ctrlKey &&
          key === "c" &&
          (event.shiftKey || term.hasSelection())
        const wantsPaste =
          (event.ctrlKey && key === "v") || (event.shiftKey && key === "insert")
        if (!wantsCopy && !wantsPaste) return true
        event.preventDefault()
        if (wantsPaste) void paste()
        else if (term.hasSelection()) copy()
        return false
      })
      // Phase de capture : le clic droit reste à JackIn, même dans tmux ou vim.
      element.addEventListener(
        "mousedown",
        (event) => {
          if (event.button !== 2) return
          event.preventDefault()
          event.stopPropagation()
          if (term.hasSelection()) copy()
          else void paste()
        },
        { capture: true, signal: abort.signal },
      )

      term.onData((data) => session.send(data))
      term.onResize(({ cols, rows }) => session.resize(cols, rows))
      const observer = new ResizeObserver(() => {
        // Masqué, le terminal n'a pas de taille : garder la dernière.
        if (element.clientWidth > 0) fit.fit()
      })
      observer.observe(element)
      terminal.current = term
      connection.current = session
      fitted.current = fit
      setReady(true)
      dispose = () => {
        observer.disconnect()
        term.dispose()
        terminal.current = null
      }

      begin(session, term, (data) =>
        term.write(data, () => {
          session.displayed(data.length)
          countDisplayed(data.length)
        }),
      ).catch((error) => emit({ type: "failed", message: String(error) }))
    }
    void setup()

    return () => {
      abort.abort()
      dispose()
      void session.end()
    }
  }, [])

  useEffect(() => {
    const term = terminal.current
    if (!active || !ready || !term) return
    fitted.current?.fit()
    term.focus()
    // Chromium limite le nombre de contextes WebGL : seule la session affichée en occupe un.
    if (!hasFastWebgl()) return
    const webgl = new WebglAddon()
    // Contexte perdu (veille, pilote) : xterm revient de lui-même au rendu classique.
    webgl.onContextLoss(() => webgl.dispose())
    term.loadAddon(webgl)
    return () => webgl.dispose()
  }, [active, ready])

  const measured = active && ready && monitor.enabled
  useEffect(() => {
    // Fenêtre réduite : inutile de mesurer.
    const update = () =>
      connection.current?.setMonitor(measured && !document.hidden)
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [measured])

  return (
    <div className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <div className="relative min-h-0 flex-1">
        <div
          className="absolute inset-0 pt-2 pl-3"
          data-testid={active ? "terminal" : undefined}
        >
          <div className="size-full" ref={container} />
        </div>
        {link && (
          <p className="pointer-events-none absolute bottom-0 left-0 z-10 max-w-full truncate rounded-tr-md border-t border-r bg-popover px-2 py-1 text-xs">
            <span className="text-primary">Ctrl+clic</span> {link}
          </p>
        )}
      </div>
      {monitor.enabled && readings && (
        <MonitorBar
          onSettings={onMonitor}
          onSettingsClosed={() => terminal.current?.focus()}
          readings={readings}
          settings={monitor}
          user={saved.user}
        />
      )}
      <PasteDialog
        onClose={(accepted) => {
          if (accepted && pending) terminal.current?.paste(pending)
          setPending(null)
          terminal.current?.focus()
        }}
        text={pending}
      />
    </div>
  )
}
