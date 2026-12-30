import {
  ActivityIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  Columns2Icon,
  DatabaseBackupIcon,
  DownloadIcon,
  FolderPlusIcon,
  ImportIcon,
  InfoIcon,
  KeyboardIcon,
  KeyRoundIcon,
  PanelLeftIcon,
  PlusIcon,
  RotateCwIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  TextSearchIcon,
  UnplugIcon,
} from "lucide-react"
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import { AgentDialog } from "@/components/agent-dialog"
import { BackupsDialog } from "@/components/backups-dialog"
import { ErrorMessage } from "@/components/error-message"
import { FolderDialog, type FolderEdit } from "@/components/folder-dialog"
import { KeysView } from "@/components/keys-view"
import type { MonitorSettings } from "@/components/monitor-bar"
import { type Action, Palette } from "@/components/palette"
import { Dividers, type Dragged, DropArea, Pane } from "@/components/panes"
import {
  ConfirmDialog,
  PromptDialog,
  type Question,
} from "@/components/prompts"
import { ScreenView } from "@/components/screen-view"
import { SessionForm } from "@/components/session-form"
import { SettingsDialog, type SettingsTab } from "@/components/settings-dialog"
import { Sidebar } from "@/components/sidebar"
import { isLive, newTab, StatusDot, type Tab } from "@/components/status"
import { TerminalView } from "@/components/terminal-view"
import { TitleBar } from "@/components/title-bar"
import { Button } from "@/components/ui/button"
import { useAgents } from "@/lib/agents"
import {
  answerPrompt,
  deleteFolder,
  deleteSession,
  type ImportReport,
  importSessions,
  importSshConfig,
  installUpdate,
  isPortable,
  type Library,
  moveItem,
  onUpdateReady,
  pickImport,
  readLibrary,
  type SavedFolder,
  type SavedSession,
  type SessionEvent,
  saveFolder,
  saveSession,
  saveText,
} from "@/lib/backend"
import {
  type Layout,
  place,
  rects,
  resize,
  type Spot,
  single,
  tabsOf,
  without,
} from "@/lib/layout"
import { afterLoss, planRetry } from "@/lib/retry"
import {
  address,
  type Drop,
  displayName,
  type Entry,
  emptySession,
  folderKeys,
  isFolder,
  isInside,
  orderAfter,
  rebase,
  rebaseKeys,
  sortFolders,
  toItem,
} from "@/lib/sessions"
import { useSettings } from "@/lib/settings"
import { type Shortcut, useShortcuts } from "@/lib/shortcuts"
import { outputName } from "@/lib/terminal-text"
import { useStored } from "@/lib/use-stored"

/** Les versions qui ne se reconnectaient pas au lancement ne retenaient que l'identifiant. */
type Remembered = string | { id: string; live: boolean }

/** `form` a sa propre clé : en rouvrir un autre repart d'un formulaire neuf. */
type View =
  | { kind: "tab"; id: number }
  | { kind: "form"; key: number; session: SavedSession }
  | { kind: "keys" }

/** `session/ importée/` : chaque « / » devient un « s » au pluriel. */
const count = (n: number, text: string) =>
  `${n} ${text.replaceAll("/", n > 1 ? "s" : "")}`

