import {
  ChevronRightIcon,
  DatabaseBackupIcon,
  EllipsisIcon,
  FolderPlusIcon,
  ImportIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  XIcon,
} from "lucide-react"
import {
  type CSSProperties,
  type DragEvent,
  type ReactNode,
  useEffect,
  useState,
} from "react"
import { ItemIcon, sessionKind } from "@/components/item-icon"
import {
  type Dragged,
  SideItems,
  startDrag,
  type TabActions,
  TabMenu,
  useMenuFocus,
} from "@/components/panes"
import { StatusDot, type Tab } from "@/components/status"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  ContextMenu,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Input } from "@/components/ui/input"
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "@/components/ui/menu"
import type { Library, SavedFolder, SavedSession } from "@/lib/backend"
import { type Spot, tabsOf } from "@/lib/layout"
import {
  accepts,
  address,
  buildTree,
  type Drop,
  displayName,
  type Entry,
  entryKey,
  type Folder,
  filterLibrary,
  folderKey,
  isFolder,
} from "@/lib/sessions"
import type { Shortcuts } from "@/lib/shortcuts"
import { useStored } from "@/lib/use-stored"

type Actions = {
  onOpen: (session: SavedSession) => void
  onOpenAgain: (session: SavedSession) => void
  /** D'un côté de l'écran. */
  onOpenAt: (session: SavedSession, spot: Spot) => void
  /** Glisser une session vers l'écran. */
  onDrag: (dragged: Dragged) => void
  tabActions: TabActions
  onEdit: (session: SavedSession) => void
  onDelete: (session: SavedSession) => void
  /** Le chemin est celui du dossier qui accueille la nouveauté. */
  onNew: (folder: string[]) => void
  onNewFolder: (parent: string[]) => void
  onEditFolder: (folder: SavedFolder) => void
  onDeleteFolder: (path: string[]) => void
  onExpand: (key: string, open: boolean) => void
}

type Props = Actions & {
  tabs: Tab[]
  library: Library
  expanded: string[]
  onMove: (moved: Entry, drop: Drop) => void
  onSelect: (tab: number) => void
  onImport: () => void
  onImportSsh: () => void
  onKeys: () => void
  onBackups: () => void
  onSettings: () => void
  shortcuts: Shortcuts
  showsKeys: boolean
}

const row =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md pr-1 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"

