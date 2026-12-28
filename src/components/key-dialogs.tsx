import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { type FormEvent, type ReactNode, useState } from "react"
import { usePrompts } from "@/components/prompts"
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { Spinner } from "@/components/ui/spinner"
import {
  changePassphrase,
  generateKey,
  importKey,
  installKey,
  type KeyInfo,
  type Keys,
  type NewKey,
  type SavedSession,
} from "@/lib/backend"
import { freeName, nameFromFile, usedBy } from "@/lib/keys"
import { address, displayName } from "@/lib/sessions"

type Done = (notice: string) => void

/** Formulaire modal : reste ouvert en cas d'erreur, et ne se ferme pas en plein travail. */
function FormDialog(props: {
  title: string
  description: ReactNode
  action: string
  onSubmit: (data: FormData) => Promise<void>
  onClose: () => void
  children: ReactNode
  /** Dialogue posé par-dessus celui-ci. */
  over?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError(null)
    try {
      await props.onSubmit(data)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
    setBusy(false)
  }
  return (
    <Dialog onOpenChange={(open) => !open && !busy && props.onClose()} open>
      <DialogPopup showCloseButton={false}>
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            <DialogDescription>{props.description}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4">
            {props.children}
            {error && (
              <p
                className="select-text whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-destructive-foreground text-sm"
                role="alert"
              >
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button disabled={busy} onClick={props.onClose} variant="ghost">
              Annuler
            </Button>
            <Button disabled={busy} type="submit">
              {busy && <Spinner />}
              {props.action}
            </Button>
          </DialogFooter>
        </form>
        {props.over}
      </DialogPopup>
    </Dialog>
  )
}

const text = (data: FormData, name: string) => String(data.get(name) ?? "")

/** Lit une passphrase saisie deux fois : une faute de frappe rendrait la clé inutilisable. */
function readNew(data: FormData) {
  const passphrase = text(data, "next")
  if (passphrase !== text(data, "again"))
    throw new Error("Les deux passphrases sont différentes")
  return passphrase
}

function Secret(props: { label: string; name: string; hint?: string }) {
  return (
    <Field className="flex-1">
      <FieldLabel>{props.label}</FieldLabel>
      <Input autoComplete="off" name={props.name} type="password" />
      {props.hint && <FieldDescription>{props.hint}</FieldDescription>}
    </Field>
  )
}

function Name(props: { value: string; onChange: (name: string) => void }) {
  return (
    <Field>
      <FieldLabel>Nom du fichier</FieldLabel>
      <Input
        autoComplete="off"
        autoFocus
        onChange={(e) => props.onChange(e.target.value)}
        required
        spellCheck={false}
        value={props.value}
      />
    </Field>
  )
}

export function CreateKeyDialog(props: {
  known: Keys
  onClose: () => void
  onDone: Done
}) {
  const [kind, setKind] = useState<NewKey["kind"]>("ed25519")
  const [chosen, setChosen] = useState<string | null>(null)
  const name = chosen ?? freeName(`id_${kind}`, props.known.keys)
  return (
    <FormDialog
      action="Créer la clé"
      description={`Elle est créée sur ce PC, dans ${props.known.folder}.`}
      onClose={props.onClose}
      onSubmit={async (data) => {
        const passphrase = readNew(data)
        const comment = text(data, "comment").trim()
        await generateKey({ name: name.trim(), kind, comment, passphrase })
        props.onDone(`Clé ${name} créée`)
      }}
      title="Nouvelle clé SSH"
    >
      <Name onChange={setChosen} value={name} />
      <div className="flex flex-col gap-2">
        <RadioGroup
          aria-label="Type de clé"
          onValueChange={(value) => setKind(value as NewKey["kind"])}
          render={<SegmentedControl className="w-full" />}
          value={kind}
        >
          <SegmentedControlItem
            className="flex-1"
            render={<Radio.Root value="ed25519" />}
          >
            Ed25519 (conseillé)
          </SegmentedControlItem>
          <SegmentedControlItem
            className="flex-1"
            render={<Radio.Root value="rsa" />}
          >
            RSA 4096
          </SegmentedControlItem>
        </RadioGroup>
        {kind === "rsa" && (
          <p className="text-muted-foreground text-xs">
            Pour les serveurs trop anciens pour Ed25519. La création prend
            quelques secondes.
          </p>
        )}
      </div>
      <Field>
        <FieldLabel>Commentaire</FieldLabel>
        <Input
          autoComplete="off"
          defaultValue={props.known.comment}
          name="comment"
          spellCheck={false}
        />
        <FieldDescription>
          Visible sur les serveurs, pour reconnaître la clé.
        </FieldDescription>
      </Field>
      <div className="flex w-full gap-3">
        <Secret label="Passphrase" name="next" />
        <Secret label="Confirmation" name="again" />
      </div>
      <p className="text-muted-foreground text-xs">
        Sans passphrase, une copie du fichier suffit pour entrer sur tes
        serveurs.
      </p>
    </FormDialog>
  )
}

export function ImportKeyDialog(props: {
  source: KeyInfo
  known: Keys
  onClose: () => void
  onDone: Done
}) {
  const { source } = props
  const [name, setName] = useState(() =>
    freeName(nameFromFile(source.name), props.known.keys),
  )
  return (
    <FormDialog
      action="Importer"
      description={`Une copie au format OpenSSH est ajoutée dans ${props.known.folder}. Le fichier d'origine ne change pas.`}
      onClose={props.onClose}
      onSubmit={async (data) => {
        await importKey(source.path, name.trim(), text(data, "passphrase"))
        props.onDone(`Clé ${name} importée`)
      }}
      title={`Importer ${source.name}`}
    >
      {source.public && (
        <div className="rounded-lg border bg-background p-3 font-mono text-xs">
          <p className="text-muted-foreground">{source.public.algorithm}</p>
          <p className="select-text break-all">{source.public.fingerprint}</p>
        </div>
      )}
      <Name onChange={setName} value={name} />
      {source.locked && (
        <Secret
          hint="La copie garde la même passphrase."
          label="Passphrase actuelle"
          name="passphrase"
        />
      )}
    </FormDialog>
  )
}

export function PassphraseDialog(props: {
  info: KeyInfo
  onClose: () => void
  onDone: Done
}) {
  const { info } = props
  return (
    <FormDialog
      action="Enregistrer"
      description="Le changement ne concerne que ce PC : rien à refaire sur les serveurs."
      onClose={props.onClose}
      onSubmit={async (data) => {
        const next = readNew(data)
        const remove = data.has("remove")
        if (!next && !remove) throw new Error("Indique la nouvelle passphrase")
        if (next && remove)
          throw new Error(
            "Vide la nouvelle passphrase pour retirer la protection",
          )
        await changePassphrase(info.path, text(data, "current"), next)
        props.onDone(
          next
            ? `Passphrase de ${info.name} enregistrée`
            : `${info.name} n'a plus de passphrase`,
        )
      }}
      title={`Passphrase de ${info.name}`}
    >
      {info.locked && <Secret label="Passphrase actuelle" name="current" />}
      <div className="flex w-full gap-3">
        <Secret label="Nouvelle passphrase" name="next" />
        <Secret label="Confirmation" name="again" />
      </div>
      {info.locked && (
        // biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="remove" />
          Retirer la protection
        </label>
      )}
    </FormDialog>
  )
}

export function InstallKeyDialog(props: {
  info: KeyInfo
  sessions: SavedSession[]
  onSave: (session: SavedSession) => Promise<unknown>
  onNotice: (text: string) => void
  onClose: () => void
  onDone: Done
}) {
  const { info } = props
  const [prompts, onEvent] = usePrompts(props.onNotice)
  // Sans utilisateur, une session importée ne peut pas encore se connecter.
  const sessions = props.sessions
    .filter((session) => session.user && !session.rdp)
    .sort((a, b) => displayName(a).localeCompare(displayName(b), "fr"))
  return (
    <FormDialog
      action="Installer"
      description="JackIn se connecte à la session, autorise la clé pour son utilisateur, puis vérifie qu'elle ouvre bien le serveur."
      onClose={props.onClose}
      onSubmit={async (data) => {
        const session = sessions.find((s) => s.id === data.get("session"))
        if (!session) throw new Error("Choisis une session")
        const { added, refused } = await installKey(
          info.path,
          session.id,
          onEvent,
        )
        if (refused)
          throw new Error(
            `La clé est bien sur le serveur, mais elle n'ouvre pas encore la session. La session n'a pas été modifiée.\n${refused}`,
          )
        if (data.has("use"))
          await props.onSave({
            ...session,
            auth: { kind: "key", path: info.path },
          })
        const name = displayName(session)
        props.onDone(
          added
            ? `${info.name} installée et vérifiée sur ${name}`
            : `${info.name} était déjà installée sur ${name}`,
        )
      }}
      over={prompts}
      title={`Installer ${info.name}`}
    >
      <div className="flex flex-col gap-2">
        <label className="font-medium text-sm/4" htmlFor="install-session">
          Session
        </label>
        <select
          className="h-8 w-full rounded-lg border border-input bg-popover px-2 text-sm outline-none focus-visible:border-ring"
          defaultValue=""
          id="install-session"
          name="session"
          required
        >
          <option disabled value="">
            {sessions.length ? "Choisir…" : "Aucune session enregistrée"}
          </option>
          {sessions.map((session) => (
            <option key={session.id} value={session.id}>
              {session.name
                ? `${session.name} (${address(session)})`
                : address(session)}
              {usedBy(info.path, [session]).length > 0 && " · utilise la clé"}
            </option>
          ))}
        </select>
      </div>
      {/* biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé */}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox defaultChecked name="use" />
        Utiliser ensuite cette clé pour cette session
      </label>
    </FormDialog>
  )
}
