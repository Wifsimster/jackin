import { expect, test } from "vitest"
import type { KeyInfo } from "./backend"
import { freeName, nameFromFile, usedBy } from "./keys"
import { emptySession } from "./sessions"

const key = (name: string): KeyInfo => ({
  path: `C:\\Users\\bob\\.ssh\\${name}`,
  name,
  format: "openssh",
  locked: true,
  public: null,
})

test("une clé est utilisée par une session ou par son bastion", () => {
  const path = "c:/users/Bob/.ssh/id"
  const auth = { kind: "key", path } as const
  const direct = { ...emptySession, id: "1", auth }
  const jump = { host: "b", port: 22, user: "bob", auth }
  const through = {
    ...emptySession,
    id: "2",
    auth: { kind: "agent" } as const,
    jumps: [jump],
  }
  const other = { ...emptySession, id: "3" }
  expect(usedBy(key("id").path, [direct, through, other])).toEqual([
    direct,
    through,
  ])
})

test("le nom proposé est libre et accepté par OpenSSH", () => {
  expect(freeName("id", [])).toBe("id")
  expect(freeName("id", [key("ID"), key("id_2")])).toBe("id_3")
  expect(nameFromFile("Clé de démo (2).ppk")).toBe("Cle_de_demo_2")
  expect(nameFromFile(".ppk")).toBe("cle")
})
