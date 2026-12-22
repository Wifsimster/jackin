import { expect, test } from "vitest"
import type { Reading } from "./backend"
import {
  curve,
  duration,
  HISTORY,
  level,
  percent,
  rate,
  remember,
  size,
} from "./monitor"

/** Intl sépare parfois par une espace insécable. */
const plain = (text: string) => text.replace(/\s/g, " ")

test("tailles et débits", () => {
  expect(plain(size(0))).toBe("0 o")
  expect(plain(size(15.6 * 1024 ** 3))).toBe("15,6 Go")
  expect(plain(size(1003 * 1024 ** 2))).toBe("0,979 Go")
  expect(plain(size(468 * 1024 ** 3))).toBe("468 Go")
  expect(plain(size(2 ** 60))).toBe("1 024 Po")
  expect(plain(rate(0))).toBe("0 o/s")
  expect(plain(rate(1_234_567))).toBe("1,23 Mo/s")
  expect(plain(rate(999_900))).toBe("1 Mo/s")
})

test("durées", () => {
  expect(duration(59)).toBe("0 min")
  expect(duration(3_600 * 4 + 60 * 12)).toBe("4 h 12 min")
  expect(duration(86_400 * 12 + 3_600 * 4 + 5)).toBe("12 j 4 h")
})

test("seuils", () => {
  expect([0.79, 0.8, 0.9].map(level)).toEqual(["normal", "warning", "critical"])
  expect(plain(percent(0.375))).toBe("38 %")
})

test("le graphe garde deux minutes et repart après une pause", () => {
  const at = (uptime: number) => ({ uptime }) as Reading
  let past: Reading[] = []
  for (let i = 0; i < HISTORY + 5; i++) past = remember(past, at(i * 2))
  expect(past).toHaveLength(HISTORY)
  expect(past.at(-1)).toEqual(at((HISTORY + 4) * 2))
  expect(remember(past, at(1_000))).toEqual([at(1_000)])
  // Serveur redémarré.
  expect(remember([at(1_000)], at(3))).toEqual([at(3)])
})

test("la courbe finit à droite et reste dans son cadre", () => {
  const box = { width: 59, height: 12 }
  expect(curve([0, 1], box)).toEqual([
    { x: 58, y: 11 },
    { x: 59, y: 1 },
  ])
  expect(curve(Array(HISTORY).fill(0), box)[0]?.x).toBe(0)
  expect(curve([], box)).toEqual([])
})
