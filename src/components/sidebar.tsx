import {
  ChevronRightIcon,
  FolderIcon,
  ImportIcon,
  KeyRoundIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import { useState } from "react"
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
import type { SavedSession } from "@/lib/backend"
import {
  address,
  buildTree,
  displayName,
  type Folder,
  filterSessions,
} from "@/lib/sessions"

type Actions = {
  onOpen: (session: SavedSession) => void
  onOpenAgain: (session: SavedSession) => void
  onEdit: (session: SavedSession) => void
  onDelete: (session: SavedSession) => void
}

type Props = Actions & {
  tabs: Tab[]
  activeTab: number | null
  sessions: SavedSession[]
  expanded: string[]
  onExpand: (key: string, open: boolean) => void
  onSelect: (tab: number) => void
  onClose: (tab: number) => void
  onNew: () => void
  onImport: () => void
  onKeys: () => void
  showsKeys: boolean
}

const row =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md pr-1 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"

export function Sidebar(props: Props) {
  const [query, setQuery] = useState("")
  const found = filterSessions(props.sessions, query)
  const searching = query.trim() !== ""
  const [first] = found

  return (
    <nav
      aria-label="Sessions"
      className="flex w-64 shrink-0 flex-col border-r bg-card"
    >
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
          onClick={props.onNew}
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
          <Title count={found.length}>Enregistrées</Title>
          {found.length === 0 && (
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
    <h2 className="flex justify-between px-2 py-1.5 font-medium text-muted-foreground text-xs">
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
            <CollapsibleTrigger className={`${row} group`} style={indent}>
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
              <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{child.name}</span>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <Branch {...props} depth={depth + 1} folder={child} />
            </CollapsiblePanel>
          </Collapsible>
        </li>
      ))}
      {folder.sessions.map((session) => (
        <li className="group relative" key={session.id}>
          <ContextMenu>
            <ContextMenuTrigger
              className={`${row} pr-8`}
              onClick={() => props.onOpen(session)}
              render={<button type="button" />}
              style={indent}
              title={address(session)}
            >
              <span className="truncate">{displayName(session)}</span>
              {session.name && (
                <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                  {session.host}
                </span>
              )}
            </ContextMenuTrigger>
            <ContextMenuPopup>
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
            </ContextMenuPopup>
          </ContextMenu>
          <Button
            aria-label={`Modifier ${displayName(session)}`}
            className="absolute top-0.5 right-0.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
            onClick={() => props.onEdit(session)}
            size="icon-xs"
            variant="ghost"
          >
            <PencilIcon />
          </Button>
        </li>
      ))}
    </ul>
  )
}