export function Sidebar(props: Props) {
  const [query, setQuery] = useState("")
  const [width, setWidth] = useStored("jackin.sidebar-width", WIDTH.initial)
  const found = filterLibrary(props.library, query)
  const searching = query.trim() !== ""
  const [first] = found.sessions
  const { active, layout, onClose } = props.tabActions
  const shown = tabsOf(layout)

  return (
    <nav
      aria-label="Sessions"
      className="relative flex max-w-1/2 shrink-0 flex-col border-r bg-card"
      style={{ width }}
    >
      <ResizeHandle onChange={setWidth} width={width} />
      <div className="flex gap-2 p-2">
        <div className="relative flex-1">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Rechercher une session"
            className="[&_input]:pl-8"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("")
              if (e.key !== "Enter" || !searching || !first) return
              props.onOpen(first)
              setQuery("")
            }}
            placeholder="Rechercher"
            value={query}
          />
        </div>
        <Button
          aria-label="Nouvelle session"
          onClick={() => props.onNew([])}
          size="icon"
          title={`Nouvelle session (${props.shortcuts.new})`}
          variant="outline"
        >
          <PlusIcon />
        </Button>
      </div>

      {/* La place réservée à la barre de défilement tient lieu de marge droite. */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pl-2 [scrollbar-gutter:stable]">
        {props.tabs.length > 0 && (
          <section aria-label="Sessions ouvertes" className="mb-3">
            <Title count={props.tabs.length}>Ouvertes</Title>
            <ul>
              {props.tabs.map((tab) => (
                <li
                  className="group relative"
                  draggable
                  key={tab.id}
                  onDragStart={(e) =>
                    startDrag(e, String(tab.id), () =>
                      props.onDrag({ tab: tab.id }),
                    )
                  }
                >
                  <ContextMenu>
                    <ContextMenuTrigger
                      aria-current={tab.id === active || undefined}
                      className={`${row} pr-8 pl-2 data-shown:bg-accent/60 aria-[current]:bg-primary/12 aria-[current]:text-foreground`}
                      data-shown={
                        (tab.id !== active && shown.includes(tab.id)) ||
                        undefined
                      }
                      onAuxClick={(e) => e.button === 1 && onClose(tab.id)}
                      onClick={() => props.onSelect(tab.id)}
                      render={<button type="button" />}
                      title={address(tab.session)}
                    >
                      <StatusDot tab={tab} />
                      <ItemIcon
                        icon={tab.session.icon}
                        kind={sessionKind(tab.session)}
                      />
                      <span className="truncate">
                        {displayName(tab.session)}
                      </span>
                    </ContextMenuTrigger>
                    <TabMenu {...props.tabActions} tab={tab.id} />
                  </ContextMenu>
                  <Button
                    aria-label={`Fermer ${displayName(tab.session)}`}
                    className="absolute top-0.5 right-0.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    onClick={() => onClose(tab.id)}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section
          aria-label="Sessions enregistrées"
          className="flex flex-1 flex-col"
        >
          <div className="flex items-center">
            <Title count={found.sessions.length}>Enregistrées</Title>
            <Button
              aria-label="Nouveau dossier"
              onClick={() => props.onNewFolder([])}
              size="icon-xs"
              title="Nouveau dossier"
              variant="ghost"
            >
              <FolderPlusIcon />
            </Button>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label="Importer et sauvegarder"
                    className="mr-0.5"
                    size="icon-xs"
                    title="Importer et sauvegarder"
                    variant="ghost"
                  />
                }
              >
                <EllipsisIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={props.onImport}>
                  <ImportIcon />
                  Importer depuis MobaXterm
                </MenuItem>
                <MenuItem onClick={props.onImportSsh}>
                  <ImportIcon />
                  Importer depuis .ssh/config
                </MenuItem>
                <MenuItem onClick={props.onBackups}>
                  <DatabaseBackupIcon />
                  Sauvegardes des connexions
                </MenuItem>
              </MenuPopup>
            </Menu>
          </div>
          {!first && found.folders.length === 0 && (
            <div className="flex flex-col items-start gap-2 px-2 py-1 text-muted-foreground text-sm">
              {searching ? "Aucun résultat." : "Aucune session pour l'instant."}
              {!searching && (
                <>
                  <Button
                    className="max-w-full"
                    onClick={props.onImport}
                    size="xs"
                    variant="outline"
                  >
                    <ImportIcon />
                    <span className="truncate">Importer depuis MobaXterm</span>
                  </Button>
                  <Button
                    className="max-w-full"
                    onClick={props.onImportSsh}
                    size="xs"
                    variant="outline"
                  >
                    <ImportIcon />
                    <span className="truncate">Importer .ssh/config</span>
                  </Button>
                </>
              )}
            </div>
          )}
          <Tree {...props} folder={buildTree(found)} searching={searching} />
        </section>
      </div>

      <div className="flex items-center gap-1 border-t p-2">
        <button
          aria-current={props.showsKeys || undefined}
          className={`${row} pl-2 aria-[current]:bg-primary/12`}
          onClick={props.onKeys}
          type="button"
        >
          <KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">Clés SSH</span>
        </button>
        <Button
          aria-label="Réglages"
          className="text-muted-foreground"
          onClick={props.onSettings}
          size="icon-sm"
          title={`Réglages (${props.shortcuts.settings})`}
          variant="ghost"
        >
          <SettingsIcon />
        </Button>
      </div>
    </nav>
  )
}

function Title(props: { count: number; children: string }) {
  return (
    <h2 className="flex flex-1 justify-between px-2 py-1.5 font-medium text-muted-foreground text-xs">
      {props.children}
      <span className="tabular-nums">{props.count}</span>
    </h2>
  )
}

type TreeProps = Actions & {
  folder: Folder
  searching: boolean
  expanded: string[]
}

/** Tout ce qui est enregistré ; chaque ligne se glisse à une autre place. */
function Tree({ onMove, ...props }: TreeProps & Pick<Props, "onMove">) {
  const { folder, searching, expanded, onExpand } = props
  const [moved, setMoved] = useState<Entry | null>(null)
  const [drop, setDrop] = useState<Drop | null>(null)
  const last = folder.entries.at(-1)

  const hover = (event: DragEvent, target: Drop) => {
    event.stopPropagation()
    const next = moved && accepts(target, moved) ? target : null
    if (next) event.preventDefault()
    // L'événement se répète tant que l'élément est tenu, même immobile.
    if (JSON.stringify(next) !== JSON.stringify(drop)) setDrop(next)
  }
  const end = () => {
    setMoved(null)
    setDrop(null)
  }

  // S'attarder sur un dossier replié l'ouvre, pour viser une place à l'intérieur.
  const into = drop && !drop.beside ? folderKey(drop.folder) : null
  const waits = into !== null && !searching && !expanded.includes(into)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `onExpand` change à chaque affichage
  useEffect(() => {
    if (!waits) return
    const timer = setTimeout(() => onExpand(into, true), 600)
    return () => clearTimeout(timer)
  }, [waits, into])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: reçoit ce qu'on lâche sous la dernière ligne
    <div
      className="flex-1 pb-4"
      onDragEnd={end}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null))
          setDrop(null)
      }}
      onDragOver={(e) => {
        if (!last) return
        hover(e, { folder: [], beside: { key: entryKey(last), after: true } })
      }}
      onDrop={(e) => {
        if (!moved || !drop) return
        e.preventDefault()
        onMove(moved, drop)
        end()
      }}
    >
      <Branch
        {...props}
        depth={0}
        drag={{
          moved,
          drop,
          start: (event, entry) => {
            startDrag(event, entryKey(entry), () => {
              if (!isFolder(entry)) props.onDrag({ session: entry })
            })
            setMoved(entry)
          },
          hover,
        }}
      />
    </div>
  )
}

