import type {
  Auth,
  Hop,
  Item,
  Library,
  SavedFolder,
  SavedSession,
} from "@/lib/backend"
import { parseAddress, validPort } from "@/lib/target"

export type Folder = SavedFolder & {
  name: string
  /** Chemin complet, unique, pour retenir les dossiers ouverts. */
  key: string
  /** Sous-dossiers et sessions, dans l'ordre affiché. */
  entries: Entry[]
}
export type Entry = Folder | SavedSession

export const isFolder = (entry: Entry): entry is Folder => "entries" in entry
export const entryKey = (entry: Entry) =>
  isFolder(entry) ? entry.key : entry.id
export const toItem = (entry: Entry): Item =>
  isFolder(entry) ? { folder: entry.path } : { session: entry.id }

export const displayName = (session: SavedSession) =>
  session.name || address(session)

export const SSH_PORT = 22
export const RDP_PORT = 3389

export const address = ({
  user,
  host,
  port,
  rdp,
}: Omit<Hop, "auth"> & Pick<SavedSession, "rdp">) => {
  const usual = port === (rdp ? RDP_PORT : SSH_PORT)
  const name = host.includes(":") && !usual ? `[${host}]` : host
  return `${user ? `${user}@` : ""}${name}${usual ? "" : `:${port}`}`
}

const compare = new Intl.Collator("fr", { numeric: true, sensitivity: "base" })
  .compare
const plain = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()

/** Un dossier est dans lui-même. */
export const isInside = (path: string[], folder: string[]) =>
  folder.every((name, index) => path[index] === name)

/** Nouveau chemin de ce qui se trouvait dans `from`, une fois `from` devenu `to`. */
export const rebase = (path: string[], from: string[], to: string[]) =>
  isInside(path, from) ? [...to, ...path.slice(from.length)] : path