export function App() {
  const [library, setLibrary] = useState<Library>({ folders: [], sessions: [] })
  const { folders, sessions } = library
  const [tabs, setTabs] = useState<Tab[]>([])
  const [view, setView] = useState<View>({
    kind: "form",
    key: 0,
    session: emptySession,
  })
  /** Sessions affichées ensemble tant que l'une d'elles est choisie. Vide si l'écran n'est pas divisé. */
  const [split, setSplit] = useState<Layout>([])
  const [dragged, setDragged] = useState<Dragged | null>(null)
  const endDrag = useCallback(() => setDragged(null), [])
  const [notice, setNotice] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const [folderEdit, setFolderEdit] = useState<FolderEdit | null>(null)
  /** Pourquoi les sessions sont illisibles. */
  const [problem, setProblem] = useState<string | null>(null)
  const [backups, setBackups] = useState(false)
  const [settings, changeSettings, resetSettings] = useSettings()
  const keys = settings.shortcuts
  /** Onglet des réglages, s'ils sont ouverts. */
  const [setup, setSetup] = useState<SettingsTab | null>(null)
  const [palette, setPalette] = useState(false)
  const [update, setUpdate] = useState<string | null>(null)
  const [portable, setPortable] = useState(false)
  const [sidebar, setSidebar] = useStored("jackin.sidebar", true)
  const [expanded, setExpanded] = useStored<string[]>("jackin.folders", [])
  const [monitor, setMonitor] = useStored<MonitorSettings>("jackin.monitor", {
    enabled: true,
    hidden: [],
  })
  /** Sessions ouvertes, à retrouver au prochain lancement. */
  const [remembered, setRemembered] = useStored<Remembered[]>("jackin.tabs", [])
  const restored = useRef(false)
  /** Onglet dans lequel on cherche. */
  const [searching, setSearching] = useState<number | null>(null)
  const readers = useRef(new Map<number, () => string>())
  /** Envoie des touches à un Bureau à distance. */
  const pressers = useRef(new Map<number, (...codes: string[]) => void>())
  const nextId = useRef(1)

  const fail = (reason: unknown) => setNotice(String(reason))
  const {
    agents,
    orders,
    answer: answerAgent,
  } = useAgents(settings.agents, fail)
  const order = orders[0]
  const refresh = async () => {
    const read = await readLibrary()
    setLibrary(read)
    return read
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: au démarrage seulement
  useEffect(() => {
    refresh().then(restoreTabs, (reason) => {
      setProblem(String(reason))
      setBackups(true)
    })
    void isPortable().then(setPortable)
    const listening = onUpdateReady(setUpdate)
    return () => void listening.then((stop) => stop())
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 10_000)
    return () => clearTimeout(timer)
  }, [notice])

  /** Ce qui était connecté se reconnecte ; une session déjà terminée attend un clic. */
  const restoreTabs = ({ sessions }: Library) => {
    if (restored.current) return
    restored.current = true
    if (!settings.restoreTabs) return
    const back = remembered.flatMap((entry) => {
      const { id, live } =
        typeof entry === "string" ? { id: entry, live: true } : entry
      const session = sessions.find((session) => session.id === id)
      if (!session) return []
      const connects = live && session.user !== ""
      const tab = newTab(
        nextId.current++,
        session,
        connects ? "connecting" : "idle",
      )
      // Personne n'a cliqué : sans réseau, l'essai se répète comme après une coupure.
      return { ...tab, retries: connects && settings.reconnect ? 1 : 0 }
    })
    setTabs((all) => [...back, ...all])
    const first = back.find((tab) => tab.status === "connecting")
    if (first)
      setView((current) =>
        current.kind === "form" && current.key === 0
          ? { kind: "tab", id: first.id }
          : current,
      )
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: `setRemembered` ne change jamais
  useEffect(() => {
    if (restored.current)
      setRemembered(
        tabs.map((tab) => ({ id: tab.session.id, live: isLive(tab) })),
      )
  }, [tabs])

  const showForm = (session: SavedSession) =>
    setView({ kind: "form", key: nextId.current++, session })
  const showTab = (id: number) => setView({ kind: "tab", id })
  const patch = (id: number, change: Partial<Tab>) =>
    setTabs((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)))

  const active =
    view.kind === "tab" ? tabs.find((tab) => tab.id === view.id) : undefined
  const grouped = tabsOf(split)
  /** Ce qui est à l'écran : vide sur un formulaire ou les clés. */
  const layout = !active
    ? []
    : grouped.includes(active.id)
      ? split
      : single(active.id)
  const shown = rects(layout)

  const show = (id: number, spot: Spot) => {
    const next = place(shown.has(spot.target) ? layout : split, id, spot)
    // Prendre la place d'une session seule ne divise pas l'écran.
    if (tabsOf(next).length > 1) setSplit(next)
    showTab(id)
  }
  const alone = (id: number) => {
    setSplit([])
    showTab(id)
  }
  /** Retire une session de l'écran divisé, et donne celle qui prend le clavier à sa place. */
  const detach = (id: number) => {
    const index = grouped.indexOf(id)
    if (index < 0) return
    const rest = without(split, id)
    const left = tabsOf(rest)
    setSplit(left.length > 1 ? rest : [])
    return left[Math.min(index, left.length - 1)]
  }

  const openNew = (session: SavedSession, spot?: Spot) => {
    // Session importée sans utilisateur : à compléter une fois.
    if (!session.user) {
      setNotice("Indique l'utilisateur de cette session")
      return showForm(session)
    }
    const id = nextId.current++
    setTabs((all) => [...all, newTab(id, session, "connecting")])
    if (spot) show(id, spot)
    else showTab(id)
  }
  const open = (session: SavedSession) => {
    const existing = tabs.find((tab) => tab.session.id === session.id)
    if (!existing) return openNew(session)
    if (existing.status === "idle") return reconnect(existing, session)
    showTab(existing.id)
  }
  /** Une session déjà ouverte vient à cet endroit ; la viser elle-même en ouvre une seconde. */
  const bring = (moved: Dragged, spot: Spot) => {
    if ("tab" in moved) return show(moved.tab, spot)
    const { session } = moved
    const existing = tabs.find(
      (tab) => tab.session.id === session.id && tab.id !== spot.target,
    )
    if (!existing) return openNew(session, spot)
    if (existing.status === "idle" && session.user)
      relaunch(existing, session, 0)
    show(existing.id, spot)
  }
  const relaunch = (tab: Tab, session: SavedSession, retries: number) =>
    patch(tab.id, {
      attempt: tab.attempt + 1,
      session,
      status: "connecting",
      message: undefined,
      prompt: null,
      retries,
      retryAt: null,
    })
  const reconnect = (tab: Tab, session: SavedSession) => {
    // Importée sans utilisateur : à compléter une fois, comme pour une nouvelle.
    if (!session.user) {
      setNotice("Indique l'utilisateur de cette session")
      return showForm(session)
    }
    relaunch(tab, session, 0)
    showTab(tab.id)
  }
  /** La session a pu être modifiée depuis son ouverture. */
  const current = (tab: Tab) =>
    sessions.find((s) => s.id === tab.session.id) ?? tab.session
  const retry = useEffectEvent((tab: Tab) =>
    relaunch(tab, current(tab), tab.retries + 1),
  )
  useEffect(() => {
    const timers = tabs.map((tab) =>
      tab.retryAt === null
        ? undefined
        : setTimeout(
            () => retry(tab),
            // Très négatif, le délai déborderait et deviendrait positif.
            Math.max(0, tab.retryAt - Date.now()),
          ),
    )
    return () => timers.forEach(clearTimeout)
  }, [tabs])
  useEffect(() => {
    // Le réseau revient : inutile d'attendre la fin d'un long délai.
    const hurry = () =>
      setTabs((all) =>
        all.map((t) => (t.retryAt === null ? t : { ...t, retryAt: 0 })),
      )
    window.addEventListener("online", hurry)
    return () => window.removeEventListener("online", hurry)
  }, [])
  const close = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    const left = tabs.filter((tab) => tab.id !== id)
    setTabs(left)
    const other = detach(id)
    if (view.kind !== "tab" || view.id !== id) return
    if (other !== undefined) return showTab(other)
    const neighbour = left[Math.min(index, left.length - 1)]
    if (neighbour) showTab(neighbour.id)
    else showForm(emptySession)
  }

  const expand = (folder: string[]) =>
    setExpanded((keys) => [...new Set([...keys, ...folderKeys(folder)])])
  const submit = async (session: SavedSession, connect: boolean) => {
    const saved = await saveSession(session)
    await refresh()
    expand(saved.folder)
    const { name, icon, folder } = saved
    setTabs((all) =>
      all.map((tab) =>
        tab.session.id === saved.id
          ? { ...tab, session: { ...tab.session, name, icon, folder } }
          : tab,
      ),
    )
    if (connect) {
      // Corriger une session en échec la relance, sans laisser l'ancienne ouverte.
      const failed = tabs.find(
        (tab) =>
          tab.session.id === saved.id &&
          (tab.status === "failed" || tab.status === "idle"),
      )
      return failed ? reconnect(failed, saved) : openNew(saved)
    }
    setNotice(`${displayName(saved)} enregistrée`)
    showForm(saved)
  }
  const remove = (session: SavedSession) =>
    setQuestion({
      title: `Supprimer « ${displayName(session)} » ?`,
      description:
        "Ses mots de passe retenus seront oubliés, sauf si une autre session s'en sert.",
      action: "Supprimer",
      onAccept: () => {
        deleteSession(session.id).then(refresh).catch(fail)
        if (view.kind === "form" && view.session.id === session.id)
          showForm(emptySession)
      },
    })
  /** Ce qui est ouvert suit son dossier : l'enregistrer ensuite ne doit pas recréer l'ancien. */
  const relocate = (folderOf: (session: SavedSession) => string[]) => {
    const move = (session: SavedSession) => ({
      ...session,
      folder: folderOf(session),
    })
    setView((current) =>
      current.kind === "form"
        ? { ...current, session: move(current.session) }
        : current,
    )
    setTabs((all) => all.map((tab) => ({ ...tab, session: move(tab.session) })))
  }
  const relocateFolder = (from: string[], to: string[]) => {
    relocate((session) => rebase(session.folder, from, to))
    setExpanded((keys) => rebaseKeys(keys, folders, from, to))
  }
  const submitFolder = async (from: string[] | null, folder: SavedFolder) => {
    await saveFolder(from, folder)
    if (from) relocateFolder(from, folder.path)
    expand(folder.path.slice(0, -1))
    await refresh()
  }
  const move = async (moved: Entry, drop: Drop) => {
    const { folder } = drop
    const order = orderAfter(library, moved, drop)
    if (!order) return
    await moveItem(toItem(moved), folder, order)
    if (isFolder(moved)) relocateFolder(moved.path, [...folder, moved.name])
    else relocate((s) => (s.id === moved.id ? folder : s.folder))
    expand(folder)
    await refresh()
  }
  const removeFolder = async (path: string[], keepContent: boolean) => {
    await deleteFolder(path, keepContent)
    const parent = path.slice(0, -1)
    if (keepContent)
      setExpanded((keys) => rebaseKeys(keys, folders, path, parent))
    else if (
      view.kind === "form" &&
      view.session.id &&
      isInside(view.session.folder, path)
    )
      showForm(emptySession)
    relocate((session) => rebase(session.folder, path, parent))
    await refresh()
  }
  const askRemoveFolder = (path: string[]) => {
    const inside = sessions.filter((s) => isInside(s.folder, path)).length
    const subfolders = folders.filter((f) => isInside(f.path, path)).length - 1
    const content = [
      inside && count(inside, "session/"),
      subfolders && count(subfolders, "sous-dossier/"),
    ].filter(Boolean)
    const run = (keepContent: boolean) => () =>
      void removeFolder(path, keepContent).catch(fail)
    const title = `Supprimer le dossier « ${path.at(-1)} » ?`
    if (!content.length)
      return setQuestion({
        title,
        description: "Il est vide.",
        action: "Supprimer",
        onAccept: run(false),
      })
    setQuestion({
      title,
      description: `Il contient ${content.join(" et ")}. Garder le contenu le remonte d'un niveau ; tout supprimer oublie aussi les mots de passe retenus, sauf si une autre session s'en sert.`,
      action: "Tout supprimer",
      onAccept: run(false),
      alternative: { action: "Garder le contenu", onAccept: run(true) },
    })
  }
  const runImport = async () => {
    const path = await pickImport()
    if (!path) return
    await reportImport(await importSessions(path))
  }
  const reportImport = async (report: ImportReport) => {
    await refresh()
    const parts = [count(report.added, "session/ importée/")]
    if (report.known) parts.push(count(report.known, "déjà présente/"))
    const skipped = Object.entries(report.skipped)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(", ")
    if (skipped) parts.push(`ignorées : ${skipped}`)
    setNotice(parts.join(" · "))
  }

  const startSshImport = () =>
    void importSshConfig().then(reportImport).catch(fail)
  const startImport = () => void runImport().catch(fail)

  const onEvent = (id: number, event: SessionEvent) => {
    switch (event.type) {
      case "notice":
        return setNotice(event.message)
      case "connected":
        return patch(id, {
          status: "connected",
          opened: true,
          connectedAt: Date.now(),
        })
      case "failed":
        return setTabs((all) =>
          all.map((tab) => {
            if (tab.id !== id) return tab
            // Seul un essai automatique se répète : une première connexion doit dire son échec.
            const change: Partial<Tab> =
              event.temporary && tab.retries > 0
                ? planRetry(tab, Date.now())
                : { status: "failed", message: event.message, prompt: null }
            return { ...tab, ...change }
          }),
        )
      case "closed":
        if (event.lost)
          return setTabs((all) =>
            all.map((tab) =>
              tab.id === id
                ? {
                    ...tab,
                    ...afterLoss(tab, Date.now()),
                    ...(!settings.reconnect && { retryAt: null }),
                  }
                : tab,
            ),
          )
        return patch(id, {
          status: "ended",
          prompt: null,
          message:
            event.message ??
            (event.status === null
              ? "Session terminée"
              : `Session terminée (code ${event.status})`),
        })
      default:
        return patch(id, { prompt: event })
    }
  }

  const install = () => {
    const live = tabs.filter((tab) => tab.status === "connected").length
    const run = () => void installUpdate().catch(fail)
    if (!live || portable) return run()
    setQuestion({
      title: `Installer la ${update} ?`,
      description: `JackIn va redémarrer et couper ${live} session${live > 1 ? "s" : ""}.`,
      action: "Installer",
      onAccept: run,
    })
  }

  const divided = shown.size > 1
  // Une question d'une autre session affichée : y aller, pour qu'on voie quel serveur la pose.
  const asking =
    active && !active.prompt
      ? tabs.find((tab) => tab.prompt && shown.has(tab.id))
      : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: seulement quand la question arrive
  useEffect(() => {
    if (asking) showTab(asking.id)
  }, [asking?.id])
  const prompt = active?.prompt
  const answer = (answers: string[] | null, remember = false) => {
    if (!active || !prompt) return
    void answerPrompt(prompt.id, answers, remember)
    patch(active.id, { prompt: null })
  }

  const showKeys = () => setView({ kind: "keys" })
  const toggleMonitor = () =>
    setMonitor({ ...monitor, enabled: !monitor.enabled })
  /** Session ouverte suivante ou précédente, en boucle. */
  const step = (by: 1 | -1) => {
    const index = active ? tabs.indexOf(active) : -1
    // Depuis un autre écran, on entre par la première ou par la dernière.
    const from = index < 0 && by < 0 ? 0 : index
    const next = tabs.at((from + by) % tabs.length)
    if (next) showTab(next.id)
  }
  const toggleSplit = () => {
    if (divided) return setSplit([])
    if (active) openNew(current(active), { target: active.id, side: "right" })
  }
  const tabActions = {
    layout,
    split,
    active: active?.id ?? null,
    onPlace: show,
    onAlone: alone,
    onDetach: (id: number) => {
      const other = detach(id)
      if (active && other !== undefined)
        showTab(id === active.id ? other : active.id)
    },
    onClose: close,
  }
  /** La session affichée, si elle a un terminal. */
  const terminal = active?.session.rdp ? undefined : active
  const press = (...codes: string[]) =>
    active && pressers.current.get(active.id)?.(...codes)
  const shortcuts: Record<Shortcut, () => void> = {
    palette: () => setPalette(!palette),
    next: () => step(1),
    previous: () => step(-1),
    new: () => showForm(emptySession),
    close: () => active && close(active.id),
    sidebar: () => setSidebar(!sidebar),
    search: () => terminal && setSearching(terminal.id),
    split: toggleSplit,
    settings: () => setSetup("Terminal"),
  }
  const saveOutput = async (tab: Tab) => {
    const text = readers.current.get(tab.id)?.()
    if (!text) return
    const path = await saveText(
      outputName(displayName(tab.session), new Date()),
      text,
    )
    if (path) setNotice(`Affichage enregistré dans ${path}`)
  }
  useShortcuts(
    keys,
    // `data-open` : un dialogue qui finit de se fermer a déjà rendu le clavier.
    () =>
      palette ||
      !document.querySelector(":is([role=dialog], [role=menu])[data-open]"),
    (shortcut) => {
      setPalette(false)
      if (typeof shortcut === "string") return shortcuts[shortcut]()
      const tab = tabs[shortcut]
      if (tab) showTab(tab.id)
    },
  )
  const actions = [
    {
      name: "Nouvelle session",
      Icon: PlusIcon,
      shortcut: keys.new,
      run: shortcuts.new,
    },
    tabs.length > 1 && {
      name: "Session suivante",
      Icon: ArrowDownIcon,
      shortcut: keys.next,
      run: shortcuts.next,
    },
    tabs.length > 1 && {
      name: "Session précédente",
      Icon: ArrowUpIcon,
      shortcut: keys.previous,
      run: shortcuts.previous,
    },
    active && {
      name: divided
        ? "Ne plus diviser l'écran"
        : `Ouvrir ${displayName(active.session)} une seconde fois, à côté`,
      Icon: Columns2Icon,
      shortcut: keys.split,
      run: shortcuts.split,
    },
    active?.status === "connected" &&
      active.session.rdp && {
        name: "Envoyer Ctrl+Alt+Suppr",
        Icon: KeyboardIcon,
        run: () => press("ControlLeft", "AltLeft", "Delete"),
      },
    active?.status === "connected" &&
      active.session.rdp && {
        name: "Envoyer la touche Windows",
        Icon: KeyboardIcon,
        run: () => press("MetaLeft"),
      },
    terminal?.opened && {
      name: "Rechercher dans le terminal",
      Icon: TextSearchIcon,
      shortcut: keys.search,
      run: shortcuts.search,
    },
    terminal?.opened && {
      name: "Enregistrer l'affichage dans un fichier",
      Icon: SaveIcon,
      run: () => void saveOutput(terminal).catch(fail),
    },
    active?.status === "ended" && {
      name: "Reconnecter",
      Icon: RotateCwIcon,
      run: () => reconnect(active, current(active)),
    },
    active && {
      name: `${active.status === "connected" ? "Déconnecter" : "Fermer"} ${displayName(active.session)}`,
      Icon: UnplugIcon,
      shortcut: keys.close,
      run: shortcuts.close,
    },
    {
      name: "Nouveau dossier",
      Icon: FolderPlusIcon,
      run: () => setFolderEdit({ parent: [] }),
    },
    { name: "Clés SSH", Icon: KeyRoundIcon, run: showKeys },
    {
      name: "Sauvegardes des connexions",
      Icon: DatabaseBackupIcon,
      run: () => setBackups(true),
    },
    {
      name: "Importer depuis MobaXterm",
      Icon: ImportIcon,
      run: startImport,
    },
    {
      name: "Importer depuis .ssh/config",
      Icon: ImportIcon,
      run: startSshImport,
    },
    {
      name: `${sidebar ? "Masquer" : "Afficher"} la barre latérale`,
      Icon: PanelLeftIcon,
      shortcut: keys.sidebar,
      run: shortcuts.sidebar,
    },
    {
      name: `${monitor.enabled ? "Masquer" : "Afficher"} le moniteur`,
      Icon: ActivityIcon,
      run: toggleMonitor,
    },
    {
      name: "Réglages",
      Icon: SettingsIcon,
      shortcut: keys.settings,
      run: shortcuts.settings,
    },
    {
      name: "À propos et mesures",
      Icon: InfoIcon,
      run: () => setSetup("À propos"),
    },
  ].filter((action): action is Action => Boolean(action))

  return (
    <div className="flex h-full select-none flex-col">
      <TitleBar session={active?.session} />
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <Sidebar
            expanded={expanded}
            library={library}
            onBackups={() => setBackups(true)}
            onDelete={remove}
            onDeleteFolder={askRemoveFolder}
            onDrag={setDragged}
            onEdit={showForm}
            onEditFolder={(folder) =>
              setFolderEdit({ folder, parent: folder.path.slice(0, -1) })
            }
            onExpand={(key, isOpen) =>
              setExpanded((keys) =>
                isOpen ? [...keys, key] : keys.filter((k) => k !== key),
              )
            }
            onImport={startImport}
            onImportSsh={startSshImport}
            onKeys={showKeys}
            onMove={(moved, drop) => void move(moved, drop).catch(fail)}
            onNew={(folder) => showForm({ ...emptySession, folder })}
            onNewFolder={(parent) => setFolderEdit({ parent })}
            onOpen={open}
            onOpenAgain={openNew}
            onOpenAt={(session, spot) => bring({ session }, spot)}
            onSelect={showTab}
            onSettings={shortcuts.settings}
            shortcuts={keys}
            showsKeys={view.kind === "keys"}
            tabActions={tabActions}
            tabs={tabs}
          />
        )}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {view.kind === "form" && (
            <SessionForm
              folders={sortFolders(folders)}
              key={view.key}
              onNotice={setNotice}
              onSubmit={submit}
              paletteOpen={palette}
              session={view.session}
            />
          )}
          {view.kind === "keys" && (
            <KeysView
              onNotice={setNotice}
              onSave={(session) => saveSession(session).then(refresh)}
              sessions={sessions}
            />
          )}
          <div className={active ? "relative min-h-0 flex-1" : "hidden"}>
            {tabs.map((tab) => (
              <Pane
                actions={tabActions}
                key={tab.id}
                onDrag={setDragged}
                onFocus={() => tab !== active && showTab(tab.id)}
                rect={shown.get(tab.id)}
                tab={tab}
              >
                {tab.status !== "idle" &&
                  (tab.opened || tab.status !== "failed") &&
                  (tab.session.rdp ? (
                    <ScreenView
                      active={tab === active}
                      attempt={tab.attempt}
                      focusKey={view}
                      onEvent={(event) => onEvent(tab.id, event)}
                      onPress={(press) => {
                        if (press) pressers.current.set(tab.id, press)
                        else pressers.current.delete(tab.id)
                      }}
                      saved={tab.session}
                      visible={shown.has(tab.id)}
                    />
                  ) : (
                    <TerminalView
                      active={tab === active}
                      attempt={tab.attempt}
                      focusKey={view}
                      monitor={monitor}
                      onEvent={(event) => onEvent(tab.id, event)}
                      onMonitor={setMonitor}
                      onNotice={setNotice}
                      onReadable={(read) => {
                        if (read) readers.current.set(tab.id, read)
                        else readers.current.delete(tab.id)
                      }}
                      onSearchEnd={() => setSearching(null)}
                      saved={tab.session}
                      searching={searching === tab.id}
                      settings={settings}
                      visible={shown.has(tab.id)}
                    />
                  ))}
                {shown.has(tab.id) && tab.status === "idle" && (
                  <Idle
                    focused={tab === active}
                    onConnect={() => reconnect(tab, current(tab))}
                    tab={tab}
                  />
                )}
                {shown.has(tab.id) && tab.status === "failed" && (
                  <Failure
                    focused={tab === active}
                    onEdit={() => showForm(current(tab))}
                    onRetry={() => reconnect(tab, current(tab))}
                    tab={tab}
                  />
                )}
              </Pane>
            ))}
            <Dividers
              layout={layout}
              onResize={(edge, at) =>
                setSplit((current) => resize(current, edge, at))
              }
            />
          </div>
          {dragged && (
            <DropArea
              dragged={dragged}
              layout={layout}
              onDrop={(spot) => {
                if (spot) bring(dragged, spot)
                else if ("tab" in dragged) showTab(dragged.tab)
                else open(dragged.session)
              }}
              onEnd={endDrag}
            />
          )}
        </div>
      </div>

      <footer className="flex h-9 shrink-0 items-center gap-3 border-t px-2 text-xs">
        <Button
          aria-label="Barre latérale"
          aria-pressed={sidebar}
          onClick={shortcuts.sidebar}
          size="icon-xs"
          title={`Barre latérale (${keys.sidebar})`}
          variant="ghost"
        >
          <PanelLeftIcon />
        </Button>
        <Button
          aria-label="Moniteur"
          aria-pressed={monitor.enabled}
          onClick={toggleMonitor}
          size="icon-xs"
          title="Moniteur"
          variant="ghost"
        >
          <ActivityIcon className={monitor.enabled ? "text-primary" : ""} />
        </Button>
        <Button
          aria-label="Aller à…"
          className="text-muted-foreground"
          onClick={() => setPalette(true)}
          // Un clic ici ne doit pas retirer le clavier au terminal.
          onMouseDown={(e) => e.preventDefault()}
          size="xs"
          title="Aller à une session, lancer une action"
          variant="ghost"
        >
          <SearchIcon />
          {keys.palette}
        </Button>
        {active && (
          <>
            <StatusDot tab={active} />
            {/* À l'étroit, elle cède la place au message : la barre de titre la montre aussi. */}
            <span
              className={`truncate font-mono ${active.status === "ended" ? "max-md:hidden" : ""}`}
            >
              {address(active.session)}
            </span>
            <span className="whitespace-nowrap text-muted-foreground">
              {active.status === "connecting" && "Connexion…"}
              {active.status === "idle" && "Non connectée"}
              {active.status === "ended" && active.message}
              {active.retryAt !== null &&
                `, nouvel essai à ${clock.format(active.retryAt)}`}
            </span>
          </>
        )}
        <span
          aria-live="polite"
          className="min-w-0 flex-1 truncate text-right text-muted-foreground"
          title={notice ?? undefined}
        >
          {notice}
        </span>
        {update && (
          <Button onClick={install} size="xs">
            <DownloadIcon />
            {portable ? "Télécharger" : "Installer"} la {update}
          </Button>
        )}
        {active && active.retryAt !== null && (
          <Button
            onClick={() => patch(active.id, { retryAt: null })}
            size="xs"
            title="Ne plus se reconnecter automatiquement"
            variant="ghost"
          >
            Arrêter
          </Button>
        )}
        {active?.status === "ended" && (
          <Button onClick={() => reconnect(active, current(active))} size="xs">
            Reconnecter
          </Button>
        )}
        {active && (
          <Button
            onClick={shortcuts.close}
            size="xs"
            title={keys.close}
            variant="ghost"
          >
            <UnplugIcon />
            {active.status === "connected" ? "Déconnecter" : "Fermer"}
          </Button>
        )}
      </footer>

      {palette && (
        <Palette
          actions={actions}
          library={library}
          onClose={() => setPalette(false)}
          onOpen={open}
          onSelect={showTab}
          tabs={tabs}
        />
      )}
      {/* Une question attend que la palette se ferme : elle prendrait la saisie en cours. */}
      {prompt && !palette && <PromptDialog onAnswer={answer} prompt={prompt} />}
      {folderEdit && (
        <FolderDialog
          edit={folderEdit}
          folders={folders}
          onClose={() => setFolderEdit(null)}
          onSubmit={submitFolder}
        />
      )}
      {backups && (
        <BackupsDialog
          onClose={() => setBackups(false)}
          onImported={(report) => void reportImport(report).catch(fail)}
          onNotice={setNotice}
          onRestored={async () => {
            await refresh()
            setProblem(null)
            setNotice("Connexions restaurées")
            // Une session disparue ne doit pas revenir en enregistrant l'ancien formulaire.
            if (view.kind === "form" && view.session.id) showForm(emptySession)
          }}
          problem={problem}
        />
      )}
      {setup && (
        <SettingsDialog
          agents={agents}
          onChange={changeSettings}
          onClose={() => setSetup(null)}
          onReset={resetSettings}
          portable={portable}
          settings={settings}
          tab={setup}
        />
      )}
      <ConfirmDialog onClose={() => setQuestion(null)} question={question} />
      {/* Comme une question du serveur, et après elle. */}
      {order && !prompt && !palette && (
        <AgentDialog
          key={order.id}
          onAnswer={(accepted) => answerAgent(order.id, accepted)}
          order={order}
          waiting={orders.length - 1}
        />
      )}
    </div>
  )
}