type Drag = {
  moved: Entry | null
  drop: Drop | null
  start: (event: DragEvent, entry: Entry) => void
  hover: (event: DragEvent, target: Drop) => void
}

type BranchProps = TreeProps & { depth: number; drag: Drag }

function Branch({ folder, depth, drag, ...props }: BranchProps) {
  const indent = { paddingLeft: `${depth * 0.875 + 0.5}rem` }
  const beside = drag.drop?.beside
  // Pendant une recherche, tout ce qui correspond doit être visible.
  const isOpen = (key: string) =>
    props.searching || props.expanded.includes(key)
  return (
    <ul>
      {folder.entries.map((entry) => (
        <li className="relative" key={entryKey(entry)}>
          {isFolder(entry) ? (
            <Collapsible
              onOpenChange={(open) => props.onExpand(entry.key, open)}
              open={isOpen(entry.key)}
            >
              <Draggable
                drag={drag}
                entry={entry}
                folder={folder.path}
                open={isOpen(entry.key)}
              >
                <FolderRow {...props} folder={entry} indent={indent} />
              </Draggable>
              <CollapsiblePanel>
                <Branch
                  {...props}
                  depth={depth + 1}
                  drag={drag}
                  folder={entry}
                />
              </CollapsiblePanel>
            </Collapsible>
          ) : (
            <Draggable drag={drag} entry={entry} folder={folder.path}>
              <SessionRow {...props} indent={indent} session={entry} />
            </Draggable>
          )}
          {beside?.key === entryKey(entry) && (
            <span
              className={`pointer-events-none absolute right-1 h-0.5 rounded-full bg-primary ${beside.after ? "bottom-0" : "top-0"}`}
              data-slot="drop-line"
              style={{ left: indent.paddingLeft }}
            />
          )}
        </li>
      ))}
    </ul>
  )
}

/** Une ligne qui se glisse, et près de laquelle on en lâche une autre. */
function Draggable(props: {
  drag: Drag
  entry: Entry
  /** Dossier qui contient la ligne. */
  folder: string[]
  open?: boolean
  children: ReactNode
}) {
  const { entry, folder, open } = props
  const { moved, drop, start, hover } = props.drag
  const key = entryKey(entry)
  const receives = drop && !drop.beside && folderKey(drop.folder) === key

  const target = (event: DragEvent): Drop => {
    const { top, height } = event.currentTarget.getBoundingClientRect()
    const at = (event.clientY - top) / height
    // Au milieu d'un dossier, on lâche dedans ; au bord d'une ligne, à côté.
    if (!isFolder(entry) || at < 0.25 || (at > 0.75 && !open))
      return { folder, beside: { key, after: at > 0.5 } }
    const [first] = entry.entries
    // Le bas d'un dossier déplié touche son premier élément.
    return at > 0.75 && first
      ? {
          folder: entry.path,
          beside: { key: entryKey(first), after: false },
        }
      : { folder: entry.path }
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: le bouton de la ligne garde le clavier
    <div
      className="rounded-md data-moved:opacity-50 data-receives:bg-primary/12 data-receives:ring-1 data-receives:ring-primary data-receives:ring-inset"
      data-moved={(moved && entryKey(moved) === key) || undefined}
      data-receives={receives || undefined}
      draggable
      onDragOver={(e) => hover(e, target(e))}
      onDragStart={(e) => start(e, entry)}
    >
      {props.children}
    </div>
  )
}

