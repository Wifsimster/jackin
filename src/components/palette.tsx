import type { LucideIcon } from "lucide-react"
import { type ReactNode, useLayoutEffect, useState } from "react"
import { ItemIcon, sessionKind } from "@/components/item-icon"
import { StatusDot, type Tab } from "@/components/status"
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandShortcut,
} from "@/components/ui/command"
import type { Library, SavedSession } from "@/lib/backend"
import {
  address,
  buildTree,
  displayName,
  joinFolder,
  listSessions,
  matches,
} from "@/lib/sessions"
import { numberShortcut } from "@/lib/shortcuts"

export type Action = {
  name: string
  Icon: LucideIcon
  shortcut?: string
  run: () => void
}

type Item = {
  key: string
  name: string
  /** Cherché et affiché après le nom. */
  details: string[]
  icon: ReactNode
  shortcut?: string
  run: () => void
}
type Group = { label: string; items: Item[] }

/** Va à une session ou lance une action, sans la souris. À monter à l'ouverture. */
export function Palette(props: {
  tabs: Tab[]
  library: Library
  actions: Action[]
  onSelect: (tab: number) => void
  onOpen: (session: SavedSession) => void
  onClose: () => void
}) {
  const { tabs, library, actions, onClose } = props
  useKeyboardReturn()

  const describe = (session: SavedSession) => ({
    name: displayName(session),
    details: [
      joinFolder(session.folder),
      session.name ? address(session) : "",
    ].filter(Boolean),
  })
  const isOpen = (session: SavedSession) =>
    tabs.some((tab) => tab.session.id === session.id)
  const groups: Group[] = [
    {
      label: "Ouvertes",
      items: tabs.map((tab, index) => ({
        ...describe(tab.session),
        key: `tab-${tab.id}`,
        icon: (
          <>
            <StatusDot tab={tab} />
            <ItemIcon icon={tab.session.icon} kind={sessionKind(tab.session)} />
          </>
        ),
        shortcut: numberShortcut(index),
        run: () => props.onSelect(tab.id),
      })),
    },
    {
      label: "Enregistrées",
      items: listSessions(buildTree(library))
        .filter((session) => !isOpen(session))
        .map((session) => ({
          ...describe(session),
          key: session.id,
          icon: <ItemIcon icon={session.icon} kind={sessionKind(session)} />,
          run: () => props.onOpen(session),
        })),
    },
    {
      label: "Actions",
      items: actions.map(({ Icon, ...action }) => ({
        ...action,
        key: action.name,
        details: [],
        icon: <Icon className="size-3.5 shrink-0 text-muted-foreground" />,
      })),
    },
  ]

  return (
    <CommandDialog onOpenChange={(open) => !open && onClose()} open>
      <CommandDialogPopup aria-label="Aller à…" finalFocus={false}>
        <Command
          filter={(item, query) => {
            const { name, details } = item as Item
            return matches([name, ...details], query)
          }}
          items={groups.filter((group) => group.items.length > 0)}
        >
          <CommandInput
            aria-label="Session ou action"
            placeholder="Aller à une session, lancer une action"
          />
          <CommandPanel>
            <CommandEmpty>Aucun résultat.</CommandEmpty>
            <CommandList>
              {(group: Group) => (
                <CommandGroup items={group.items} key={group.label}>
                  <CommandGroupLabel>{group.label}</CommandGroupLabel>
                  <CommandCollection>
                    {(item: Item) => (
                      <CommandItem
                        className="gap-2"
                        key={item.key}
                        onClick={() => {
                          onClose()
                          item.run()
                        }}
                        value={item}
                      >
                        {item.icon}
                        <span className="truncate">{item.name}</span>
                        <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                          {item.details.join(" · ")}
                        </span>
                        {item.shortcut && (
                          <CommandShortcut className="shrink-0 tracking-normal">
                            {item.shortcut}
                          </CommandShortcut>
                        )}
                      </CommandItem>
                    )}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  )
}

/**
 * Rend le clavier à qui l'avait, avant que l'action choisie ne le prenne à son tour. `finalFocus`
 * passerait après elle, et le retirerait à la session ou au dialogue qui vient de s'ouvrir.
 */
function useKeyboardReturn() {
  const [before] = useState(() => document.activeElement)
  useLayoutEffect(
    () => () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true })
    },
    [before],
  )
}
