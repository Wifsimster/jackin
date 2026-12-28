import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import {
  CircleCheckIcon,
  FolderOpenIcon,
  KeyRoundIcon,
  LockIcon,
  MonitorIcon,
  PlusIcon,
  SquareTerminalIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { type FormEvent, useEffect, useRef, useState } from "react"
import { ErrorMessage } from "@/components/error-message"
import { IconPicker } from "@/components/item-icon"
import { usePrompts } from "@/components/prompts"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import {
  type Auth,
  answerPrompt,
  defaultKey,
  listKeys,
  pickKey,
  type SavedSession,
  testSession,
} from "@/lib/backend"
import {
  type Draft,
  fromDraft,
  type HopDraft,
  joinFolder,
  switchProtocol,
  toDraft,
} from "@/lib/sessions"

const KINDS = [
  ["key", "Clé", KeyRoundIcon],
  ["password", "Mot de passe", LockIcon],
  ["agent", "Agent SSH", UsersIcon],
] as const

const PROTOCOLS = [
  ["ssh", "Terminal SSH", SquareTerminalIcon],
  ["rdp", "Bureau à distance", MonitorIcon],
] as const

export function SessionForm(props: {
  session: SavedSession
  folders: string[][]
  paletteOpen: boolean
  onNotice: (text: string) => void
  onSubmit: (session: SavedSession, connect: boolean) => Promise<void>
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(props.session))
  const [error, setError] = useState<string | null>(null)
  const [keys, setKeys] = useState<string[]>([])
  const [test, setTest] = useState<"running" | "passed" | null>(null)
  const [prompts, onEvent] = usePrompts(props.onNotice)
  /** Le test en cours, et la question qu'il attend peut-être. */
  const running = useRef<{ question?: number } | null>(null)
  const isNew = !props.session.id

  /** Le résultat ne vaut que pour ce qui a été testé. */
  const dropTest = () => {
    const question = running.current?.question
    // Sans réponse, Rust attendrait indéfiniment.
    if (question !== undefined) void answerPrompt(question, null)
    running.current = null
    setTest(null)
  }
  const set = (change: Partial<Draft>) => {
    dropTest()
    setDraft((previous) => ({ ...previous, ...change }))
  }
  const setJump = (index: number, change: Partial<HopDraft>) => {
    dropTest()
    setDraft((previous) => ({
      ...previous,
      jumps: previous.jumps.map((jump, i) =>
        i === index ? { ...jump, ...change } : jump,
      ),
    }))
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: en quittant le formulaire seulement
  useEffect(() => dropTest, [])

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

  /** La session saisie, ou rien si elle est incomplète : l'erreur s'affiche. */
  const read = () => {
    dropTest()
    const result = fromDraft(draft, props.session, props.folders)
    const isInvalid = typeof result === "string"
    setError(isInvalid ? result : null)
    return isInvalid ? null : result
  }
  const runTest = async () => {
    const session = read()
    if (!session) return
    const current: { question?: number } = {}
    running.current = current
    setTest("running")
    try {
      await testSession(session, (event) => {
        if (running.current === current) {
          if ("id" in event) current.question = event.id
          onEvent(event)
        } else if ("id" in event) void answerPrompt(event.id, null)
      })
      if (running.current === current) setTest("passed")
    } catch (reason) {
      if (running.current !== current) return
      setTest(null)
      setError(String(reason))
    }
    if (running.current === current) running.current = null
  }
  const save = (connect: boolean) => {
    const session = read()
    if (!session) return
    props.onSubmit(session, connect).catch((reason) => setError(String(reason)))
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    save(true)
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

        <RadioGroup
          aria-label="Type de session"
          onValueChange={(type) => set(switchProtocol(draft, type === "rdp"))}
          render={<SegmentedControl className="w-full" />}
          value={draft.isRdp ? "rdp" : "ssh"}
        >
          {PROTOCOLS.map(([value, label, Icon]) => (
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
            placeholder={draft.isRdp ? "bob ou DOMAINE\\bob" : undefined}
            spellCheck={false}
            value={draft.user}
          />
        </Field>

        {draft.isRdp ? (
          <>
            <Field>
              <FieldLabel>Programme de démarrage</FieldLabel>
              <Input
                autoComplete="off"
                name="program"
                onChange={(e) => set({ program: e.target.value })}
                placeholder="Facultatif, à la place du bureau"
                spellCheck={false}
                value={draft.program}
              />
              <p className="text-muted-foreground text-xs">
                Pour CyberArk PSM : psm /u utilisateur /a machine /c PSM-RDP
              </p>
            </Field>
            <div className="flex flex-col gap-1">
              {/* biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé */}
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.nla}
                  onCheckedChange={(nla) => set({ nla })}
                />
                S'authentifier avant l'ouverture de l'écran (NLA)
              </label>
              <p className="pl-6 text-muted-foreground text-xs">
                À décocher seulement si le serveur le demande, comme certains
                PSM.
              </p>
            </div>
            {/* biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé */}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={draft.clipboard}
                onCheckedChange={(clipboard) => set({ clipboard })}
              />
              Partager le presse-papiers (texte seulement)
            </label>
          </>
        ) : (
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
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="flex items-end gap-2">
            <IconPicker
              icon={draft.icon}
              kind={draft.isRdp ? "monitor" : "server"}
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
        {!draft.isRdp && (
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
        )}

        {error && <ErrorMessage>{error}</ErrorMessage>}
        {test === "passed" && (
          <p
            className="flex items-center gap-2 text-sm text-success-foreground"
            role="status"
          >
            <CircleCheckIcon className="size-4" />
            Connexion réussie
          </p>
        )}
        <div className="flex gap-2">
          {/* Au Bureau à distance, essayer ouvrirait une session, ou reprendrait celle d'un autre poste. */}
          {!draft.isRdp && (
            <Button
              loading={test === "running"}
              onClick={runTest}
              size="lg"
              title="Vérifier la connexion sans enregistrer"
              variant="outline"
            >
              Tester
            </Button>
          )}
          <Button onClick={() => save(false)} size="lg" variant="outline">
            Enregistrer
          </Button>
          {/* Seul bouton d'envoi : Entrée se connecte. */}
          <Button className="flex-1" size="lg" type="submit">
            Se connecter
          </Button>
        </div>
      </form>
      {/* Une question attend que la palette se ferme : elle prendrait la saisie en cours. */}
      {!props.paletteOpen && prompts}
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