/** Chaque mot cherché doit se trouver dans l'un des textes, sans tenir compte des accents. */
export function matches(texts: string[], query: string) {
  const text = plain(texts.join(" "))
  return plain(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

/** Garde ce dont le nom, l'adresse ou le dossier correspond. */
export function filterLibrary(library: Library, query: string): Library {
  const sessions = library.sessions.filter((session) =>
    matches([session.name, address(session), ...session.folder], query),
  )
  const shown = [
    ...sessions.map((session) => session.folder),
    ...library.folders
      .map((folder) => folder.path)
      .filter((path) => matches(path, query)),
  ]
  const folders = library.folders.filter((folder) =>
    shown.some((path) => isInside(path, folder.path)),
  )
  return { folders, sessions }
}

/** Ce qui a été placé à la main d'abord, puis les dossiers et les sessions par nom. */
const compareEntries = (a: Entry, b: Entry) => {
  const last = Number.MAX_SAFE_INTEGER
  const name = (entry: Entry) =>
    isFolder(entry) ? entry.name : displayName(entry)
  return (
    (a.position ?? last) - (b.position ?? last) ||
    Number(isFolder(b)) - Number(isFolder(a)) ||
    compare(name(a), name(b))
  )
}

const subfolder = (folder: Folder, name: string) =>
  folder.entries.filter(isFolder).find((child) => child.name === name)

export function buildTree({ folders, sessions }: Library): Folder {
  const node = (path: string[]): Folder => ({
    name: path.at(-1) ?? "",
    key: folderKey(path),
    path,
    icon: "",
    entries: [],
  })
  const root = node([])
  const at = (path: string[]) => {
    let folder = root
    for (const [index, name] of path.entries()) {
      let child = subfolder(folder, name)
      if (!child) {
        child = node(path.slice(0, index + 1))
        folder.entries.push(child)
      }
      folder = child
    }
    return folder
  }
  for (const { path, icon, position } of folders)
    Object.assign(at(path), { icon, position })
  for (const session of sessions) at(session.folder).entries.push(session)
  const sort = (folder: Folder) => {
    folder.entries.sort(compareEntries)
    folder.entries.filter(isFolder).forEach(sort)
  }
  sort(root)
  return root
}

/** Toutes les sessions, dans l'ordre affiché. */
export const listSessions = (folder: Folder): SavedSession[] =>
  folder.entries.flatMap((entry) =>
    isFolder(entry) ? listSessions(entry) : [entry],
  )

/** Où un élément est lâché : à côté d'un autre, ou sur le dossier, sans place précise. */
export type Drop = {
  folder: string[]
  beside?: { key: string; after: boolean }
}

/** Un dossier ne va pas dans lui-même, et rien ne se place par rapport à soi. */
export const accepts = ({ folder, beside }: Drop, moved: Entry) =>
  beside?.key !== entryKey(moved) &&
  !(isFolder(moved) && isInside(folder, moved.path))

/**
 * Ordre du dossier d'arrivée une fois l'élément lâché : vide si le dossier garde le sien, `null` si
 * rien ne change. Part de toute la bibliothèque : une recherche peut cacher des voisins.
 */
export function orderAfter(library: Library, moved: Entry, drop: Drop) {
  const { folder, beside } = drop
  if (!beside) return []
  const { entries } = folder.reduce(
    (parent, name) => subfolder(parent, name) ?? parent,
    buildTree(library),
  )
  const others = entries.filter((e) => entryKey(e) !== entryKey(moved))
  const index = others.findIndex((e) => entryKey(e) === beside.key)
  const landed = isFolder(moved)
    ? { ...moved, path: [...folder, moved.name] }
    : moved
  const order = others.toSpliced(index + Number(beside.after), 0, landed)
  const keys = (list: Entry[]) => list.map(entryKey).join()
  return keys(order) === keys(entries) ? null : order.map(toItem)
}

export const folderKeys = (folder: string[]) => {
  const keys: string[] = []
  for (const name of folder)
    keys.push(JSON.stringify([keys.at(-1) ?? "", name]))
  return keys
}
export const folderKey = (folder: string[]) => folderKeys(folder).at(-1) ?? ""

/** Un dossier déplié le reste quand il est renommé ou déplacé. */
export function rebaseKeys(
  keys: string[],
  folders: SavedFolder[],
  from: string[],
  to: string[],
) {
  const moved = new Map(
    folders.map(({ path }) => [
      folderKey(path),
      folderKey(rebase(path, from, to)),
    ]),
  )
  return [...new Set(keys.map((key) => moved.get(key) ?? key))]
}

export const joinFolder = (folder: string[]) => folder.join(" / ")

export const sortFolders = (folders: SavedFolder[]) =>
  folders
    .map((folder) => folder.path)
    .sort((a, b) => compare(joinFolder(a), joinFolder(b)))

export type HopDraft = { address: string; kind: Auth["kind"]; keyPath: string }

export type Draft = HopDraft & {
  name: string
  icon: string
  /** `null` tant qu'il n'est pas modifié : le dossier peut être renommé pendant la saisie. */
  folder: string | null
  port: string
  user: string
  jumps: HopDraft[]
  isRdp: boolean
  nla: boolean
  program: string
  clipboard: boolean
}

const keyPath = (auth: Auth) => (auth.kind === "key" ? auth.path : "")

export function toDraft(session: SavedSession): Draft {
  return {
    name: session.name,
    icon: session.icon,
    folder: null,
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
    isRdp: Boolean(session.rdp),
    nla: session.rdp?.nla ?? true,
    program: session.rdp?.program ?? "",
    clipboard: session.rdp?.clipboard ?? true,
  }
}

/** Change de protocole : le port suit, sauf s'il a été choisi. */
export const switchProtocol = (draft: Draft, isRdp: boolean) => {
  const [from, to] = isRdp ? [SSH_PORT, RDP_PORT] : [RDP_PORT, SSH_PORT]
  const port = draft.port === String(from) ? String(to) : draft.port
  return { isRdp, port }
}

export const emptySession: SavedSession = {
  id: "",
  name: "",
  icon: "",
  folder: [],
  host: "",
  port: 22,
  user: "",
  auth: { kind: "key", path: "" },
  jumps: [],
}

/** Retourne le premier problème à corriger, sous forme de texte. */
export function fromDraft(
  draft: Draft,
  session: SavedSession,
  folders: string[][] = [],
): SavedSession | string {
  const target = parseAddress(draft.address)
  if (!target) return "Adresse invalide"
  const port = target.port ?? Number(draft.port)
  if (!validPort(port)) return "Port invalide"
  const user = target.user ?? draft.user.trim()
  if (!user) return "Il manque l'utilisateur"
  const common = {
    id: session.id,
    name: draft.name.trim(),
    icon: draft.icon,
    folder:
      draft.folder === null
        ? session.folder
        : readFolder(draft.folder, folders),
    host: target.host,
    port,
    user,
  }
  if (draft.isRdp)
    return {
      ...common,
      auth: { kind: "password" },
      jumps: [],
      rdp: {
        nla: draft.nla,
        program: draft.program.trim(),
        clipboard: draft.clipboard,
      },
    }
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
  return { ...common, auth, jumps }
}

/** Un nom de dossier peut lui-même contenir « / » : les dossiers connus passent d'abord. */
const readFolder = (text: string, folders: string[][]) =>
  folders.find((path) => joinFolder(path) === text) ??
  text
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)

function readAuth({ kind, keyPath }: HopDraft): Auth | null {
  if (kind !== "key") return { kind }
  const path = keyPath.trim()
  return path ? { kind, path } : null
}
