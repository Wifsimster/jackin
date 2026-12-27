import {
  CopyIcon,
  EllipsisIcon,
  FolderOpenIcon,
  ImportIcon,
  KeyRoundIcon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  ServerIcon,
  UsersIcon,
} from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import {
  CreateKeyDialog,
  ImportKeyDialog,
  InstallKeyDialog,
  PassphraseDialog,
} from "@/components/key-dialogs"
import { usePrompts } from "@/components/prompts"
import { Button } from "@/components/ui/button"
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu"
import {
  describeKey,
  type KeyInfo,
  type Keys,
  keyFromAgent,
  keyToAgent,
  listKeys,
  pickKey,
  revealKey,
  type SavedSession,
  writeClipboard,
} from "@/lib/backend"
import { usedBy } from "@/lib/keys"
import { displayName } from "@/lib/sessions"

type Dialog =
  | { kind: "create" }
  | { kind: "import" | "passphrase" | "install"; info: KeyInfo }

export function KeysView(props: {
  sessions: SavedSession[]
  onSave: (session: SavedSession) => Promise<unknown>
  onNotice: (text: string) => void
}) {
  const { onNotice } = props
  const [known, setKnown] = useState<Keys | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [prompts, onEvent] = usePrompts(onNotice)

  const refresh = () =>
    listKeys().then(setKnown, (reason) => setError(String(reason)))
  // biome-ignore lint/correctness/useExhaustiveDependencies: à l'ouverture seulement
  useEffect(() => void refresh(), [])

  const run = (action: Promise<unknown>, done?: string) =>
    void action.then(
      () => {
        if (done) onNotice(done)
        return refresh()
      },
      (reason) => onNotice(String(reason)),
    )
  const close = () => setDialog(null)
  const finish = (notice: string) => {
    close()
    onNotice(notice)
    void refresh()
  }
  const pick = async () => {
    const path = await pickKey()
    if (path) setDialog({ kind: "import", info: await describeKey(path) })
  }

  const actions = (
    <div className="flex gap-2">
      <Button
        disabled={!known}
        onClick={() => pick().catch((reason) => onNotice(String(reason)))}
        variant="outline"
      >
        <ImportIcon />
        Importer
      </Button>
      <Button disabled={!known} onClick={() => setDialog({ kind: "create" })}>
        <PlusIcon />
        Nouvelle clé
      </Button>
    </div>
  )

  return (
    <main className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 p-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-semibold text-xl tracking-tight">Clés SSH</h1>
            <p className="break-all text-muted-foreground text-sm">
              {known?.folder ?? "Lecture…"}
              {known && !known.agent && (
                <span title="Pour l'utiliser, démarre le service Windows « OpenSSH Authentication Agent » ou Pageant">
                  {" · agent SSH arrêté"}
                </span>
              )}
            </p>
          </div>
          {actions}
        </header>
        {error && (
          <p className="text-destructive-foreground text-sm" role="alert">
            {error}
          </p>
        )}
        {known?.keys.length === 0 && (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-center">
            <KeyRoundIcon className="size-6 text-muted-foreground" />
            <p className="font-medium">Aucune clé sur ce PC</p>
            <p className="max-w-sm text-muted-foreground text-sm">
              Une clé remplace le mot de passe : crée-la ici, puis installe-la
              sur tes serveurs en un clic.
            </p>
          </div>
        )}
        <ul className="flex flex-col gap-2">
          {known?.keys.map((info) => (
            <Row
              agent={known.agent}
              info={info}
              key={info.path}
              onCopy={(line) =>
                run(writeClipboard(line), "Clé publique copiée")
              }
              onDialog={(kind) => setDialog({ kind, info })}
              onForget={(line) =>
                run(keyFromAgent(line), `${info.name} retirée de l'agent`)
              }
              onLoad={() =>
                run(
                  keyToAgent(info.path, onEvent),
                  `${info.name} chargée dans l'agent`,
                )
              }
              onReveal={() =>
                revealKey(info.path).catch((e) => onNotice(String(e)))
              }
              sessions={usedBy(info.path, props.sessions)}
            />
          ))}
        </ul>
      </div>

      {known && dialog?.kind === "create" && (
        <CreateKeyDialog known={known} onClose={close} onDone={finish} />
      )}
      {known && dialog?.kind === "import" && (
        <ImportKeyDialog
          known={known}
          onClose={close}
          onDone={finish}
          source={dialog.info}
        />
      )}
      {dialog?.kind === "passphrase" && (
        <PassphraseDialog info={dialog.info} onClose={close} onDone={finish} />
      )}
      {dialog?.kind === "install" && (
        <InstallKeyDialog
          info={dialog.info}
          onClose={close}
          onDone={finish}
          onNotice={onNotice}
          onSave={props.onSave}
          sessions={props.sessions}
        />
      )}
      {prompts}
    </main>
  )
}

