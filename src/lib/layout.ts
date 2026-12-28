/** Sessions affichées ensemble : des colonnes, qui en empilent chacune une ou plusieurs. */
export type Layout = Column[]
/** `size` : part de l'écran pour une colonne, de sa colonne pour une session. Leur somme fait 1. */
type Column = { size: number; panes: Pane[] }
type Pane = { size: number; tab: number }

export type Side = "left" | "right" | "top" | "bottom"
/** Où arrive une session : d'un côté de `target`, ou à sa place. */
export type Spot = { target: number; side: Side | "center" }
/** En parts de l'écran, de 0 à 1. */
export type Rect = { left: number; top: number; width: number; height: number }
/** Une limite : avant cette colonne ou, dans une colonne, avant cette session. */
export type Edge = { column: number; row?: number }

export const single = (tab: number): Layout => [
  { size: 1, panes: [{ size: 1, tab }] },
]

/** De haut en bas, puis de gauche à droite. */
export const tabsOf = (layout: Layout) =>
  layout.flatMap(({ panes }) => panes.map(({ tab }) => tab))

const columnOf = (layout: Layout, tab: number) =>
  layout.findIndex(({ panes }) => panes.some((pane) => pane.tab === tab))

/** Ramène la somme des parts à 1. */
const fill = <T extends { size: number }>(items: T[]) => {
  const total = items.reduce((sum, { size }) => sum + size, 0)
  return items.map((item) => ({ ...item, size: item.size / total }))
}

/** Partage en deux la place de l'élément `index` avec un nouveau venu. */
const share = <T extends { size: number }>(
  items: T[],
  index: number,
  after: boolean,
  added: (size: number) => T,
) =>
  items.flatMap((item, i) => {
    if (i !== index) return [item]
    const size = item.size / 2
    const kept = { ...item, size }
    return after ? [kept, added(size)] : [added(size), kept]
  })

/** Les autres se partagent la place laissée. */
export const without = (layout: Layout, tab: number): Layout =>
  fill(
    layout
      .map((column) => ({
        ...column,
        panes: column.panes.filter((pane) => pane.tab !== tab),
      }))
      .filter(({ panes }) => panes.length > 0),
  ).map((column) => ({ ...column, panes: fill(column.panes) }))

/** Une session déjà à l'écran s'y déplace ; à la place d'une autre, elles s'échangent. */
export function place(
  layout: Layout,
  tab: number,
  { target, side }: Spot,
): Layout {
  if (tab === target) return layout
  if (side === "center") {
    const swap = (id: number) =>
      id === target ? tab : id === tab ? target : id
    return layout.map((column) => ({
      ...column,
      panes: column.panes.map((pane) => ({ ...pane, tab: swap(pane.tab) })),
    }))
  }
  const rest = without(layout, tab)
  const index = columnOf(rest, target)
  if (side === "left" || side === "right")
    return share(rest, index, side === "right", (size) => ({
      size,
      panes: [{ size: 1, tab }],
    }))
  return rest.map((column, i) => {
    if (i !== index) return column
    const row = column.panes.findIndex((pane) => pane.tab === target)
    const panes = share(column.panes, row, side === "bottom", (size) => ({
      size,
      tab,
    }))
    return { ...column, panes }
  })
}

/**
 * Où mettre une session pour qu'elle soit de ce côté de l'écran, `null` si elle y est déjà. En haut
 * et en bas, elle reste dans sa colonne ou rejoint celle de `active`, sinon la colonne voisine.
 * Sans `tab`, la session n'est pas encore ouverte.
 */
