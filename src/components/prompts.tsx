import { type FormEvent, useRef } from "react"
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
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { HostKeyPrompt, QuestionsPrompt } from "@/lib/backend"

export function PasteDialog(props: {
  text: string | null
  onClose: (accepted: boolean) => void
}) {
  const confirm = useRef<HTMLButtonElement>(null)
  // Le texte s'efface pendant l'animation de fermeture : on garde le dernier affiché.
  const shown = useRef("")
  if (props.text !== null) shown.current = props.text
  const lines = shown.current.split(/\r\n|\r|\n/).length
  return (
    <Dialog
      onOpenChange={(open) => !open && props.onClose(false)}
      open={props.text !== null}
    >
      <DialogPopup initialFocus={confirm} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Coller {lines} lignes ?</DialogTitle>
          <DialogDescription>
            Le serveur peut exécuter chaque ligne dès qu'elle est collée.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <pre className="max-h-60 overflow-auto rounded-lg border bg-background p-3 font-mono text-xs">
            {shown.current}
          </pre>
        </DialogPanel>
        <DialogFooter>
          <Button onClick={() => props.onClose(false)} variant="ghost">
            Annuler
          </Button>
          <Button onClick={() => props.onClose(true)} ref={confirm}>
            Coller
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

export function HostKeyDialog(props: {
  prompt: HostKeyPrompt
  onAnswer: (accepted: boolean) => void
}) {
  const { prompt } = props
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <Dialog onOpenChange={(open) => !open && props.onAnswer(false)} open>
      <DialogPopup initialFocus={cancel} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Premier contact avec ce serveur</DialogTitle>
          <DialogDescription>
            Vérifie que l'empreinte correspond à celle du serveur. JackIn la
            retiendra et bloquera la connexion si elle change.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 text-sm">
          <p className="font-mono">
            {prompt.host}:{prompt.port}
          </p>
          <div className="rounded-lg border bg-background p-3 font-mono text-xs">
            <p className="text-muted-foreground">{prompt.algorithm}</p>
            <p className="select-text break-all text-primary">
              {prompt.fingerprint}
            </p>
          </div>
          {prompt.knownWithOtherType && (
            <p className="text-warning-foreground">
              Attention : ce serveur est déjà connu, avec une clé d'un autre
              type. N'accepte que si ce changement est attendu.
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button
            onClick={() => props.onAnswer(false)}
            ref={cancel}
            variant="ghost"
          >
            Annuler
          </Button>
          <Button onClick={() => props.onAnswer(true)}>
            Faire confiance et continuer
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

export function QuestionsDialog(props: {
  prompt: QuestionsPrompt
  onAnswer: (answers: string[] | null) => void
}) {
  const { prompt } = props
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    props.onAnswer(prompt.questions.map((_, i) => String(data.get(`q${i}`))))
  }
  return (
    <Dialog onOpenChange={(open) => !open && props.onAnswer(null)} open>
      <DialogPopup showCloseButton={false}>
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{prompt.title || "Vérification"}</DialogTitle>
            <DialogDescription className="whitespace-pre-wrap">
              {prompt.instructions || "Le serveur demande une information."}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4">
            {prompt.questions.map((question, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: liste figée, libellés non uniques
              <Field key={index}>
                <FieldLabel>{question.label.trim()}</FieldLabel>
                <Input
                  autoComplete="off"
                  autoFocus={index === 0}
                  name={`q${index}`}
                  type={question.echo ? "text" : "password"}
                />
              </Field>
            ))}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => props.onAnswer(null)} variant="ghost">
              Annuler
            </Button>
            <Button type="submit">Valider</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  )
}
