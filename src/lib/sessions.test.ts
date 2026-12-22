import { expect, test } from "vitest"
import type { SavedSession } from "./backend"
import {
  address,
  buildTree,
  emptySession,
  filterSessions,
  folderKeys,
  fromDraft,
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

test("l'arbre suit les dossiers et trie les nombres", () => {
  const tree = buildTree([
    session("web10", ["Prod"]),
    session("web2", ["Prod"]),
    session("db", ["Prod", "Données"]),
    session("seul"),
  ])
  expect(tree.sessions.map((s) => s.name)).toEqual(["seul"])
  const [prod] = tree.folders
  expect(prod?.sessions.map((s) => s.name)).toEqual(["web2", "web10"])
  expect(folderKeys(["Prod", "Données"])).toEqual([
    prod?.key,
    prod?.folders[0]?.key,
  ])
})

test("la recherche ignore accents, casse et ordre des mots", () => {
  const all = [session("db", ["Prod", "Données"]), session("web", ["Test"])]
  expect(filterSessions(all, "donnees DB")).toEqual([all[0]])
  expect(filterSessions(all, "bob@web")).toEqual([all[1]])
  expect(filterSessions(all, " ")).toEqual(all)
})

test("une session modifiée sans changement reste identique", () => {
  const original = session("a", ["Client A/B", "Prod"], {
    host: "fe80::1",
    port: 2222,
    auth: { kind: "key", path: "C:\\cles\\a.ppk" },
    jumps: [
      { host: "b1", port: 22, user: "x", auth: { kind: "password" } },
      { host: "::1", port: 2200, user: "y", auth: { kind: "agent" } },
    ],
  })
  expect(fromDraft(toDraft(original))).toEqual(original)
})

test("le formulaire signale ce qui manque", () => {
  const draft = toDraft(session("a"))
  expect(fromDraft({ ...draft, address: "" })).toBe("Adresse invalide")
  expect(fromDraft({ ...draft, port: "x" })).toBe("Port invalide")
  expect(fromDraft({ ...draft, user: " " })).toBe("Il manque l'utilisateur")
  expect(fromDraft({ ...draft, kind: "key" })).toBe("Choisis une clé privée")
  const jump = { address: "bastion", kind: "password", keyPath: "" } as const
  expect(fromDraft({ ...draft, jumps: [jump] })).toMatchObject({
    jumps: [{ host: "bastion", port: 22, user: "bob" }],
  })
  expect(fromDraft({ ...draft, folder: "A / B/" })).toMatchObject({
    folder: ["A", "B"],
  })
})

test("adresse affichée", () => {
  expect(address({ user: "", host: "h", port: 22 })).toBe("h")
  expect(address({ user: "u", host: "::1", port: 23 })).toBe("u@[::1]:23")
})
