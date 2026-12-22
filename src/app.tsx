import { DownloadIcon, InfoIcon, UnplugIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { AboutDialog } from "@/components/about-dialog"
import { ConnectForm } from "@/components/connect-form"
import { HostKeyDialog, QuestionsDialog } from "@/components/prompts"
import { TerminalView } from "@/components/terminal-view"
import { Button } from "@/components/ui/button"
import {
  answerPrompt,
  type HostKeyPrompt,
  installUpdate,
  onUpdateReady,
  type QuestionsPrompt,
  type SessionEvent,
  type Target,
} from "@/lib/backend"

type Status = "connecting" | "connected" | "ended"
type Current = { key: number; target: Target; status: Status; ending?: string }

export function App() {
  const [current, setCurrent] = useState<Current | null>(null)
  const [prompt, setPrompt] = useState<HostKeyPrompt | QuestionsPrompt | null>(
    null,
  )
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [about, setAbout] = useState(false)
  const [update, setUpdate] = useState<string | null>(null)

  useEffect(() => {
    const listening = onUpdateReady(setUpdate)
    return () => void listening.then((stop) => stop())
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(timer)
  }, [notice])

  const connect = (target: Target) => {
    setError(null)
    setPrompt(null)
    setCurrent((previous) => ({
      key: (previous?.key ?? 0) + 1,
      target,
      status: "connecting",
    }))
  }
  const leave = () => {
    setPrompt(null)
    setCurrent(null)
  }

  const onEvent = (event: SessionEvent) => {
    switch (event.type) {
      case "hostKey":
      case "questions":
        return setPrompt(event)
      case "connected":
        return setCurrent((c) => c && { ...c, status: "connected" })
      case "failed":
        setError(event.message)
        return leave()
      case "closed":
        return setCurrent(
          (c) =>
            c && {
              ...c,
              status: "ended",
              ending:
                event.status === null
                  ? "Connexion coupée"
                  : `Session terminée (code ${event.status})`,
            },
        )
    }
  }
  const answer = (answers: string[] | null) => {
    if (prompt) void answerPrompt(prompt.id, answers)
    setPrompt(null)
  }

  const install = () => {
    if (
      current?.status === "connected" &&
      !window.confirm("La session SSH en cours sera coupée. Continuer ?")
    )
      return
    installUpdate().catch((reason) => setNotice(String(reason)))
  }

  const target = current?.target
  return (
    <div className="flex h-full select-none flex-col">
      <div className={current ? "hidden" : "contents"}>
        <ConnectForm error={error} onConnect={connect} />
      </div>
      {current && (
        <TerminalView
          key={current.key}
          onEvent={onEvent}
          onNotice={setNotice}
          target={current.target}
        />
      )}

      <footer className="flex h-9 shrink-0 items-center gap-3 border-t px-3 text-xs">
        {current && target && (
          <>
            <StatusDot status={current.status} />
            <span className="truncate font-mono">
              {target.user}@{target.host}
              {target.port !== 22 && `:${target.port}`}
            </span>
            <span className="text-muted-foreground">
              {current.status === "connecting" && "Connexion…"}
              {current.ending}
            </span>
          </>
        )}
        <span
          aria-live="polite"
          className="min-w-0 flex-1 truncate text-right text-muted-foreground"
        >
          {notice}
        </span>
        {update && (
          <Button onClick={install} size="xs">
            <DownloadIcon />
            Installer la {update}
          </Button>
        )}
        {current?.status === "ended" && (
          <Button onClick={() => connect(current.target)} size="xs">
            Reconnecter
          </Button>
        )}
        {current && (
          <Button onClick={leave} size="xs" variant="ghost">
            <UnplugIcon />
            {current.status === "connected" ? "Déconnecter" : "Fermer"}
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
      <AboutDialog onClose={() => setAbout(false)} open={about} />
    </div>
  )
}

function StatusDot({ status }: { status: Status }) {
  const color = {
    connecting: "bg-warning animate-pulse",
    connected: "bg-primary",
    ended: "bg-destructive",
  }[status]
  return <span className={`size-2 shrink-0 rounded-full ${color}`} />
}
