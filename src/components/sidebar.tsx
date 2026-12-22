import {
  ChevronRightIcon,
  FolderPlusIcon,
  ImportIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { type CSSProperties, type ReactNode, useState } from "react"
import { ItemIcon } from "@/components/item-icon"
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
import type { Library, SavedFolder, SavedSession } from "@/lib/backend"
import {
  address,
  buildTree,
  displayName,
  type Folder,
  filterLibrary,
} from "@/lib/sessions"
import { useStored } from "@/lib/use-stored"

type Actions = {
  onOpen: (session: SavedSession) => void
  onOpenAgain: (session: SavedSession) => void
  onEdit: (session: SavedSession) => void
  onDelete: (session: SavedSession) => void
  /** Le chemin est celui du dossier qui accueille la nouveauté. */
  onNew: (folder: string[]) => void
  onNewFolder: (parent: string[]) => void
  onEditFolder: (folder: SavedFolder) => void
  onDeleteFolder: (path: string[]) => void
}

type Props = Actions & {
  tabs: Tab[]
  activeTab: number | null
  library: Library
  expanded: string[]
  onExpand: (key: string, open: boolean) => void
  onSelect: (tab: number) => void
  onClose: (tab: number) => void
  onImport: () => void
  onKeys: () => void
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
          variant="outline"
        >
          <PlusIcon />
        </Button>
      </div>

      {/* La place réservée à la barre de défilement tient lieu de marge droite. */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2 pl-2 [scrollbar-gutter:stable]">
        {props.tabs.length > 0 && (
          <section aria-label="Sessions ouvertes" className="mb-3">
            <Title count={props.tabs.length}>Ouvertes</Title>
            <ul>
              {props.tabs.map((tab) => (
                <li className="group relative" key={tab.id}>
                  <button
                    aria-current={tab.id === props.activeTab || undefined}
                    className={`${row} pr-8 pl-2 aria-[current]:bg-primary/12 aria-[current]:text-foreground`}
                    onAuxClick={(e) => e.button === 1 && props.onClose(tab.id)}
                    onClick={() => props.onSelect(tab.id)}
                    title={address(tab.session)}
                    type="button"
                  >
                    <StatusDot tab={tab} />
                    <ItemIcon icon={tab.session.icon} kind="server" />
                    <span className="truncate">{displayName(tab.session)}</span>
                  </button>
                  <Button
                    aria-label={`Fermer ${displayName(tab.session)}`}
                    className="absolute top-0.5 right-0.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                    onClick={() => props.onClose(tab.id)}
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

        <section aria-label="Sessions enregistrées">
          <div className="flex items-center">
            <Title count={found.sessions.length}>Enregistrées</Title>
            <Button
              aria-label="Nouveau dossier"
              className="mr-0.5"
              onClick={() => props.onNewFolder([])}
              size="icon-xs"
              title="Nouveau dossier"
              variant="ghost"
            >
              <FolderPlusIcon />
            </Button>
          </div>
          {!first && found.folders.length === 0 && (
            <p className="px-2 py-1 text-muted-foreground text-sm">
              {searching ? "Aucun résultat." : "Aucune session pour l'instant."}
            </p>
          )}
          <Branch
            {...props}
            depth={0}
            folder={buildTree(found)}
            searching={searching}
          />
        </section>
      </div>

      <div className="border-t p-2">
        <Button
          aria-current={props.showsKeys || undefined}
          className="w-full justify-start aria-[current]:bg-primary/12"
          onClick={props.onKeys}
          size="sm"
          variant="ghost"
        >
          <KeyRoundIcon />
          Clés SSH
        </Button>
        <Button
          className="w-full justify-start"
          onClick={props.onImport}
          size="sm"
          variant="ghost"
        >
          <ImportIcon />
          Importer depuis MobaXterm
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

type BranchProps = Actions & {
  folder: Folder
  depth: number
  searching: boolean
  expanded: string[]
  onExpand: Props["onExpand"]
}

function Branch({ folder, depth, ...props }: BranchProps) {
  const indent = { paddingLeft: `${depth * 0.875 + 0.5}rem` }
  return (
    <ul>
      {folder.folders.map((child) => (
        <li key={child.key}>
          <Collapsible
            onOpenChange={(open) => props.onExpand(child.key, open)}
            // Pendant une recherche, tout ce qui correspond doit être visible.
            open={props.searching || props.expanded.includes(child.key)}
          >
            <FolderRow {...props} folder={child} indent={indent} />
            <CollapsiblePanel>
              <Branch {...props} depth={depth + 1} folder={child} />
            </CollapsiblePanel>
          </Collapsible>
        </li>
      ))}
      {folder.sessions.map((session) => (
        <li key={session.id}>
          <Row
            menu={
              <>
                <ContextMenuItem onClick={() => props.onOpenAgain(session)}>
                  Ouvrir dans une nouvelle session
                </ContextMenuItem>
                <ContextMenuItem onClick={() => props.onEdit(session)}>
                  Modifier
                </ContextMenuItem>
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
              <ItemIcon icon={session.icon} kind="server" />
              <span className="truncate">{displayName(session)}</span>
              {session.name && (
                <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                  {session.host}
                </span>
              )}
            </ContextMenuTrigger>
          </Row>
        </li>
      ))}
    </ul>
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
  onEdit: () => void
  children: ReactNode
}) {
  return (
    <div className="group relative">
      <ContextMenu>
        {props.children}
        <ContextMenuPopup>{props.menu}</ContextMenuPopup>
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
