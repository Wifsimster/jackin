import {
  type KeyboardEvent,
  type MouseEvent,
  useEffect,
  useRef,
  useState,
} from "react"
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
import type { AgentOrder } from "@/lib/backend"

/** Un clic ou une frappe destinés à ce qui était à l'écran juste avant n'acceptent rien. */
const PAUSE = 700

/** Une commande proposée par un agent. À monter avec une `key` par demande. */
export function AgentDialog(props: {
  order: AgentOrder
  /** Demandes qui attendent derrière celle-ci. */
  waiting: number
  onAnswer: (accepted: boolean) => void
}) {
  const { command, server, address, agent, seconds } = props.order
  // Le clavier va au texte : ni Entrée ni Espace, tapés dans un terminal, ne répondent.
  const text = useRef<HTMLPreElement>(null)
  const [rested, setRested] = useState(false)
  /** La fin de la commande a été à l'écran. */
  const [seen, setSeen] = useState(false)
  const look = () => {
    const box = text.current
    if (box && box.scrollTop + box.clientHeight >= box.scrollHeight - 2)
      setSeen(true)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: une fois, à l'ouverture
  useEffect(() => {
    const timer = setTimeout(() => {
      setRested(true)
      look()
    }, PAUSE)
    return () => clearTimeout(timer)
  }, [])
  const ready = rested && seen
  // Tab puis Entrée, tapés pour le terminal, atteindraient le bouton : seule la souris l'actionne.
  const click = (event: MouseEvent) => event.detail > 0 && props.onAnswer(true)
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !event.ctrlKey || event.repeat || !ready)
      return
    event.preventDefault()
    props.onAnswer(true)
  }
  const lines = command.split("\n").length
  return (
    <Dialog onOpenChange={(open) => !open && props.onAnswer(false)} open>
      <DialogPopup
        className="max-w-2xl"
        initialFocus={text}
        onKeyDown={onKeyDown}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>Exécuter cette commande sur {server} ?</DialogTitle>
          <DialogDescription>
            {agent
              ? `Un agent, « ${agent} », la propose.`
              : "Un agent la propose."}{" "}
            Il en lira le résultat.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 text-sm">
          <p className="select-text break-all font-mono">{address}</p>
          <pre
            className="max-h-[min(15rem,30vh)] select-text overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-background p-3 font-mono text-xs outline-none"
            onScroll={look}
            ref={text}
            tabIndex={-1}
          >
            {command}
          </pre>
          <p className="text-muted-foreground text-xs">
            {lines > 1 && `${lines} lignes. `}
            Arrêtée après {seconds} s si elle n'est pas finie.
            {props.waiting > 0 &&
              ` ${props.waiting} autre${props.waiting > 1 ? "s" : ""} demande${props.waiting > 1 ? "s" : ""} en attente.`}
          </p>
          {rested && !seen && (
            <p className="text-warning-foreground text-xs" role="status">
              La commande continue plus bas : fais-la défiler jusqu'au bout pour
              pouvoir l'exécuter.
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => props.onAnswer(false)} variant="ghost">
            Refuser
          </Button>
          <Button
            aria-keyshortcuts="Control+Enter"
            disabled={!ready}
            onClick={click}
            title="Ctrl+Entrée"
          >
            Exécuter
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