export function spotAt(
  layout: Layout,
  tab: number | null,
  active: number,
  side: Side,
): Spot | null {
  const others = (column?: Column) =>
    column?.panes.map((pane) => pane.tab).filter((id) => id !== tab) ?? []
  if (side === "left" || side === "right") {
    const [target] = others(layout.at(side === "left" ? 0 : -1))
    return target === undefined ? null : { target, side }
  }
  const own = tab === null ? -1 : columnOf(layout, tab)
  const index = [own, columnOf(layout, active), own - 1, own + 1].find(
    (i) => i >= 0 && others(layout[i]).length > 0,
  )
  if (index === undefined) return null
  const end = side === "top" ? 0 : -1
  if (tab !== null && layout[index]?.panes.at(end)?.tab === tab) return null
  const target = others(layout[index]).at(end)
  return target === undefined ? null : { target, side }
}

/** Place de chaque session. */
export function rects(layout: Layout) {
  const all = new Map<number, Rect>()
  let left = 0
  for (const { size: width, panes } of layout) {
    let top = 0
    for (const { size: height, tab } of panes) {
      all.set(tab, { left, top, width, height })
      top += height
    }
    left += width
  }
  return all
}

/** Près d'un bord, on se met à côté ; au milieu, à la place. */
const BORDER = 0.25

/** Ce que vise la souris, à cet endroit de l'écran. */
export function aim(layout: Layout, x: number, y: number): Spot | null {
  for (const [target, { left, top, width, height }] of rects(layout)) {
    const across = (x - left) / width
    const down = (y - top) / height
    if (across < 0 || across > 1 || down < 0 || down > 1) continue
    const distances: [Side, number][] = [
      ["left", across],
      ["right", 1 - across],
      ["top", down],
      ["bottom", 1 - down],
    ]
    const [side, distance] = distances.reduce((a, b) => (b[1] < a[1] ? b : a))
    return { target, side: distance < BORDER ? side : "center" }
  }
  return null
}

/** La place que prendrait une session lâchée là. */
export function preview(layout: Layout, { target, side }: Spot): Rect | null {
  const rect = rects(layout).get(target)
  if (!rect || side === "center") return rect ?? null
  const { left, top, width, height } = rect
  // Une nouvelle colonne prend toute la hauteur.
  if (side === "left") return { left, top: 0, width: width / 2, height: 1 }
  if (side === "right")
    return { left: left + width / 2, top: 0, width: width / 2, height: 1 }
  if (side === "top") return { left, top, width, height: height / 2 }
  return { left, top: top + height / 2, width, height: height / 2 }
}

/** Les limites qui se tirent, avec leur position : sur l'écran, ou dans leur colonne. */
export function edges(layout: Layout) {
  const all: { edge: Edge; at: number; left: number; width: number }[] = []
  let left = 0
  for (const [column, { size: width, panes }] of layout.entries()) {
    if (column > 0) all.push({ edge: { column }, at: left, left, width })
    let top = 0
    for (const [row, { size }] of panes.entries()) {
      if (row > 0) all.push({ edge: { column, row }, at: top, left, width })
      top += size
    }
    left += width
  }
  return all
}

/** Une session ne se réduit pas jusqu'à disparaître. */
const SMALLEST = 0.1

/** Sans `at`, les deux voisins de la limite prennent la même place. */
const slide = <T extends { size: number }>(
  items: T[],
  index: number,
  at?: number,
) => {
  const start = items.slice(0, index - 1).reduce((sum, i) => sum + i.size, 0)
  const both = (items[index - 1]?.size ?? 0) + (items[index]?.size ?? 0)
  const least = Math.min(SMALLEST, both / 2)
  const first =
    at === undefined
      ? both / 2
      : Math.min(both - least, Math.max(least, at - start))
  return items.map((item, i) => {
    if (i === index - 1) return { ...item, size: first }
    return i === index ? { ...item, size: both - first } : item
  })
}

export const resize = (
  layout: Layout,
  { column, row }: Edge,
  at?: number,
): Layout =>
  row === undefined
    ? slide(layout, column, at)
    : layout.map((each, i) =>
        i === column ? { ...each, panes: slide(each.panes, row, at) } : each,
      )
