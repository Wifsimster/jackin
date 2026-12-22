import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import {
  FolderOpenIcon,
  KeyRoundIcon,
  LockIcon,
  PlusIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { type FormEvent, useEffect, useState } from "react"
import { IconPicker } from "@/components/item-icon"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import {
  type Auth,
  defaultKey,
  listKeys,
  pickKey,
  type SavedSession,
} from "@/lib/backend"
import {
  type Draft,
  fromDraft,
  type HopDraft,
  joinFolder,
  toDraft,
} from "@/lib/sessions"

const KINDS = [
  ["key", "Clé", KeyRoundIcon],
  ["password", "Mot de passe", LockIcon],
  ["agent", "Agent SSH", UsersIcon],
] as const

export function SessionForm(props: {
  session: SavedSession
  folders: string[][]
  onSubmit: (session: SavedSession, connect: boolean) => Promise<void>
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(props.session))
  const [error, setError] = useState<string | null>(null)
  const [keys, setKeys] = useState<string[]>([])
  const isNew = !props.session.id
  const set = (change: Partial<Draft>) =>
    setDraft((previous) => ({ ...previous, ...change }))
  const setJump = (index: number, change: Partial<HopDraft>) =>
    setDraft((previous) => ({
      ...previous,
      jumps: previous.jumps.map((jump, i) =>
        i === index ? { ...jump, ...change } : jump,
      ),
    }))

  useEffect(() => {
    // Une aide à la saisie : sans elle, le champ reste utilisable.
    listKeys().then(
      ({ keys }) => setKeys(keys.map((key) => key.path)),
      () => {},
    )
  }, [])
  useEffect(() => {
    if (!isNew) return
    void defaultKey().then((path) =>
      setDraft((previous) =>
        previous.keyPath || !path ? previous : { ...previous, keyPath: path },
      ),
    )
  }, [isNew])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const { submitter } = event.nativeEvent as SubmitEvent
    const result = fromDraft(draft, props.session, props.folders)
    if (typeof result === "string") return setError(result)
    setError(null)
    const connect = submitter?.getAttribute("value") !== "save"
    props.onSubmit(result, connect).catch((reason) => setError(String(reason)))
  }

  return (
    <main className="min-h-0 flex-1 overflow-auto">
      <form
        className="mx-auto flex min-h-full w-full max-w-lg flex-col justify-center gap-5 p-6"
        onSubmit={submit}
      >
        <header>
          <h1 className="font-semibold text-xl tracking-tight">
            {isNew ? "Nouvelle session" : "Modifier la session"}
          </h1>
          <p className="text-muted-foreground text-sm">
            Enregistrée dans la barre latérale. Les mots de passe sont demandés
            à la connexion.
          </p>
        </header>

        <div className="grid grid-cols-[1fr_6rem] gap-3">
          <Field>
            <FieldLabel>Serveur</FieldLabel>
            <Input
              autoComplete="off"
              autoFocus
              name="address"
              onChange={(e) => set({ address: e.target.value })}
              placeholder="demo.exemple.fr ou bob@10.0.0.12"
              spellCheck={false}
              value={draft.address}
            />
          </Field>
          <Field>
            <FieldLabel>Port</FieldLabel>
            <Input
              inputMode="numeric"
              name="port"
              onChange={(e) => set({ port: e.target.value })}
              value={draft.port}
            />
          </Field>
        </div>
        <Field>
          <FieldLabel>Utilisateur</FieldLabel>
          <Input
            autoComplete="off"
            name="user"
            onChange={(e) => set({ user: e.target.value })}
            spellCheck={false}
            value={draft.user}
          />
        </Field>

        <div className="flex flex-col gap-3">
          <RadioGroup
            aria-label="Authentification"
            onValueChange={(kind) => set({ kind: kind as Auth["kind"] })}
            render={<SegmentedControl className="w-full" />}
            value={draft.kind}
          >
            {KINDS.map(([value, label, Icon]) => (
              <SegmentedControlItem
                className="flex-1"
                key={value}
                render={<Radio.Root value={value} />}
              >
                <Icon />
                {label}
              </SegmentedControlItem>
            ))}
          </RadioGroup>
          {draft.kind === "key" && (
            <KeyField
              label="Clé privée"
              onChange={(path) => set({ keyPath: path })}
              value={draft.keyPath}
            />
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-end gap-2">
            <IconPicker
              icon={draft.icon}
              kind="server"
              onChange={(icon) => set({ icon })}
            />
            <Field className="flex-1">
              <FieldLabel>Nom</FieldLabel>
              <Input
                autoComplete="off"
                name="name"
                onChange={(e) => set({ name: e.target.value })}
                placeholder="Facultatif"
                value={draft.name}
              />
            </Field>
          </div>
          <Field>
            <FieldLabel>Dossier</FieldLabel>
            <Input
              autoComplete="off"
              list="folders"
              name="folder"
              onChange={(e) => set({ folder: e.target.value })}
              placeholder="Prod / Web"
              value={draft.folder ?? joinFolder(props.session.folder)}
            />
            <datalist id="folders">
              {[...new Set(props.folders.map(joinFolder))].map((folder) => (
                <option key={folder} value={folder} />
              ))}
            </datalist>
          </Field>
        </div>

        <datalist id="keys">
          {keys.map((path) => (
            <option key={path} value={path} />
          ))}
        </datalist>
        <section aria-label="Bastions" className="flex flex-col gap-2">
          {draft.jumps.map((jump, index) => (
            <div
              className="flex flex-col gap-2 rounded-lg border p-3"
              // biome-ignore lint/suspicious/noArrayIndexKey: champs contrôlés, l'ordre fait l'identité
              key={index}
            >
              <div className="flex items-end gap-2">
                <Field className="flex-1">
                  <FieldLabel>Bastion {index + 1}</FieldLabel>
                  <Input
                    autoComplete="off"
                    onChange={(e) =>
                      setJump(index, { address: e.target.value })
                    }
                    placeholder="bob@bastion:22"
                    spellCheck={false}
                    value={jump.address}
                  />
                </Field>
                <select
                  aria-label={`Authentification du bastion ${index + 1}`}
                  className="h-8 rounded-lg border border-input bg-popover px-2 text-sm outline-none focus-visible:border-ring"
                  onChange={(e) =>
                    setJump(index, { kind: e.target.value as Auth["kind"] })
                  }
                  value={jump.kind}
                >
                  {KINDS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <Button
                  aria-label={`Retirer le bastion ${index + 1}`}
                  onClick={() =>
                    set({ jumps: draft.jumps.filter((_, i) => i !== index) })
                  }
                  size="icon"
                  variant="ghost"
                >
                  <XIcon />
                </Button>
              </div>
              {jump.kind === "key" && (
                <KeyField
                  label={`Clé du bastion ${index + 1}`}
                  onChange={(path) => setJump(index, { keyPath: path })}
                  value={jump.keyPath}
                />
              )}
            </div>
          ))}
          <Button
            className="self-start"
            onClick={() =>
              set({
                jumps: [
                  ...draft.jumps,
                  { address: "", kind: draft.kind, keyPath: draft.keyPath },
                ],
              })
            }
            size="sm"
            variant="ghost"
          >
            <PlusIcon />
            Passer par un bastion
          </Button>
        </section>

        {error && (
          <p
            className="select-text whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-destructive-foreground text-sm"
            role="alert"
          >
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button className="flex-1" size="lg" type="submit" value="connect">
            Se connecter
          </Button>
          <Button size="lg" type="submit" value="save" variant="outline">
            Enregistrer
          </Button>
        </div>
      </form>
    </main>
  )
}

function KeyField(props: {
  label: string
  value: string
  onChange: (path: string) => void
}) {
  return (
    <Field>
      <FieldLabel>{props.label}</FieldLabel>
      <div className="flex w-full gap-2">
        <Input
          list="keys"
          onChange={(e) => props.onChange(e.target.value)}
          spellCheck={false}
          value={props.value}
        />
        <Button
          aria-label={`Parcourir : ${props.label}`}
          onClick={() =>
            void pickKey().then((path) => path && props.onChange(path))
          }
          size="icon"
          variant="outline"
        >
          <FolderOpenIcon />
        </Button>
      </div>
    </Field>
  )
}
