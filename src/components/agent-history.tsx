import { useEffect, useState } from "react"
import { ErrorMessage } from "@/components/error-message"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import { actionEnd, revealHidden, TOOLS } from "@/lib/agents"
import {
  type AgentAction,
  listAgentActions,
  onAgentAction,
  showAgentHistory,
} from "@/lib/backend"

const date = new Intl.DateTimeFormat("fr", {
  dateStyle: "short",
  timeStyle: "medium",
})

/** Ce que les agents ont fait, tenu à jour tant que la fenêtre est ouverte. */
export function AgentHistory({ onClose }: { onClose: () => void }) {
  const [actions, setActions] = useState<AgentAction[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // Seule la dernière lecture demandée compte.
    let latest = 0
    const refresh = async () => {
      const turn = ++latest
      try {
        const read = await listAgentActions()
        if (turn !== latest) return
        setActions(read)
        setError(null)
      } catch (reason) {
        if (turn === latest) setError(String(reason))
      }
    }
    void refresh()
    const listening = onAgentAction(() => void refresh())
    return () => {
      latest = -1
      void listening.then((stop) => stop())
    }
  }, [])

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogPopup
        className="max-w-2xl"
        closeProps={{ "aria-label": "Fermer" }}
      >
        <DialogHeader>
          <DialogTitle>Historique des agents</DialogTitle>
          <DialogDescription>
            Les 500 dernières actions, commandes comprises. Ce que l'agent a lu
            n'est pas gardé.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 text-sm">
          {error && <ErrorMessage>{error}</ErrorMessage>}
          {actions?.length === 0 && (
            <p className="text-muted-foreground">
              Aucun agent ne s'est encore servi de JackIn.
            </p>
          )}
          <ul className="divide-y rounded-lg border empty:hidden">
            {actions?.map((action) => {
              const { text, failed } = actionEnd(action, Date.now())
              return (
                <li className="flex flex-col gap-1 px-3 py-2" key={action.id}>
                  <div className="flex items-baseline gap-3">
                    <p className="min-w-0 flex-1 break-words">
                      {TOOLS[action.tool] ?? action.tool}
                      {action.server && (
                        <span title={action.address}> · {action.server}</span>
                      )}
                    </p>
                    <p
                      className={`text-xs ${failed ? "text-destructive-foreground" : "text-muted-foreground"}`}
                    >
                      {text}
                    </p>
                  </div>
                  {action.command && (
                    <pre className="max-h-32 select-text overflow-auto whitespace-pre-wrap break-all rounded-md border bg-background px-2 py-1 font-mono text-xs">
                      {revealHidden(action.command)}
                    </pre>
                  )}
                  {action.end?.error && (
                    <p className="select-text break-words text-xs">
                      {action.end.error}
                    </p>
                  )}
                  <p className="text-muted-foreground text-xs">
                    {date.format(action.at)}
                    {action.agent && ` · ${revealHidden(action.agent)}`}
                  </p>
                </li>
              )
            })}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button
            disabled={!actions?.length}
            onClick={() =>
              void showAgentHistory().catch((reason) =>
                setError(String(reason)),
              )
            }
            variant="ghost"
          >
            Ouvrir le fichier
          </Button>
          <Button onClick={onClose}>Terminé</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
