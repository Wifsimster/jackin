import { CopyIcon, MinusIcon, SquareIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { ItemIcon, sessionKind } from "@/components/item-icon"
import {
  isMaximized,
  onWindowButtonHover,
  placeWindowButtons,
  pressWindowButton,
  type SavedSession,
  type WindowButton,
} from "@/lib/backend"
import { displayName } from "@/lib/sessions"

/** Remplace la barre de titre de Windows ; `session` est celle qui est à l'écran. */
export function TitleBar({ session }: { session?: SavedSession }) {
  const focused = useWindowFocus()
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: un clic ici ne doit pas retirer le clavier au terminal
    <header
      // Devant le voile d'un dialogue, qui couvre toute la page.
      className="group/title relative z-10 grid h-9 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b bg-card text-xs [app-region:drag]"
      data-unfocused={!focused || undefined}
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="flex items-center gap-2 pl-3 group-data-unfocused/title:opacity-50">
        <img alt="" className="size-4" src="/favicon.svg" />
        <span className="font-medium">JackIn</span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground group-data-unfocused/title:opacity-50">
        {session && (
          <>
            <ItemIcon icon={session.icon} kind={sessionKind(session)} />
            <span className="truncate">{displayName(session)}</span>
          </>
        )}
      </div>
      <WindowButtons />
    </header>
  )
}

/**
 * Dessinés ici, mais sous Windows la souris va à `window_buttons.rs`, qui dit lequel est survolé.
 * Hors du parcours au clavier, comme ceux de Windows.
 */
function WindowButtons() {
  const area = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState<WindowButton | null>(null)
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    const listening = onWindowButtonHover(setHovered)
    return () => void listening.then((stop) => stop())
  }, [])
  useEffect(() => {
    const read = () => void isMaximized().then(setMaximized)
    read()
    window.addEventListener("resize", read)
    return () => window.removeEventListener("resize", read)
  }, [])
  useEffect(() => {
    if (!area.current) return
    // En pixels de l'écran : suit aussi l'échelle d'affichage et la taille du texte de Windows.
    const observer = new ResizeObserver(([entry]) => {
      const [size] = entry?.devicePixelContentBoxSize ?? []
      if (size) void placeWindowButtons(size.inlineSize, size.blockSize)
    })
    observer.observe(area.current, { box: "device-pixel-content-box" })
    return () => observer.disconnect()
  }, [])

  const neutral =
    "group-hover/button:bg-input/64 group-hover/button:text-foreground group-data-hovered/button:bg-input/64 group-data-hovered/button:text-foreground"
  const danger =
    "group-hover/button:bg-destructive group-hover/button:text-white group-data-hovered/button:bg-destructive group-data-hovered/button:text-white"
  const buttons = [
    {
      button: "minimize",
      label: "Réduire",
      icon: <MinusIcon className="size-3.5" />,
      highlight: neutral,
    },
    {
      button: "maximize",
      label: maximized ? "Restaurer" : "Agrandir",
      icon: maximized ? (
        <CopyIcon className="size-3 -scale-x-100" />
      ) : (
        <SquareIcon className="size-3" />
      ),
      highlight: neutral,
    },
    {
      button: "close",
      label: "Fermer",
      icon: <XIcon className="size-3.5" />,
      highlight: danger,
    },
  ] as const
  return (
    <div
      className="flex h-full justify-self-end [app-region:no-drag]"
      ref={area}
    >
      {buttons.map(({ button, label, icon, highlight }) => (
        <button
          aria-label={`${label} la fenêtre`}
          className="group/button grid w-11 place-items-center outline-none"
          data-hovered={hovered === button || undefined}
          key={button}
          onClick={() => void pressWindowButton(button)}
          tabIndex={-1}
          type="button"
        >
          <span
            className={`grid size-6 place-items-center rounded-md text-muted-foreground transition-colors ${highlight}`}
          >
            {icon}
          </span>
        </button>
      ))}
    </div>
  )
}

/** Comme celle de Windows, la barre s'efface quand une autre fenêtre a le clavier. */
function useWindowFocus() {
  const [focused, setFocused] = useState(true)
  useEffect(() => {
    const read = () => setFocused(document.hasFocus())
    window.addEventListener("focus", read)
    window.addEventListener("blur", read)
    return () => {
      window.removeEventListener("focus", read)
      window.removeEventListener("blur", read)
    }
  }, [])
  return focused
}