const clock = new Intl.DateTimeFormat("fr", { timeStyle: "medium" })

/** Un onglet du lancement précédent, dont la session était déjà terminée. */
function Idle(props: { tab: Tab; focused: boolean; onConnect: () => void }) {
  return (
    <main className="grid flex-1 place-items-center p-6">
      <div className="flex max-w-lg flex-col items-center gap-4 text-center">
        <h1 className="font-semibold text-lg">
          {displayName(props.tab.session)}
        </h1>
        <p className="text-muted-foreground text-sm">
          Cette session était terminée quand JackIn s'est fermé.
        </p>
        <Button autoFocus={props.focused} onClick={props.onConnect}>
          Se connecter
        </Button>
      </div>
    </main>
  )
}

function Failure(props: {
  tab: Tab
  focused: boolean
  onRetry: () => void
  onEdit: () => void
}) {
  const actions = (
    <div className="flex shrink-0 gap-2">
      <Button autoFocus={props.focused} onClick={props.onRetry}>
        Réessayer
      </Button>
      <Button onClick={props.onEdit} variant="outline">
        Modifier la session
      </Button>
    </div>
  )
  // Sous le terminal : ce qu'il affichait avant la coupure reste consultable.
  if (props.tab.opened)
    return (
      <div className="flex shrink-0 items-end gap-3 border-t p-3">
        <div className="min-w-0 flex-1">
          <ErrorMessage>{props.tab.message ?? ""}</ErrorMessage>
        </div>
        {actions}
      </div>
    )
  return (
    <main className="grid flex-1 place-items-center p-6">
      <div className="flex max-w-lg flex-col items-center gap-4 text-center">
        <h1 className="font-semibold text-lg">
          {displayName(props.tab.session)} : connexion impossible
        </h1>
        <p
          className="select-text whitespace-pre-wrap text-destructive-foreground text-sm"
          role="alert"
        >
          {props.tab.message}
        </p>
        {actions}
      </div>
    </main>
  )
}
