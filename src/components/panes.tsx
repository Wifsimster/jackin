import { Maximize2Icon } from "lucide-react"
import {
  type DragEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import { StatusDot, type Tab } from "@/components/status"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import type { SavedSession } from "@/lib/backend"
import {
  aim,
  type Edge,
  edges,
  type Layout,
  preview,
  type Rect,
  type Side,
  type Spot,
  spotAt,
  tabsOf,
} from "@/lib/layout"
import { displayName } from "@/lib/sessions"

/** Ce qui se glisse vers l'écran : une session ouverte, ou une session enregistrée. */
export type Dragged = { tab: number } | { session: SavedSession }

export function startDrag(event: DragEvent, key: string, begin: () => void) {
  event.dataTransfer.effectAllowed = "move"
  // Un type à nous : lâché dans un champ, il n'y écrit rien.
  event.dataTransfer.setData("application/x-jackin", key)
  // Chromium abandonne si ce qui est sous la souris change pendant cet événement.
  setTimeout(begin)
}

const percent = (share: number) => `${share * 100}%`
const position = ({ left, top, width, height }: Rect) => ({
  left: percent(left),
  top: percent(top),
  width: percent(width),
  height: percent(height),
})

const SIDES: [Side, string][] = [
  ["left", "à gauche"],
  ["right", "à droite"],
  ["top", "en haut"],
  ["bottom", "en bas"],
]

/**
 * Un menu qui se ferme rend le clavier à qui l'avait. Après `takes`, non : la session que l'action
 * vient d'afficher l'a déjà pris.
 */
export function useMenuFocus() {
  const taken = useRef(false)
  return {
    finalFocus: () => {
      const back = !taken.current
      taken.current = false
      return back
    },
    takes: (run: () => void) => () => {
      taken.current = true
      run()
    },
  }
}

/** Entrées de menu qui mettent une session d'un côté de l'écran. */
export function SideItems(props: {
  verb: string
  layout: Layout
  /** `null` : pas encore ouverte. */
  tab: number | null
  active: number | null
  onPlace: (spot: Spot) => void
}) {
  const { layout, tab, active } = props
  return SIDES.map(([side, name]) => {
    const spot = active === null ? null : spotAt(layout, tab, active, side)
    return (
      <ContextMenuItem
        disabled={!spot}
        key={side}
        onClick={() => spot && props.onPlace(spot)}
      >
        {props.verb} {name}
      </ContextMenuItem>
    )
  })
}

export type TabActions = {
  /** Ce qui est à l'écran. */
  layout: Layout
  /** L'écran divisé, même caché derrière une session affichée seule. */
  split: Layout
  active: number | null
  onPlace: (tab: number, spot: Spot) => void
  onAlone: (tab: number) => void
  onDetach: (tab: number) => void
  onClose: (tab: number) => void
}

/** Menu d'une session ouverte, le même dans la barre latérale et à l'écran. */
export function TabMenu({ tab, ...props }: TabActions & { tab: number }) {
  const shown = tabsOf(props.layout)
  const inside = shown.includes(tab)
  // Affichée seule, elle peut rejoindre l'écran divisé qu'elle cache.
  const [member] = tabsOf(props.split)
  const joins = tab === props.active && shown.length === 1 && member
  const { finalFocus, takes } = useMenuFocus()
  return (
    <ContextMenuPopup finalFocus={finalFocus}>
      <SideItems
        active={joins ? member : props.active}
        layout={joins ? props.split : props.layout}
        onPlace={(spot) => takes(() => props.onPlace(tab, spot))()}
        tab={tab}
        verb={inside && !joins ? "Déplacer" : "Afficher"}
      />
      {inside && shown.length > 1 && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem onClick={takes(() => props.onAlone(tab))}>
            N'afficher que cette session
          </ContextMenuItem>
          <ContextMenuItem onClick={takes(() => props.onDetach(tab))}>
            Retirer de l'écran
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem onClick={() => props.onClose(tab)}>
        Fermer
      </ContextMenuItem>
    </ContextMenuPopup>
  )
}

/** La place d'une session à l'écran. Son terminal y reste, même caché. */
export function Pane(props: {
  tab: Tab
  /** Rien si elle est cachée. */
  rect: Rect | undefined
  actions: TabActions
  onFocus: () => void
  onDrag: (dragged: Dragged) => void
  children: ReactNode
}) {
  const { tab, rect, actions } = props
  const name = displayName(tab.session)
  return (
    <section
      aria-label={name}
      className={
        rect
          ? "absolute flex min-w-0 flex-col overflow-hidden data-beside:border-l data-below:border-t"
          : "hidden"
      }
      data-below={(rect && rect.top > 0) || undefined}
      data-beside={(rect && rect.left > 0) || undefined}
      onFocusCapture={props.onFocus}
      onMouseDownCapture={props.onFocus}
      style={rect && position(rect)}
    >
      {rect && tabsOf(actions.layout).length > 1 && (
        <ContextMenu>
          <ContextMenuTrigger
            className="flex h-7 shrink-0 cursor-grab items-center gap-2 border-b bg-card pr-1 pl-3 text-muted-foreground text-xs data-focused:bg-primary/12 data-focused:text-foreground"
            data-focused={tab.id === actions.active || undefined}
            draggable
            onDragStart={(e) =>
              startDrag(e, String(tab.id), () => props.onDrag({ tab: tab.id }))
            }
            render={<header />}
          >
            <StatusDot tab={tab} />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <Button
              aria-label={`N'afficher que ${name}`}
              onClick={() => actions.onAlone(tab.id)}
              size="icon-xs"
              title="N'afficher que cette session"
              variant="ghost"
            >
              <Maximize2Icon />
            </Button>
          </ContextMenuTrigger>
          <TabMenu {...actions} tab={tab.id} />
        </ContextMenu>
      )}
      {props.children}
    </section>
  )
}

/** Limites entre les sessions : se tirent à la souris ou aux flèches, double-clic pour égaliser. */
export function Dividers(props: {
  layout: Layout
  /** Sans position : à égale distance. */
  onResize: (edge: Edge, at?: number) => void
}) {
  return edges(props.layout).map(({ edge, at, left, width }) => {
    const upright = edge.row === undefined
    const step = (by: number) => props.onResize(edge, at + by)
    const [less, more] = upright
      ? ["ArrowLeft", "ArrowRight"]
      : ["ArrowUp", "ArrowDown"]
    return (
      // biome-ignore lint/a11y/useSemanticElements: un <hr> ne se manipule pas
      <div
        aria-label={upright ? "Largeur des colonnes" : "Hauteur des sessions"}
        aria-orientation={upright ? "vertical" : "horizontal"}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={Math.round(at * 100)}
        className={`absolute z-10 touch-none outline-none after:absolute after:transition-colors hover:after:bg-primary/50 focus-visible:after:bg-ring active:after:bg-primary ${
          upright
            ? "inset-y-0 w-2 -translate-x-1/2 cursor-col-resize after:inset-y-0 after:left-1 after:w-0.5"
            : "h-2 -translate-y-1/2 cursor-row-resize after:inset-x-0 after:top-1 after:h-0.5"
        }`}
        key={`${edge.column}-${edge.row}`}
        onDoubleClick={() => props.onResize(edge)}
        onKeyDown={(e) => {
          if (e.key === less) step(-0.02)
          if (e.key === more) step(0.02)
        }}
        // Un clic ici ne doit pas retirer le clavier au terminal.
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={(e) =>
          e.button === 0 && e.currentTarget.setPointerCapture(e.pointerId)
        }
        onPointerMove={(e) => {
          const { currentTarget: handle, clientX, clientY } = e
          const screen = handle.parentElement?.getBoundingClientRect()
          if (!screen || !handle.hasPointerCapture(e.pointerId)) return
          props.onResize(
            edge,
            upright
              ? (clientX - screen.left) / screen.width
              : (clientY - screen.top) / screen.height,
          )
        }}
        role="separator"
        style={
          upright
            ? { left: percent(at) }
            : { top: percent(at), left: percent(left), width: percent(width) }
        }
        tabIndex={0}
      />
    )
  })
}

const HINTS: Record<Spot["side"], string> = {
  left: "À gauche",
  right: "À droite",
  top: "En haut",
  bottom: "En bas",
  center: "À la place",
}
const WHOLE: Rect = { left: 0, top: 0, width: 1, height: 1 }

/** Recouvre l'écran tant qu'une session est tenue, et montre où elle irait. */
export function DropArea(props: {
  /** Vide quand aucune session n'est à l'écran. */
  layout: Layout
  dragged: Dragged
  onDrop: (spot: Spot | null) => void
  onEnd: () => void
}) {
  const { layout, dragged, onEnd } = props
  const [over, setOver] = useState(false)
  const [spot, setSpot] = useState<Spot | null>(null)
  useEffect(() => {
    window.addEventListener("dragend", onEnd)
    return () => window.removeEventListener("dragend", onEnd)
  }, [onEnd])

  const whole = layout.length === 0
  const rect = whole ? WHOLE : spot && preview(layout, spot)
  const read = (event: DragEvent) => {
    const area = event.currentTarget.getBoundingClientRect()
    const found = aim(
      layout,
      (event.clientX - area.left) / area.width,
      (event.clientY - area.top) / area.height,
    )
    // Sur elle-même, une session n'a nulle part où aller.
    return "tab" in dragged && found?.target === dragged.tab ? null : found
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: au clavier, le menu de la session fait de même
    <div
      className="absolute inset-0 z-20"
      onDragLeave={() => setOver(false)}
      onDragOver={(e) => {
        const next = read(e)
        if (whole || next) e.preventDefault()
        setOver(true)
        // L'événement se répète tant que la session est tenue, même immobile.
        if (next?.target !== spot?.target || next?.side !== spot?.side)
          setSpot(next)
      }}
      onDrop={(e) => {
        e.preventDefault()
        props.onDrop(read(e))
        onEnd()
      }}
    >
      {over && rect && (
        <div
          className="pointer-events-none absolute grid place-items-center border-2 border-primary bg-primary/15 transition-all duration-100 motion-reduce:transition-none"
          data-slot="drop-preview"
          style={position(rect)}
        >
          <span className="rounded-md border bg-popover px-2 py-1 text-sm">
            {whole || !spot ? "Afficher ici" : HINTS[spot.side]}
          </span>
        </div>
      )}
    </div>
  )
}
