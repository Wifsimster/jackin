import { expect, test } from "vitest"
import { outputName } from "@/lib/terminal-text"

test("le nom proposé est accepté par Windows", () => {
  const name = outputName('bob@[::1]:2222 / "a"', new Date(2026, 0, 5, 9, 7))
  expect(name).toBe("bob@[-1]-2222 - -a- 2026-01-05 09h07.txt")
})
