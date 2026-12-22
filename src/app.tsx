import {
  ActivityIcon,
  DownloadIcon,
  InfoIcon,
  PanelLeftIcon,
  UnplugIcon,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { AboutDialog } from "@/components/about-dialog"
import type { MonitorSettings } from "@/components/monitor-bar"
import {
  ConfirmDialog,
  HostKeyDialog,
  type Question,
  QuestionsDialog,
  SecretDialog,
} from "@/components/prompts"
import { SessionForm } from "@/components/session-form"
import { Sidebar } from "@/components/sidebar"
import { StatusDot, type Tab } from "@/components/status"
import { TerminalView } from "@/components/terminal-view"
import { Button } from "@/components/ui/button"
import {
  answerPrompt,
  deleteSession,
  importSessions,
  installUpdate,
  listSessions,
  onUpdateReady,
  pickImport,
  type SavedSession,
  type SessionEvent,
  saveSession,
} from "@/lib/backend"
import { address, displayName, emptySession, folderKeys } from "@/lib/sessions"
import { useStored } from "@/lib/use-stored"

/** `form` a sa propre clé : en rouvrir un autre repart d'un formulaire neuf. */
type View =
  | { kind: "tab"; id: number }
  | { kind: "form"; key: number; session: SavedSession }

export function App() {
  const [sessions, setSessions] = useState<SavedSession[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  const [view, setView] = useState<View>({
    kind: "form",
    key: 0,
    session: emptySession,
  })
  const [notice, setNotice] = useState<string | null>(null)
  const [question, setQuestion] = useState<Question | null>(null)
  const [about, setAbout] = useState(false)
  const [update, setUpdate] = useState<string | null>(null)
  const [sidebar, setSidebar] = useStored("jackin.sidebar", true)
  const [expanded, setExpanded] = useStored<string[]>("jackin.folders", [])
  const [monitor, setMonitor] = useStored<MonitorSettings>("jackin.monitor", {
    enabled: true,
    hidden: [],
  })
  const nextId = useRef(1)

  const fail = (reason: unknown) => setNotice(String(reason))
  const refresh = () => listSessions().then(setSessions)

  // biome-ignore lint/correctness/useExhaustiveDependencies: au démarrage seulement
  useEffect(() => {
    refresh().catch(fail)
    const listening = onUpdateReady(setUpdate)
    return () => void listening.then((stop) => stop())
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 10_000)
    return () => clearTimeout(timer)
  }, [notice])

  const showForm = (session: SavedSession) =>
    setView({ kind: "form", key: nextId.current++, session })
  const patch = (id: number, change: Partial<Tab>) =>
    setTabs((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)))

  const openNew = (session: SavedSession) => {
    // Session importée sans utilisateur : à compléter une fois.
    if (!session.user) {
      setNotice("Indique l'utilisateur de cette session")
      return showForm(session)
    }
    const id = nextId.current++
    const tab: Tab = {
      id,
      attempt: 0,
      session,
      status: "connecting",
      prompt: null,
    }
    setTabs((all) => [...all, tab])
    setView({ kind: "tab", id })
  }
  const open = (session: SavedSession) => {
    const existing = tabs.find((tab) => tab.session.id === session.id)
    if (!existing) return openNew(session)
    setView({ kind: "tab", id: existing.id })
  }
  const reconnect = (tab: Tab, session: SavedSession) => {
    patch(tab.id, {
      attempt: tab.attempt + 1,
      session,
      status: "connecting",
      message: undefined,
      prompt: null,
    })
    setView({ kind: "tab", id: tab.id })
  }
  /** La session a pu être modifiée depuis son ouverture. */
  const retry = (tab: Tab) =>
    reconnect(tab, sessions.find((s) => s.id === tab.session.id) ?? tab.session)
  const close = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    const left = tabs.filter((tab) => tab.id !== id)
    setTabs(left)
    if (view.kind !== "tab" || view.id !== id) return
    const neighbour = left[Math.min(index, left.length - 1)]
    if (neighbour) setView({ kind: "tab", id: neighbour.id })
    else showForm(emptySession)
  }

  const submit = async (session: SavedSession, connect: boolean) => {
    const saved = await saveSession(session)
    await refresh()
    setExpanded((keys) => [...new Set([...keys, ...folderKeys(saved.folder)])])
    const { name, folder } = saved
    setTabs((all) =>
      all.map((tab) =>
        tab.session.id === saved.id
          ? { ...tab, session: { ...tab.session, name, folder } }
          : tab,
      ),
    )
    if (connect) {
      // Corriger une session en échec la relance, sans laisser l'ancienne ouverte.
      const failed = tabs.find(
        (tab) => tab.session.id === saved.id && tab.status === "failed",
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
  const runImport = async () => {
    const path = await pickImport()
    if (!path) return
    const report = await importSessions(path)
    await refresh()
    const count = (n: number, text: string) =>
      `${n} ${n > 1 ? text.replaceAll("/", "s") : text.replaceAll("/", "")}`
    const parts = [count(report.added, "session/ importée/")]
    if (report.known) parts.push(count(report.known, "déjà présente/"))
    const skipped = Object.entries(report.skipped)
      .map(([kind, count]) => `${count} ${kind}`)
      .join(", ")
    if (skipped) parts.push(`ignorées : ${skipped}`)
    setNotice(parts.join(" · "))
  }

  const onEvent = (id: number, event: SessionEvent) => {
    switch (event.type) {
      case "notice":
        return setNotice(event.message)
      case "connected":
        return patch(id, { status: "connected" })
      case "failed":
        return patch(id, {
          status: "failed",
          message: event.message,
          prompt: null,
        })
      case "closed":
        return patch(id, {
          status: "ended",
          prompt: null,
          message:
            event.status === null
              ? "Connexion coupée"
              : `Session terminée (code ${event.status})`,
        })
      default:
        return patch(id, { prompt: event })
    }
  }

  const install = () => {
    const live = tabs.filter((tab) => tab.status === "connected").length
    const run = () => void installUpdate().catch(fail)
    if (!live) return run()
    setQuestion({
      title: `Installer la ${update} ?`,
      description: `JackIn va redémarrer et couper ${live} session${live > 1 ? "s" : ""} SSH.`,
      action: "Installer",
      onAccept: run,
    })
  }

  const active =
    view.kind === "tab" ? tabs.find((tab) => tab.id === view.id) : undefined
  const prompt = active?.prompt
  const answer = (answers: string[] | null, remember = false) => {
    if (!active || !prompt) return
    void answerPrompt(prompt.id, answers, remember)
    patch(active.id, { prompt: null })
  }
  const folders = [
    ...new Set(sessions.map((s) => s.folder.join(" / ")).filter(Boolean)),
  ]

  return (
    <div className="flex h-full select-none flex-col">
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <Sidebar
            activeTab={active?.id ?? null}
            expanded={expanded}
            onClose={close}
            onDelete={remove}
            onEdit={showForm}
            onExpand={(key, isOpen) =>
              setExpanded((keys) =>
                isOpen ? [...keys, key] : keys.filter((k) => k !== key),
              )
            }
            onImport={() => void runImport().catch(fail)}
            onNew={() => showForm(emptySession)}
            onOpen={open}
            onOpenAgain={openNew}
            onSelect={(id) => setView({ kind: "tab", id })}
            sessions={sessions}
            tabs={tabs}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {view.kind === "form" && (
            <SessionForm
              folders={folders}
              key={view.key}
              onSubmit={submit}
              session={view.session}
            />
          )}
          {tabs.map((tab) =>
            tab.status === "failed" ? (
              tab === active && (
                <Failure
                  key={tab.id}
                  onEdit={() =>
                    showForm(
                      sessions.find((s) => s.id === tab.session.id) ??
                        tab.session,
                    )
                  }
                  onRetry={() => retry(tab)}
                  tab={tab}
                />
              )
            ) : (
              <TerminalView
                active={tab === active}
                key={`${tab.id}-${tab.attempt}`}
                monitor={monitor}
                onMonitor={setMonitor}
                onEvent={(event) => onEvent(tab.id, event)}
                onNotice={setNotice}
                saved={tab.session}
              />
            ),
          )}
        </div>
      </div>

      <footer className="flex h-9 shrink-0 items-center gap-3 border-t px-2 text-xs">
        <Button
          aria-label="Barre latérale"
          aria-pressed={sidebar}
          onClick={() => setSidebar(!sidebar)}
          size="icon-xs"
          variant="ghost"
        >
          <PanelLeftIcon />
        </Button>
        <Button
          aria-label="Moniteur"
          aria-pressed={monitor.enabled}
          onClick={() => setMonitor({ ...monitor, enabled: !monitor.enabled })}
          size="icon-xs"
          title="Moniteur"
          variant="ghost"
        >
          <ActivityIcon className={monitor.enabled ? "text-primary" : ""} />
        </Button>
        {active && (
          <>
            <StatusDot tab={active} />
            <span className="truncate font-mono">
              {address(active.session)}
            </span>
            <span className="text-muted-foreground">
              {active.status === "connecting" && "Connexion…"}
              {active.status === "ended" && active.message}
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
            Installer la {update}
          </Button>
        )}
        {active?.status === "ended" && (
          <Button onClick={() => retry(active)} size="xs">
            Reconnecter
          </Button>
        )}
        {active && (
          <Button onClick={() => close(active.id)} size="xs" variant="ghost">
            <UnplugIcon />
            {active.status === "connected" ? "Déconnecter" : "Fermer"}
          </Button>
        )}
        <Button
          aria-label="À propos et mesures"
          onClick={() => setAbout(true)}
          size="icon-xs"
          variant="ghost"
        >
          <InfoIcon />
        </Button>
      </footer>

      {prompt?.type === "hostKey" && (
        <HostKeyDialog
          onAnswer={(accepted) => answer(accepted ? [] : null)}
          prompt={prompt}
        />
      )}
      {prompt?.type === "questions" && (
        <QuestionsDialog key={prompt.id} onAnswer={answer} prompt={prompt} />
      )}
      {prompt?.type === "secret" && (
        <SecretDialog
          key={prompt.id}
          onAnswer={(secret, remember) =>
            answer(secret === null ? null : [secret], remember)
          }
          prompt={prompt}
        />
      )}
      <ConfirmDialog onClose={() => setQuestion(null)} question={question} />
      <AboutDialog onClose={() => setAbout(false)} open={about} />
    </div>
  )
}

function Failure(props: { tab: Tab; onRetry: () => void; onEdit: () => void }) {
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
        <div className="flex gap-2">
          <Button autoFocus onClick={props.onRetry}>
            Réessayer
          </Button>
          <Button onClick={props.onEdit} variant="outline">
            Modifier la session
          </Button>
        </div>
      </div>
    </main>
  )
}
