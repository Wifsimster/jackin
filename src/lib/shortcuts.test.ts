import { expect, test } from "vitest"
import { numberShortcut, readShortcut } from "./shortcuts"

const press = (keys: string, key: string, code = "") =>
  readShortcut({
    key,
    code,
    ctrlKey: keys.includes("ctrl"),
    shiftKey: keys.includes("maj"),
    altKey: keys.includes("alt"),
    metaKey: false,
  })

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
