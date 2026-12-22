import { expect, test } from "vitest"
import type { SavedSession } from "./backend"
import {
  address,
  buildTree,
  type Draft,
  emptySession,
  filterLibrary,
  folderKeys,
  fromDraft,
  rebaseKeys,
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
  expect(tree.folders.map((f) => f.icon)).toEqual(["Prod", "Vide"])
  expect(tree.sessions.map((s) => s.name)).toEqual(["seul"])
  const [prod] = tree.folders
  expect(prod?.sessions.map((s) => s.name)).toEqual(["web2", "web10"])
  expect(folderKeys(["Prod", "Données"])).toEqual([
    prod?.key,
    prod?.folders[0]?.key,
  ])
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
