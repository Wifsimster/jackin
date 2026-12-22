import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { FolderOpenIcon, KeyRoundIcon, LockIcon, UsersIcon } from "lucide-react"
import { type FormEvent, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { type Auth, defaultKey, pickKey, type Target } from "@/lib/backend"
import { parseAddress, validPort } from "@/lib/target"

type Kind = Auth["kind"]
type Saved = {
  address: string
  port: string
  user: string
  kind: Kind
  keyPath: string
}

const STORAGE = "jackin.last-connection"

/** Aucun secret ici : ni mot de passe, ni passphrase. */
function loadSaved(): Saved {
  const empty: Saved = {
    address: "",
    port: "22",
    user: "",
    kind: "key",
    keyPath: "",
  }
  try {
    return { ...empty, ...JSON.parse(localStorage.getItem(STORAGE) ?? "{}") }
  } catch {
    return empty
  }
}

export function ConnectForm(props: {
  error: string | null
  onConnect: (target: Target) => void
}) {
  const [form, setForm] = useState(loadSaved)
  const [secret, setSecret] = useState("")
  const [invalid, setInvalid] = useState<string | null>(null)
  const set = (change: Partial<Saved>) =>
    setForm((previous) => ({ ...previous, ...change }))

  useEffect(() => {
    void defaultKey().then((path) =>
      setForm((previous) =>
        previous.keyPath || !path ? previous : { ...previous, keyPath: path },
      ),
    )
  }, [])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const address = parseAddress(form.address)
    if (!address) return setInvalid("Adresse invalide")
    const port = address.port ?? Number(form.port)
    if (!validPort(port)) return setInvalid("Port invalide")
    const user = address.user ?? form.user.trim()
    if (!user) return setInvalid("Il manque l'utilisateur")
    if (form.kind === "key" && !form.keyPath)
      return setInvalid("Choisis une clé privée")
    setInvalid(null)

    const saved = { ...form, address: address.host, port: String(port), user }
    setForm(saved)
    localStorage.setItem(STORAGE, JSON.stringify(saved))
    const auth: Auth =
      form.kind === "password"
        ? { kind: "password", password: secret }
        : form.kind === "key"
          ? { kind: "key", path: form.keyPath, passphrase: secret }
          : { kind: "agent" }
    props.onConnect({ host: address.host, port, user, auth })
  }

  const error = invalid ?? props.error
  return (
    <main className="grid min-h-0 flex-1 place-items-center overflow-auto p-6">
      <form className="flex w-full max-w-md flex-col gap-5" onSubmit={submit}>
        <header className="flex items-center gap-3">
          <img alt="" className="size-11" src="/favicon.svg" />
          <div>
            <h1 className="font-semibold text-xl tracking-tight">JackIn</h1>
            <p className="text-muted-foreground text-sm">
              Branche-toi à un serveur.
            </p>
          </div>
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
              value={form.address}
            />
          </Field>
          <Field>
            <FieldLabel>Port</FieldLabel>
            <Input
              inputMode="numeric"
              name="port"
              onChange={(e) => set({ port: e.target.value })}
              value={form.port}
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
            value={form.user}
          />
        </Field>

        <div className="flex flex-col gap-3">
          <RadioGroup
            aria-label="Authentification"
            onValueChange={(kind) => {
              set({ kind: kind as Kind })
              setSecret("")
            }}
            render={<SegmentedControl className="w-full" />}
            value={form.kind}
          >
            {(
              [
                ["key", "Clé", KeyRoundIcon],
                ["password", "Mot de passe", LockIcon],
                ["agent", "Agent SSH", UsersIcon],
              ] as const
            ).map(([value, label, Icon]) => (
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

          {form.kind === "key" && (
            <>
              <Field>
                <FieldLabel>Clé privée</FieldLabel>
                <div className="flex w-full gap-2">
                  <Input
                    name="key"
                    onChange={(e) => set({ keyPath: e.target.value })}
                    spellCheck={false}
                    value={form.keyPath}
                  />
                  <Button
                    aria-label="Parcourir"
                    onClick={() =>
                      void pickKey().then(
                        (path) => path && set({ keyPath: path }),
                      )
                    }
                    size="icon"
                    variant="outline"
                  >
                    <FolderOpenIcon />
                  </Button>
                </div>
              </Field>
              <Field>
                <FieldLabel>Passphrase</FieldLabel>
                <Input
                  autoComplete="off"
                  name="passphrase"
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="Seulement si la clé est protégée"
                  type="password"
                  value={secret}
                />
              </Field>
            </>
          )}
          {form.kind === "password" && (
            <Field>
              <FieldLabel>Mot de passe</FieldLabel>
              <Input
                autoComplete="off"
                name="password"
                onChange={(e) => setSecret(e.target.value)}
                type="password"
                value={secret}
              />
              <FieldDescription>Il n'est pas enregistré.</FieldDescription>
            </Field>
          )}
          {form.kind === "agent" && (
            <p className="text-muted-foreground text-sm">
              Utilise les clés de l'agent OpenSSH de Windows ou de Pageant.
            </p>
          )}
        </div>

        {error && (
          <p
            className="select-text whitespace-pre-wrap rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-destructive-foreground text-sm"
            role="alert"
          >
            {error}
          </p>
        )}
        <Button size="lg" type="submit">
          Se connecter
        </Button>
      </form>
    </main>
  )
}
