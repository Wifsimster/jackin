import type { Auth, Hop, SavedSession } from "@/lib/backend"
import { parseAddress, validPort } from "@/lib/target"

export type Folder = {
  name: string
  /** Chemin complet, unique, pour retenir les dossiers ouverts. */
  key: string
  folders: Folder[]
  sessions: SavedSession[]
}

export const displayName = (session: SavedSession) =>
  session.name || address(session)

export const address = ({ user, host, port }: Omit<Hop, "auth">) => {
  const name = host.includes(":") && port !== 22 ? `[${host}]` : host
  return `${user ? `${user}@` : ""}${name}${port === 22 ? "" : `:${port}`}`
}

const compare = new Intl.Collator("fr", { numeric: true, sensitivity: "base" })
  .compare
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

/** Chaque mot doit se trouver dans le nom, l'adresse ou le dossier. */
export function filterSessions(sessions: SavedSession[], query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean)
  return sessions.filter((session) => {
    const text = plain(
      [session.name, address(session), ...session.folder].join(" "),
    )
    return words.every((word) => text.includes(word))
  })
}

export function buildTree(sessions: SavedSession[]): Folder {
  const root: Folder = { name: "", key: "", folders: [], sessions: [] }
  for (const session of sessions) {
    let folder = root
    for (const name of session.folder) {
      let child = folder.folders.find((f) => f.name === name)
      if (!child) {
        const key = JSON.stringify([folder.key, name])
        child = { name, key, folders: [], sessions: [] }
        folder.folders.push(child)
      }
      folder = child
    }
    folder.sessions.push(session)
  }
  const sort = (folder: Folder) => {
    folder.folders.sort((a, b) => compare(a.name, b.name))
    folder.sessions.sort((a, b) => compare(displayName(a), displayName(b)))
    folder.folders.forEach(sort)
  }
  sort(root)
  return root
}

export const folderKeys = (folder: string[]) => {
  const keys: string[] = []
  for (const name of folder)
    keys.push(JSON.stringify([keys.at(-1) ?? "", name]))
  return keys
}

export type HopDraft = { address: string; kind: Auth["kind"]; keyPath: string }

export type Draft = HopDraft & {
  id: string
  name: string
  folder: string
  port: string
  user: string
  jumps: HopDraft[]
  /** Dossier d'origine : un nom importé peut lui-même contenir « / ». */
  original: string[]
}

const joinFolder = (folder: string[]) => folder.join(" / ")

const keyPath = (auth: Auth) => (auth.kind === "key" ? auth.path : "")

export function toDraft(session: SavedSession): Draft {
  return {
    id: session.id,
    name: session.name,
    folder: joinFolder(session.folder),
    original: session.folder,
    address: session.host,
    port: String(session.port),
    user: session.user,
    kind: session.auth.kind,
    keyPath: keyPath(session.auth),
    jumps: session.jumps.map((jump) => ({
      address: address(jump),
      kind: jump.auth.kind,
      keyPath: keyPath(jump.auth),
    })),
  }
}

export const emptySession: SavedSession = {
  id: "",
  name: "",
  folder: [],
  host: "",
  port: 22,
  user: "",
  auth: { kind: "key", path: "" },
  jumps: [],
}

/** Retourne le premier problème à corriger, sous forme de texte. */
export function fromDraft(draft: Draft): SavedSession | string {
  const target = parseAddress(draft.address)
  if (!target) return "Adresse invalide"
  const port = target.port ?? Number(draft.port)
  if (!validPort(port)) return "Port invalide"
  const user = target.user ?? draft.user.trim()
  if (!user) return "Il manque l'utilisateur"
  const auth = readAuth(draft)
  if (!auth) return "Choisis une clé privée"

  const jumps: Hop[] = []
  for (const jump of draft.jumps) {
    const parsed = parseAddress(jump.address)
    if (!parsed)
      return `Adresse de bastion invalide : ${jump.address || "vide"}`
    const jumpAuth = readAuth(jump)
    if (!jumpAuth) return `Choisis une clé pour le bastion ${parsed.host}`
    jumps.push({
      host: parsed.host,
      port: parsed.port ?? 22,
      user: parsed.user ?? user,
      auth: jumpAuth,
    })
  }
  const folder =
    draft.folder === joinFolder(draft.original)
      ? draft.original
      : draft.folder
          .split("/")
          .map((part) => part.trim())
          .filter(Boolean)
  return {
    id: draft.id,
    name: draft.name.trim(),
    folder,
    host: target.host,
    port,
    user,
    auth,
    jumps,
  }
}

function readAuth({ kind, keyPath }: HopDraft): Auth | null {
  if (kind !== "key") return { kind }
  const path = keyPath.trim()
  return path ? { kind, path } : null
}