function Row(props: {
  info: KeyInfo
  agent: string[] | null
  sessions: SavedSession[]
  onCopy: (line: string) => void
  onDialog: (kind: "import" | "passphrase" | "install") => void
  onLoad: () => void
  onForget: (line: string) => void
  onReveal: () => void
}) {
  const { info, sessions } = props
  const key = info.public
  const loaded = key !== null && props.agent?.includes(key.fingerprint)
  const count = sessions.length
  return (
    <li
      aria-label={info.name}
      className="flex items-center gap-3 rounded-lg border bg-card p-3"
    >
      <KeyRoundIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate font-medium text-sm" title={info.path}>
            {info.name}
          </span>
          <Badge>{key?.algorithm ?? "Type inconnu"}</Badge>
          {info.format !== "openssh" && (
            <Badge>{info.format === "putty" ? "PuTTY" : "PEM"}</Badge>
          )}
          {info.locked ? (
            <Badge>
              <LockIcon />
              Protégée
            </Badge>
          ) : (
            <Badge className="border-warning/40 text-warning-foreground">
              <LockOpenIcon />
              Sans passphrase
            </Badge>
          )}
          {loaded && (
            <Badge className="border-primary/40 text-primary">
              <UsersIcon />
              Dans l'agent
            </Badge>
          )}
        </div>
        <p
          className="mt-1 select-text truncate font-mono text-muted-foreground text-xs"
          title={key?.fingerprint}
        >
          {key?.fingerprint ?? "Partie publique inconnue"}
        </p>
        <p
          className="truncate text-muted-foreground text-xs"
          title={sessions.map(displayName).join(", ") || undefined}
        >
          {[
            key?.comment,
            count
              ? `${count} session${count > 1 ? "s" : ""}`
              : "aucune session",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {key && (
        <>
          <Button
            aria-label={`Copier la clé publique ${info.name}`}
            onClick={() => props.onCopy(key.line)}
            size="icon-sm"
            title="Copier la clé publique"
            variant="ghost"
          >
            <CopyIcon />
          </Button>
          <Button
            onClick={() => props.onDialog("install")}
            size="sm"
            variant="outline"
          >
            <ServerIcon />
            Installer
          </Button>
        </>
      )}
      <Menu>
        <MenuTrigger
          aria-label={`Autres actions pour ${info.name}`}
          render={<Button size="icon-sm" variant="ghost" />}
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end">
          {info.format === "openssh" ? (
            <MenuItem onClick={() => props.onDialog("passphrase")}>
              <LockIcon />
              {info.locked ? "Changer la passphrase" : "Ajouter une passphrase"}
            </MenuItem>
          ) : (
            <MenuItem onClick={() => props.onDialog("import")}>
              <ImportIcon />
              Convertir au format OpenSSH
            </MenuItem>
          )}
          {loaded ? (
            <MenuItem onClick={() => props.onForget(key.line)}>
              <UsersIcon />
              Retirer de l'agent
            </MenuItem>
          ) : (
            <MenuItem disabled={!props.agent} onClick={props.onLoad}>
              <UsersIcon />
              Charger dans l'agent
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem onClick={props.onReveal}>
            <FolderOpenIcon />
            Afficher dans l'Explorateur
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  )
}

function Badge(props: { className?: string; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-1.5 py-0.5 text-xs [&_svg]:size-3 ${props.className ?? "text-muted-foreground"}`}
    >
      {props.children}
    </span>
  )
}