function SessionRow({
  session,
  indent,
  ...props
}: Actions & { session: SavedSession; indent: CSSProperties }) {
  const { active, layout } = props.tabActions
  const { finalFocus, takes } = useMenuFocus()
  return (
    <Row
      finalFocus={finalFocus}
      menu={
        <>
          <ContextMenuItem onClick={() => props.onOpenAgain(session)}>
            Ouvrir dans une nouvelle session
          </ContextMenuItem>
          <ContextMenuItem onClick={() => props.onEdit(session)}>
            Modifier
          </ContextMenuItem>
          {active !== null && (
            <>
              <ContextMenuSeparator />
              <SideItems
                active={active}
                layout={layout}
                onPlace={(spot) => takes(() => props.onOpenAt(session, spot))()}
                tab={null}
                verb="Ouvrir"
              />
            </>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem
            onClick={() => props.onDelete(session)}
            variant="destructive"
          >
            Supprimer
          </ContextMenuItem>
        </>
      }
      name={displayName(session)}
      onEdit={() => props.onEdit(session)}
    >
      <ContextMenuTrigger
        className={`${row} pr-8`}
        onClick={() => props.onOpen(session)}
        render={<button type="button" />}
        style={indent}
        title={address(session)}
      >
        <ItemIcon icon={session.icon} kind={sessionKind(session)} />
        <span className="truncate">{displayName(session)}</span>
        {session.name && (
          <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
            {session.host}
          </span>
        )}
      </ContextMenuTrigger>
    </Row>
  )
}

function FolderRow({
  folder,
  indent,
  ...props
}: Actions & { folder: Folder; indent: CSSProperties }) {
  const { path, icon, name } = folder
  const edit = () => props.onEditFolder({ path, icon })
  return (
    <Row
      menu={
        <>
          <ContextMenuItem onClick={() => props.onNew(path)}>
            Nouvelle session
          </ContextMenuItem>
          <ContextMenuItem onClick={() => props.onNewFolder(path)}>
            Nouveau dossier
          </ContextMenuItem>
          <ContextMenuItem onClick={edit}>Modifier</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem
            onClick={() => props.onDeleteFolder(path)}
            variant="destructive"
          >
            Supprimer
          </ContextMenuItem>
        </>
      }
      name={name}
      onEdit={edit}
    >
      <ContextMenuTrigger
        className={`${row} group/folder pr-8`}
        render={<CollapsibleTrigger />}
        style={indent}
      >
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open/folder:rotate-90" />
        <ItemIcon icon={icon} kind="folder" />
        <span className="truncate">{name}</span>
      </ContextMenuTrigger>
    </Row>
  )
}

/** Une ligne, son menu au clic droit et son crayon au survol. */
function Row(props: {
  name: string
  menu: ReactNode
  finalFocus?: () => boolean
  onEdit: () => void
  children: ReactNode
}) {
  return (
    <div className="group relative">
      <ContextMenu>
        {props.children}
        <ContextMenuPopup finalFocus={props.finalFocus}>
          {props.menu}
        </ContextMenuPopup>
      </ContextMenu>
      <Button
        aria-label={`Modifier ${props.name}`}
        className="absolute top-0.5 right-0.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
        onClick={props.onEdit}
        size="icon-xs"
        variant="ghost"
      >
        <PencilIcon />
      </Button>
    </div>
  )
}

const WIDTH = { min: 180, initial: 256, max: 560, step: 16 }

/** Bord droit de la barre : se tire à la souris ou aux flèches, double-clic pour revenir au départ. */
function ResizeHandle(props: {
  width: number
  onChange: (width: number) => void
}) {
  const resize = (width: number) =>
    props.onChange(Math.round(Math.min(WIDTH.max, Math.max(WIDTH.min, width))))
  return (
    // biome-ignore lint/a11y/useSemanticElements: un <hr> ne se manipule pas
    <div
      aria-label="Largeur de la barre latérale"
      aria-orientation="vertical"
      aria-valuemax={WIDTH.max}
      aria-valuemin={WIDTH.min}
      aria-valuenow={props.width}
      // Hors de la barre : son bord intérieur revient à la barre de défilement.
      className="absolute inset-y-0 -right-2 z-10 w-2 cursor-col-resize touch-none outline-none after:absolute after:inset-y-0 after:-left-px after:w-0.5 after:transition-colors hover:after:bg-primary/50 focus-visible:after:bg-ring active:after:bg-primary"
      onDoubleClick={() => resize(WIDTH.initial)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") resize(props.width - WIDTH.step)
        if (e.key === "ArrowRight") resize(props.width + WIDTH.step)
      }}
      // Un clic ici ne doit pas retirer le clavier au terminal.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) =>
        e.button === 0 && e.currentTarget.setPointerCapture(e.pointerId)
      }
      onPointerMove={(e) => {
        // La barre touche le bord gauche de la fenêtre.
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(e.clientX)
      }}
      role="separator"
      tabIndex={0}
    />
  )
}
