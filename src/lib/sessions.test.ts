import { expect, test } from "vitest"
import type { SavedSession } from "./backend"
import {
  accepts,
  address,
  buildTree,
  type Draft,
  type Drop,
  displayName,
  type Entry,
  emptySession,
  entryKey,
  type Folder,
  filterLibrary,
  folderKeys,
  fromDraft,
  isFolder,
  listSessions,
  orderAfter,
  rebaseKeys,
  switchProtocol,
  toDraft,
} from "./sessions"

const session = (
  name: string,
  folder: string[] = [],
  more: Partial<SavedSession> = {},
): SavedSession => ({
  ...emptySession,
  id: name,
  name,
  folder,
  host: `${name || "sans-nom"}.local`,
  user: "bob",
  auth: { kind: "agent" },
  ...more,
})

const folder = (...path: string[]) => ({ path, icon: path.join("-") })

const names = (folder: Folder | undefined) =>
  folder?.entries.map((e) => (isFolder(e) ? `${e.name}/` : displayName(e)))
const find = (folder: Folder, name: string) => {
  const found = folder.entries.find(
    (e) => (isFolder(e) ? e.name : displayName(e)) === name,
  )
  if (!found) throw new Error(`${name} absent`)
  return found
}
const inside = (folder: Folder, name: string) => {
  const found = find(folder, name)
  if (!isFolder(found)) throw new Error(`${name} n'est pas un dossier`)
  return found
}

test("l'arbre suit les dossiers et trie les nombres", () => {
  const tree = buildTree({
    folders: [folder("Prod", "Données"), folder("Prod"), folder("Vide")],
    sessions: [
      session("web10", ["Prod"]),
      session("web2", ["Prod"]),
      session("db", ["Prod", "Données"]),
      session("seul"),
    ],
  })
  expect(names(tree)).toEqual(["Prod/", "Vide/", "seul"])
  const prod = inside(tree, "Prod")
  expect(prod.icon).toBe("Prod")
  expect(names(prod)).toEqual(["Données/", "web2", "web10"])
  expect(folderKeys(["Prod", "Données"])).toEqual([
    prod.key,
    inside(prod, "Données").key,
  ])
})

test("les sessions se listent dans l'ordre de l'arbre", () => {
  const tree = buildTree({
    folders: [folder("Prod"), folder("Vide")],
    sessions: [
      session("accueil"),
      session("web10", ["Prod"]),
      session("web2", ["Prod"]),
    ],
  })
  expect(listSessions(tree).map(displayName)).toEqual([
    "web2",
    "web10",
    "accueil",
  ])
})

test("l'ordre choisi passe avant les noms, les nouveautés à la fin", () => {
  const tree = buildTree({
    folders: [{ ...folder("Prod"), position: 1 }, folder("Neuf")],
    sessions: [
      session("ajout"),
      session("a", [], { position: 2 }),
      session("z", [], { position: 0 }),
    ],
  })
  expect(names(tree)).toEqual(["z", "Prod/", "a", "Neuf/", "ajout"])
})

test("un élément lâché prend sa place parmi tous ses voisins", () => {
  const library = {
    folders: [folder("Prod"), folder("Prod", "Web"), folder("Test")],
    sessions: [session("a", ["Prod"]), session("b", ["Prod"]), session("c")],
  }
  const tree = buildTree(library)
  const prod = inside(tree, "Prod")
  const beside = (entry: Entry, after: boolean) => ({
    key: entryKey(entry),
    after,
  })
  const web = { folder: ["Prod", "Web"] }
  const [a, b, c] = ["a", "b", "c"].map((id) => ({ session: id }))
  const order = (moved: Entry, drop: Drop) => orderAfter(library, moved, drop)

  const afterA = { folder: ["Prod"], beside: beside(find(prod, "a"), true) }
  expect(order(find(tree, "c"), afterA)).toEqual([web, a, c, b])
  // Un dossier qui arrive est désigné par son nouveau chemin.
  expect(order(find(tree, "Test"), afterA)).toEqual([
    web,
    a,
    { folder: ["Prod", "Test"] },
    b,
  ])
  const first = { folder: ["Prod"], beside: beside(find(prod, "Web"), false) }
  expect(order(find(prod, "b"), first)).toEqual([b, web, a])
  // Déjà à cette place, ou lâché sur le dossier sans viser de place.
  expect(order(find(prod, "b"), afterA)).toBeNull()
  expect(order(find(tree, "c"), { folder: ["Prod"] })).toEqual([])
})

test("un dossier ne se lâche ni dans lui-même ni à côté de lui-même", () => {
  const tree = buildTree({
    folders: [folder("Prod"), folder("Prod", "Web"), folder("Production")],
    sessions: [],
  })
  const prod = inside(tree, "Prod")
  expect(accepts({ folder: ["Prod"] }, prod)).toBe(false)
  expect(accepts({ folder: ["Prod", "Web"] }, prod)).toBe(false)
  expect(accepts({ folder: ["Production"] }, prod)).toBe(true)
  const beside = { key: prod.key, after: true }
  expect(accepts({ folder: [], beside }, prod)).toBe(false)
  expect(accepts({ folder: [], beside }, inside(prod, "Web"))).toBe(true)
})

