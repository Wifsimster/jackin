import { type FormEvent, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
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
import {
  answerPrompt,
  type CertificatePrompt,
  type HostKeyPrompt,
  type Prompt,
  type QuestionsPrompt,
  type SecretPrompt,
  type SessionEvent,
} from "@/lib/backend"

/*
 * Sans `autoFocus` : le dialogue prend lui-même le clavier pour son premier champ. Il retient ainsi
 * qui l'avait, et le rend au terminal en se fermant.
 */

/** `null` refuse ou annule. */
type OnAnswer = (answers: string[] | null, remember?: boolean) => void

export function PromptDialog(props: { prompt: Prompt; onAnswer: OnAnswer }) {
  const { prompt, onAnswer } = props
  switch (prompt.type) {
    case "hostKey":
      return (
        <HostKeyDialog
          onAnswer={(accepted) => onAnswer(accepted ? [] : null)}
          prompt={prompt}
        />
      )
    case "certificate":
      return (
        <CertificateDialog
          key={prompt.id}
          onAnswer={(accepted) => onAnswer(accepted ? [] : null)}
          prompt={prompt}
        />
      )
    case "questions":
      return (
        <QuestionsDialog key={prompt.id} onAnswer={onAnswer} prompt={prompt} />
      )
    case "secret":
      return (
        <SecretDialog
          key={prompt.id}
          onAnswer={(secret, remember) =>
            onAnswer(secret === null ? null : [secret], remember)
          }
          prompt={prompt}
        />
      )
  }
}

/** Questions d'une opération sans terminal, posées par-dessus l'écran en cours. */
export function usePrompts(onNotice: (text: string) => void) {
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const onEvent = (event: SessionEvent) => {
    if (event.type === "notice") onNotice(event.message)
    else if ("id" in event) setPrompt(event)
  }
  const dialog = prompt && (
    <PromptDialog
      onAnswer={(answers, remember) => {
        void answerPrompt(prompt.id, answers, remember)
        setPrompt(null)
      }}
      prompt={prompt}
    />
  )
  return [dialog, onEvent] as const
}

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
      <DialogPopup
        className="max-w-3xl"
        initialFocus={confirm}
        showCloseButton={false}
      >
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

export type Question = {
  title: string
  description: string
  action: string
  onAccept: () => void
  /** Réponse moins radicale, entre annuler et accepter. */
  alternative?: { action: string; onAccept: () => void }
}

export function ConfirmDialog(props: {
  question: Question | null
  onClose: () => void
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  if (!props.question) return null
  const { title, description, action, onAccept, alternative } = props.question
  const accept = (run: () => void) => () => {
    props.onClose()
    run()
  }
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup initialFocus={cancel} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={props.onClose} ref={cancel} variant="ghost">
            Annuler
          </Button>
          {alternative && (
            <Button onClick={accept(alternative.onAccept)} variant="outline">
              {alternative.action}
            </Button>
          )}
          <Button onClick={accept(onAccept)} variant="destructive">
            {action}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

function HostKeyDialog(props: {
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
              Attention : ce serveur est déjà connu, avec une clé d'un type
              ancien que JackIn ne peut pas vérifier. N'accepte qu'après avoir
              comparé l'empreinte.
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

function CertificateDialog(props: {
  prompt: CertificatePrompt
  onAnswer: (accepted: boolean) => void
}) {
  const { host, port, fingerprint, known } = props.prompt
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <Dialog onOpenChange={(open) => !open && props.onAnswer(false)} open>
      <DialogPopup initialFocus={cancel} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>
            {known
              ? "Le certificat de ce serveur a changé"
              : "Premier contact avec ce serveur"}
          </DialogTitle>
          <DialogDescription>
            {known
              ? "Windows renouvelle de lui-même ce certificat tous les six mois environ. Sinon, un autre serveur se fait peut-être passer pour le tien : ton mot de passe lui serait envoyé."
              : "Ce PC ne reconnaît pas son certificat, ce qui est courant pour un Bureau à distance. Vérifie l'empreinte : JackIn la retiendra et te préviendra si elle change."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3 text-sm">
          <p className="font-mono">
            {host}:{port}
          </p>
          <div className="flex flex-col gap-2 rounded-lg border bg-background p-3 font-mono text-xs">
            <p className="text-muted-foreground">
              {known ? "Nouvelle empreinte SHA-256" : "Empreinte SHA-256"}
            </p>
            <p className="select-text break-all text-primary">{fingerprint}</p>
            {known && (
              <>
                <p className="text-muted-foreground">Acceptée jusqu'ici</p>
                <p className="select-text break-all">{known}</p>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            onClick={() => props.onAnswer(false)}
            ref={cancel}
            variant="ghost"
          >
            Annuler
          </Button>
          <Button
            onClick={() => props.onAnswer(true)}
            variant={known ? "destructive" : "default"}
          >
            {known
              ? "Accepter le nouveau certificat"
              : "Faire confiance et continuer"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

function QuestionsDialog(props: {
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

function SecretDialog(props: {
  prompt: SecretPrompt
  onAnswer: (secret: string | null, remember: boolean) => void
}) {
  const { prompt } = props
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    props.onAnswer(String(data.get("secret")), data.has("remember"))
  }
  return (
    <Dialog onOpenChange={(open) => !open && props.onAnswer(null, false)} open>
      <DialogPopup showCloseButton={false}>
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Authentification</DialogTitle>
            <DialogDescription
              className={prompt.refused ? "text-destructive-foreground" : ""}
            >
              {prompt.refused
                ? "Ce n'est pas le bon. Réessaie."
                : "Nécessaire pour continuer."}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4">
            <Field>
              <FieldLabel className="break-all">{prompt.label}</FieldLabel>
              <Input autoComplete="off" name="secret" type="password" />
            </Field>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé */}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox name="remember" />
              Retenir dans le coffre Windows
            </label>
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => props.onAnswer(null, false)} variant="ghost">
              Annuler
            </Button>
            <Button type="submit">Valider</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  )
}
