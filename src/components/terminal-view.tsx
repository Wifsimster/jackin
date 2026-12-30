import { FitAddon } from "@xterm/addon-fit"
import { SearchAddon } from "@xterm/addon-search"
import { Unicode11Addon } from "@xterm/addon-unicode11"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal } from "@xterm/xterm"
import { useEffect, useEffectEvent, useRef, useState } from "react"
import { MonitorBar, type MonitorSettings } from "@/components/monitor-bar"
import { PasteDialog } from "@/components/prompts"
import { SearchBar } from "@/components/search-bar"
import {
  answerPrompt,
  type MonitorEvent,
  onAgentRead,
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
import { type Settings, terminalOptions } from "@/lib/settings"
import { prepareNewShell } from "@/lib/terminal-reset"
import { readBuffer } from "@/lib/terminal-text"
import { countDisplayed } from "@/lib/throughput"

type Props = {
  saved: SavedSession
  /** Une nouvelle valeur ouvre une nouvelle session dans le même terminal. */
  attempt: number
  /** Une session en arrière-plan reste connectée, sans être dessinée. */
  visible: boolean
  /** Celle qui a le clavier, quand l'écran est divisé. */
  active: boolean
  /** Une nouvelle valeur rend le clavier au terminal affiché, même s'il l'était déjà. */
  focusKey: unknown
  settings: Settings
  monitor: MonitorSettings
  onMonitor: (settings: MonitorSettings) => void
  onEvent: (event: SessionEvent) => void
  onNotice: (message: string) => void
  searching: boolean
  onSearchEnd: () => void
  /** Reçoit de quoi lire tout l'affichage, tant que le terminal existe. */
  onReadable: (read: (() => string) | null) => void
}

const loadFont = (family: string) =>
  document.fonts.load(`14px ${family}`).catch(() => {})

export function TerminalView({
  saved,
  attempt,
  visible,
  active,
  focusKey,
  settings,
  monitor,
  onMonitor,
  onEvent,
  onNotice,
  searching,
  onSearchEnd,
  onReadable,
}: Props) {
  const root = useRef<HTMLDivElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal>(null)
  const fitted = useRef<FitAddon>(null)
  const [search] = useState(() => new SearchAddon())
  const connection = useRef<Session>(null)
  /** Un shell a laissé son affichage : à remettre d'aplomb avant le suivant. */
  const used = useRef(false)
  /** Celle que le moniteur peut mesurer. */
  const [session, setSession] = useState<Session | null>(null)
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
    if (event.type === "closed" || event.type === "failed") setReadings(null)
    onEvent(event)
  })
  const notify = useEffectEvent(onNotice)
  const readable = useEffectEvent(onReadable)
  const options = terminalOptions(settings)
  /** Ne change que si l'apparence change. */
  const look = JSON.stringify(options)
  const readOptions = useEffectEvent(() => options)
  const copiesSelection = useEffectEvent(() => settings.copyOnSelect)
  const begin = useEffectEvent(
    (
      opening: Session,
      term: Terminal,
      report: (event: SessionEvent | MonitorEvent) => void,
    ) =>
      opening.start(
        saved,
        { cols: term.cols, rows: term.rows },
        (data) =>
          term.write(data, () => {
            opening.displayed(data.length)
            countDisplayed(data.length)
          }),
        report,
      ),
  )
  const focus = useEffectEvent(() => {
    // Un clic dans sa barre de recherche rend ce terminal actif, sans lui donner le clavier.
    if (active && !root.current?.contains(document.activeElement))
      terminal.current?.focus()
  })

  useEffect(() => {
    const element = container.current
    if (!element) return
    const abort = new AbortController()
    let dispose = () => {}

    const setup = async () => {
      // Sans la police, WebGL mesurerait les cellules avec celle de secours.
      await loadFont(readOptions().fontFamily)
      if (abort.signal.aborted) return

      const openLink = (event: MouseEvent, url: string) => {
        if (!event.ctrlKey || event.button !== 0) return
        connection.current
          ?.openLink(url)
          .then((port) => {
            if (port) notify(`Tunnel ouvert : 127.0.0.1:${port} → serveur`)
          })
          .catch((error) => notify(String(error)))
      }
      const hover = (_: MouseEvent, url: string) => setLink(url)
      const leave = () => setLink(null)

      const term = new Terminal({
        allowProposedApi: true,
        ...readOptions(),
        lineHeight: 1.15,
        linkHandler: { activate: openLink, hover, leave },
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.loadAddon(search)
      term.loadAddon(new Unicode11Addon())
      term.unicode.activeVersion = "11"
      term.loadAddon(new WebLinksAddon(openLink, { hover, leave }))
      term.open(element)
      // Masqué, il n'a pas de taille : 80 × 24 en attendant d'être affiché.
      if (element.clientWidth > 0) fit.fit()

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

      // Au relâchement, où qu'il ait lieu. Pas `onSelectionChange` : seule une sélection à la souris
      // doit remplacer le presse-papiers.
      let selecting = false
      element.addEventListener(
        "mousedown",
        (event) => {
          selecting = event.button === 0
        },
        { capture: true, signal: abort.signal },
      )
      window.addEventListener(
        "mouseup",
        (event) => {
          if (event.button !== 0 || !selecting) return
          selecting = false
          if (!copiesSelection()) return
          const text = term.getSelection()
          // La sélection reste affichée : elle montre ce qui vient d'être copié.
          if (text.trim())
            writeClipboard(text).catch((error) => notify(String(error)))
        },
        { signal: abort.signal },
      )

      const observer = new ResizeObserver(() => {
        // Masqué, le terminal n'a pas de taille : garder la dernière.
        if (element.clientWidth > 0) fit.fit()
      })
      observer.observe(element)
      terminal.current = term
      fitted.current = fit
      setReady(true)
      readable(() => readBuffer(term.buffer.normal))
      dispose = () => {
        observer.disconnect()
        term.dispose()
        terminal.current = null
        readable(null)
      }
    }
    void setup()

    return () => {
      abort.abort()
      dispose()
    }
  }, [search])

  // biome-ignore lint/correctness/useExhaustiveDependencies: chaque tentative ouvre une session
  useEffect(() => {
    const term = terminal.current
    if (!ready || !term) return
    const opening = new Session()
    connection.current = opening
    let abandoned = false
    // Une session remplacée ne doit plus rien changer à l'écran.
    const report = (event: SessionEvent | MonitorEvent) => {
      if (abandoned) return
      if (event.type === "connected") used.current = true
      emit(event)
    }
    const open = async () => {
      if (used.current) {
        used.current = false
        await prepareNewShell(term)
      }
      if (abandoned) return
      const started = begin(opening, term, report)
      setSession(opening)
      await started
    }
    const listening = [
      term.onData((data) => opening.send(data)),
      term.onResize(({ cols, rows }) => opening.resize(cols, rows)),
    ]
    setReadings([])
    focus()
    open().catch((error) => report({ type: "failed", message: String(error) }))

    return () => {
      abandoned = true
      for (const listener of listening) listener.dispose()
      void opening.end()
    }
  }, [ready, attempt])

  useEffect(() => {
    const term = terminal.current
    if (!visible || !ready || !term) return
    fitted.current?.fit()
    // Chromium limite le nombre de contextes WebGL : seules les sessions affichées en occupent un.
    if (!hasFastWebgl()) return
    const webgl = new WebglAddon()
    // Contexte perdu (veille, pilote) : xterm revient de lui-même au rendu classique.
    webgl.onContextLoss(() => webgl.dispose())
    term.loadAddon(webgl)
    return () => webgl.dispose()
  }, [visible, ready])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `focusKey` ne sert qu'à redonner le clavier
  useEffect(() => {
    if (ready) focus()
  }, [ready, focusKey])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `look` dit quand relire les réglages
  useEffect(() => {
    const term = terminal.current
    if (!ready || !term) return
    let abandoned = false
    const applied = readOptions()
    void loadFont(applied.fontFamily).then(() => {
      if (abandoned) return
      term.options = applied
      // Masqué, il s'ajuste en revenant à l'écran.
      if (container.current?.clientWidth) fitted.current?.fit()
    })
    return () => {
      abandoned = true
    }
  }, [ready, look])

  useEffect(() => {
    if (!session) return
    const listening = onAgentRead(({ id, session: asked }) => {
      const term = terminal.current
      // L'écran d'un programme comme vim, s'il occupe le terminal.
      if (term && asked === session.id)
        void answerPrompt(id, [readBuffer(term.buffer.active)])
    })
    return () => void listening.then((stop) => stop())
  }, [session])

  const measured = visible && ready && monitor.enabled
  useEffect(() => {
    // Fenêtre réduite : inutile de mesurer.
    const update = () => session?.setMonitor(measured && !document.hidden)
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [session, measured])

  return (
    <div className="flex min-h-0 flex-1 flex-col" ref={root}>
      <div className="relative min-h-0 flex-1">
        <div
          className="absolute inset-0 pt-2 pl-3"
          data-testid={active ? "terminal" : undefined}
          style={{ background: options.theme.background }}
        >
          <div className="size-full" ref={container} />
        </div>
        {searching && ready && (
          <SearchBar
            addon={search}
            onClose={() => {
              onSearchEnd()
              terminal.current?.clearSelection()
              terminal.current?.focus()
            }}
          />
        )}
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