test("la recherche ignore accents, casse et ordre des mots", () => {
  const sessions = [
    session("db", ["Prod", "Données"]),
    session("web", ["Test"]),
  ]
  const [prod, data, vide] = [
    folder("Prod"),
    folder("Prod", "Données"),
    folder("Prod", "Vide"),
  ]
  const all = { sessions, folders: [prod, data, vide, folder("Test")] }
  expect(filterLibrary(all, "donnees DB")).toEqual({
    sessions: [sessions[0]],
    folders: [prod, data],
  })
  expect(filterLibrary(all, "bob@web").sessions).toEqual([sessions[1]])
  expect(filterLibrary(all, "vide")).toEqual({
    sessions: [],
    folders: [prod, vide],
  })
  expect(filterLibrary(all, " ")).toEqual(all)
})

test("un dossier déplacé reste déplié, avec ses sous-dossiers", () => {
  const folders = [folder("Prod"), folder("Prod", "Web"), folder("Production")]
  const open = [...folderKeys(["Prod", "Web"]), ...folderKeys(["Production"])]
  expect(rebaseKeys(open, folders, ["Prod"], ["Client", "Prod"])).toEqual([
    ...folderKeys(["Client", "Prod", "Web"]).slice(1),
    ...folderKeys(["Production"]),
  ])
})

test("une session modifiée sans changement reste identique", () => {
  const original = session("a", ["Client A/B", "Prod"], {
    icon: "database",
    host: "fe80::1",
    port: 2222,
    auth: { kind: "key", path: "C:\\cles\\a.ppk" },
    jumps: [
      { host: "b1", port: 22, user: "x", auth: { kind: "password" } },
      { host: "::1", port: 2200, user: "y", auth: { kind: "agent" } },
    ],
  })
  expect(fromDraft(toDraft(original), original)).toEqual(original)
})

test("un dossier renommé pendant la saisie n'est pas recréé", () => {
  const draft = toDraft(session("a", ["Prod"]))
  const renamed = session("a", ["Production"])
  expect(fromDraft(draft, renamed)).toEqual(renamed)
})

test("un dossier connu garde son « / », un nouveau s'en sert pour séparer", () => {
  const original = session("a")
  const read = (folder: string) => {
    const draft = { ...toDraft(original), folder }
    return fromDraft(draft, original, [["Client A/B", "Prod"]])
  }
  expect(read("Client A/B / Prod")).toMatchObject({
    folder: ["Client A/B", "Prod"],
  })
  expect(read("A / B/")).toMatchObject({ folder: ["A", "B"] })
  expect(read("")).toMatchObject({ folder: [] })
})

test("le formulaire signale ce qui manque", () => {
  const original = session("a")
  const read = (change: Partial<Draft>) =>
    fromDraft({ ...toDraft(original), ...change }, original)
  expect(read({ address: "" })).toBe("Adresse invalide")
  expect(read({ port: "x" })).toBe("Port invalide")
  expect(read({ user: " " })).toBe("Il manque l'utilisateur")
  expect(read({ kind: "key" })).toBe("Choisis une clé privée")
  const jump = { address: "bastion", kind: "password", keyPath: "" } as const
  expect(read({ jumps: [jump] })).toMatchObject({
    jumps: [{ host: "bastion", port: 22, user: "bob" }],
  })
})

test("adresse affichée", () => {
  expect(address({ user: "", host: "h", port: 22 })).toBe("h")
  expect(address({ user: "u", host: "::1", port: 23 })).toBe("u@[::1]:23")
})

test("une session du Bureau à distance garde ses réglages, sans clé ni bastion", () => {
  const desktop: SavedSession = {
    ...emptySession,
    host: "win",
    port: 3389,
    user: "CORP\\bob",
    auth: { kind: "password" },
    rdp: {
      nla: false,
      program: "psm /u root /a db /c PSM-SSH",
      clipboard: false,
    },
  }
  expect(address(desktop)).toBe("CORP\\bob@win")
  expect(address({ ...desktop, port: 3390 })).toBe("CORP\\bob@win:3390")
  expect(fromDraft(toDraft(desktop), desktop)).toEqual(desktop)

  // Ce qui n'a de sens qu'en SSH ne gêne pas, même incomplet.
  const ssh = {
    ...toDraft(emptySession),
    address: "bob@win",
    jumps: [{ address: "", kind: "key" as const, keyPath: "" }],
  }
  const draft = { ...ssh, ...switchProtocol(ssh, true) }
  expect(fromDraft(draft, emptySession)).toMatchObject({
    port: 3389,
    auth: { kind: "password" },
    jumps: [],
    rdp: { nla: true, program: "", clipboard: true },
  })
  const back = { ...draft, ...switchProtocol(draft, false) }
  expect(back).toEqual(ssh)
  // Un port choisi reste.
  expect(switchProtocol({ ...ssh, port: "2222" }, true).port).toBe("2222")
})
