import { expect, test } from "vitest"
import {
  aim,
  edges,
  type Layout,
  place,
  preview,
  rects,
  resize,
  type Side,
  single,
  spotAt,
  without,
} from "./layout"

/** Les colonnes, sans leur taille. */
const shape = (layout: Layout) =>
  layout.map(({ panes }) => panes.map(({ tab }) => tab))
const sizes = (layout: Layout) => layout.map(({ size }) => size)

/** 1 à gauche ; 2 au-dessus de 3 à droite. */
const three = place(place(single(1), 2, { target: 1, side: "right" }), 3, {
  target: 2,
  side: "bottom",
})

test("une session se place de chaque côté d'une autre", () => {
  const beside = (side: Side) => shape(place(single(1), 2, { target: 1, side }))
  expect(beside("left")).toEqual([[2], [1]])
  expect(beside("right")).toEqual([[1], [2]])
  expect(beside("top")).toEqual([[2, 1]])
  expect(beside("bottom")).toEqual([[1, 2]])
  expect(shape(three)).toEqual([[1], [2, 3]])
})

test("une session à l'écran s'y déplace sans se dédoubler", () => {
  expect(shape(place(three, 1, { target: 3, side: "right" }))).toEqual([
    [2, 3],
    [1],
  ])
  expect(shape(place(three, 1, { target: 3, side: "center" }))).toEqual([
    [3],
    [2, 1],
  ])
  expect(shape(place(three, 4, { target: 3, side: "center" }))).toEqual([
    [1],
    [2, 4],
  ])
  expect(place(three, 1, { target: 1, side: "left" })).toBe(three)
})

test("la place laissée revient aux autres", () => {
  expect(shape(without(three, 1))).toEqual([[2, 3]])
  expect(sizes(without(three, 1))).toEqual([1])
  expect(rects(without(three, 3)).get(2)).toEqual({
    left: 0.5,
    top: 0,
    width: 0.5,
    height: 1,
  })
  expect(without(single(1), 1)).toEqual([])
})

test("aller d'un côté de l'écran", () => {
  const go = (tab: number | null, side: Side, layout = three, active = 1) => {
    const spot = spotAt(layout, tab, active, side)
    return spot && shape(place(layout, tab ?? 9, spot))
  }
  expect(go(1, "right")).toEqual([[2, 3], [1]])
  expect(go(3, "left")).toEqual([[3], [1], [2]])
  // Déjà au bord, seule dans sa colonne.
  expect(go(1, "left")).toBeNull()
  expect(go(3, "right")).toEqual([[1], [2], [3]])
  expect(go(3, "top")).toEqual([[1], [3, 2]])
  expect(go(3, "bottom")).toBeNull()
  // Seule dans sa colonne, elle rejoint la voisine.
  expect(go(1, "bottom")).toEqual([[2, 3, 1]])
  // Pas encore à l'écran : la colonne de la session active.
  expect(go(null, "bottom")).toEqual([
    [1, 9],
    [2, 3],
  ])
  expect(go(null, "right", single(1))).toEqual([[1], [9]])
  for (const side of ["left", "right", "top", "bottom"] as const)
    expect(go(1, side, single(1))).toBeNull()
})

test("la souris vise un bord ou le milieu", () => {
  expect(aim(three, 0.02, 0.5)).toEqual({ target: 1, side: "left" })
  expect(aim(three, 0.25, 0.5)).toEqual({ target: 1, side: "center" })
  expect(aim(three, 0.75, 0.55)).toEqual({ target: 3, side: "top" })
  expect(aim(three, 0.98, 0.25)).toEqual({ target: 2, side: "right" })
  expect(aim([], 0.5, 0.5)).toBeNull()
  // Une nouvelle colonne prend toute la hauteur, même visée depuis une pile.
  expect(preview(three, { target: 3, side: "right" })).toEqual({
    left: 0.75,
    top: 0,
    width: 0.25,
    height: 1,
  })
})

test("une limite se tire sans faire disparaître personne", () => {
  expect(edges(three).map(({ edge }) => edge)).toEqual([
    { column: 1 },
    { column: 1, row: 1 },
  ])
  expect(sizes(resize(three, { column: 1 }, 0.3))).toEqual([0.3, 0.7])
  expect(sizes(resize(three, { column: 1 }, 0))).toEqual([0.1, 0.9])
  const low = resize(three, { column: 1, row: 1 }, 0.8)
  expect(rects(low).get(3)?.top).toBeCloseTo(0.8)
  expect(
    sizes(resize(resize(three, { column: 1 }, 0.3), { column: 1 })),
  ).toEqual([0.5, 0.5])
})
