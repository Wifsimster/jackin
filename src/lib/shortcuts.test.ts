import { expect, test } from "vitest"
import {
  numberShortcut,
  readShortcut,
  refuseShortcut,
  SHORTCUTS,
} from "./shortcuts"

const event = (keys: string, key: string, code = "") => ({
  key,
  code,
  ctrlKey: keys.includes("ctrl"),
  shiftKey: keys.includes("maj"),
  altKey: keys.includes("alt"),
  metaKey: false,
})
const press = (keys: string, key: string, code = "") =>
  readShortcut(event(keys, key, code), SHORTCUTS)

test("chaque raccourci répond à ses touches, et à elles seules", () => {
  expect(press("ctrl", "k", "KeyK")).toBe("palette")
  // Verrouillage majuscule.
  expect(press("ctrl", "K", "KeyK")).toBe("palette")
  expect(press("ctrl", "Tab", "Tab")).toBe("next")
  expect(press("ctrl maj", "Tab", "Tab")).toBe("previous")
  expect(press("ctrl maj", "T", "KeyT")).toBe("new")
  expect(press("ctrl maj", "W", "KeyW")).toBe("close")
  expect(press("ctrl maj", "B", "KeyB")).toBe("sidebar")
})

test("un raccourci se change, sauf pour des touches déjà prises", () => {
  const changed = { ...SHORTCUTS, new: "Ctrl+N" }
  expect(readShortcut(event("ctrl", "n"), changed)).toBe("new")
  expect(readShortcut(event("ctrl maj", "T"), changed)).toBeNull()

  const refuse = (keys: string, key: string, code = "") =>
    refuseShortcut(event(keys, key, code), "new", SHORTCUTS)
  expect(refuse("ctrl", "n")).toBeNull()
  // Garder les siennes.
  expect(refuse("ctrl maj", "T")).toBeNull()
  expect(refuse("ctrl", "k")).toMatch(/sert déjà/)
  expect(refuse("ctrl", "c")).toMatch(/copier/)
  expect(refuse("ctrl", "&", "Digit1")).toMatch(/chiffre/)
  expect(refuse("", "n")).toMatch(/Ctrl/)
  expect(refuse("ctrl alt", "n")).toMatch(/Ctrl/)
})

test("les touches du shell restent au shell", () => {
  for (const key of ["b", "c", "d", "r", "t", "w", "z"])
    expect(press("ctrl", key)).toBeNull()
  expect(press("", "k", "KeyK")).toBeNull()
  expect(press("", "Tab", "Tab")).toBeNull()
  expect(press("alt", "1", "Digit1")).toBeNull()
  // AltGr+3 écrit « # » sur un clavier français.
  expect(press("ctrl alt", "#", "Digit3")).toBeNull()
})

test("Ctrl et un chiffre marchent aussi sur un clavier français", () => {
  expect(press("ctrl", "1", "Digit1")).toBe(0)
  expect(press("ctrl", "&", "Digit1")).toBe(0)
  expect(press("ctrl", "ç", "Digit9")).toBe(8)
  expect(press("ctrl", "à", "Digit0")).toBeNull()
  expect(numberShortcut(0)).toBe("Ctrl+1")
  expect(numberShortcut(9)).toBeUndefined()
})
