import { useEffect, useEffectEvent, useRef } from "react"
import type { SavedSession, SessionEvent } from "@/lib/backend"
import { RemoteScreen } from "@/lib/remote-screen"

type Props = {
  saved: SavedSession
  /** Une nouvelle valeur ouvre une nouvelle session sur le même écran. */
  attempt: number
  visible: boolean
  /** Celui qui a le clavier, quand l'écran est divisé. */
  active: boolean
  /** Une nouvelle valeur rend le clavier à l'écran affiché, même s'il l'avait déjà. */
  focusKey: unknown
  onEvent: (event: SessionEvent) => void
  /** Reçoit de quoi envoyer des touches que Windows garde pour lui, tant que l'écran existe. */
  onPress: (press: ((...codes: string[]) => void) | null) => void
}

/** Écran d'une session du Bureau à distance. */
export function ScreenView({
  saved,
  attempt,
  visible,
  active,
  focusKey,
  onEvent,
  onPress,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const screen = useRef<RemoteScreen>(null)
  const emit = useEffectEvent(onEvent)
  const pressable = useEffectEvent(onPress)
  const readSaved = useEffectEvent(() => saved)
  const focus = useEffectEvent(() => {
    if (active) canvas.current?.focus()
  })

  useEffect(() => {
    const element = canvas.current
    const area = element?.parentElement
    if (!element || !area) return
    const abort = new AbortController()
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      handle: (event: HTMLElementEventMap[K], screen: RemoteScreen) => void,
    ) =>
      element.addEventListener(
        type,
        (event) => {
          // Ni recherche, ni rechargement, ni menu de WebView2 : tout va au serveur.
          if (type !== "pointerdown" && type !== "pointermove")
            event.preventDefault()
          if (screen.current) handle(event, screen.current)
        },
        { passive: false, signal: abort.signal },
      )
    on("keydown", (event, screen) => screen.key(event, true))
    on("keyup", (event, screen) => screen.key(event, false))
    on("pointermove", (event, screen) => screen.move(event))
    // La souris reste à l'écran distant quand un glissement en sort.
    on("pointerdown", (event) => element.setPointerCapture(event.pointerId))
    on("mousedown", (event, screen) => {
      element.focus()
      screen.button(event, true)
    })
    on("mouseup", (event, screen) => screen.button(event, false))
    on("wheel", (event, screen) => screen.wheel(event))
    on("contextmenu", () => {})
    on("focus", (_, screen) => screen.offerClipboard())
    on("blur", (_, screen) => screen.release())
    const observer = new ResizeObserver(() => screen.current?.fit())
    observer.observe(area)
    pressable((...codes) => {
      screen.current?.press(...codes)
      element.focus()
    })
    return () => {
      abort.abort()
      observer.disconnect()
      pressable(null)
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: chaque tentative ouvre une session
  useEffect(() => {
    if (!canvas.current) return
    const opening = new RemoteScreen(canvas.current)
    screen.current = opening
    let abandoned = false
    // Une session remplacée ne doit plus rien changer à l'écran.
    const report = (event: SessionEvent) => {
      if (!abandoned) emit(event)
    }
    focus()
    opening
      .start(readSaved(), report)
      .catch((error) => report({ type: "failed", message: String(error) }))
    return () => {
      abandoned = true
      void opening.end()
    }
  }, [attempt])

  // biome-ignore lint/correctness/useExhaustiveDependencies: une nouvelle session repart visible
  useEffect(() => screen.current?.show(visible), [visible, attempt])

  // biome-ignore lint/correctness/useExhaustiveDependencies: `focusKey` ne sert qu'à redonner le clavier
  useEffect(() => focus(), [focusKey])

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden bg-black">
      <canvas
        aria-label={`Écran de ${saved.host}`}
        className="absolute top-0 left-0 origin-top-left outline-none"
        data-testid={active ? "screen" : undefined}
        height={0}
        ref={canvas}
        tabIndex={0}
        width={0}
      />
    </div>
  )
}
