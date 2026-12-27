import { useEffect, useEffectEvent } from "react"

/**
 * Affichés tels quels dans l'interface. Ctrl+Maj+lettre ne prend rien au shell : un terminal n'envoie
 * rien pour ces touches. Ctrl+K, si : il y efface la fin de la ligne. Modifiables dans les réglages.
 */
export const SHORTCUTS = {
  palette: "Ctrl+K",
  next: "Ctrl+Tab",
  previous: "Ctrl+Maj+Tab",
  new: "Ctrl+Maj+T",
  close: "Ctrl+Maj+W",
  sidebar: "Ctrl+Maj+B",
  search: "Ctrl+Maj+F",
  split: "Ctrl+Maj+D",
  settings: "Ctrl+,",
}
export type Shortcut = keyof typeof SHORTCUTS
export type Shortcuts = Record<Shortcut, string>

export const SHORTCUT_NAMES: Record<Shortcut, string> = {
  palette: "Aller à une session ou lancer une action",
  next: "Session ouverte suivante",
  previous: "Session ouverte précédente",
  new: "Nouvelle session",
  close: "Fermer la session affichée",
  sidebar: "Barre latérale",
  search: "Rechercher dans le terminal",
  split: "Diviser l'écran, ou ne plus le diviser",
  settings: "Réglages",
}
const NAMES = Object.keys(SHORTCUTS) as Shortcut[]

/** Déjà pris par le terminal, pour copier, coller et interrompre. */
const TERMINAL = ["Ctrl+C", "Ctrl+V", "Ctrl+Maj+C", "Ctrl+Maj+V"]

/** Nombre de sessions ouvertes joignables par leur numéro. */
const NUMBERED = 9
export const numberShortcut = (index: number) =>
  index < NUMBERED ? `Ctrl+${index + 1}` : undefined

type Keys = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey"
>

export const isModifier = (event: Pick<Keys, "key">) =>
  ["Control", "Shift", "Alt", "AltGraph", "Meta", "CapsLock"].includes(
    event.key,
  )

/** `Ctrl+Maj+T`, ou `null` si ces touches ne peuvent pas être un raccourci. */
export function pressedKeys(event: Keys): string | null {
  // AltGr se présente comme Ctrl+Alt sur les claviers français.
  if (!event.ctrlKey || event.altKey || event.metaKey || isModifier(event))
    return null
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  return `Ctrl+${event.shiftKey ? "Maj+" : ""}${key === " " ? "Espace" : key}`
}

/** Place, à partir de 0, de la session ouverte demandée par son numéro. */
function readNumber(event: Keys) {
  // La touche, pas le caractère : un clavier français demande Maj pour écrire un chiffre.
  const digit = /^Digit([1-9])$/.exec(event.code)
  return digit && !event.shiftKey ? Number(digit[1]) - 1 : null
}

/** Raccourci demandé, ou numéro d'une session ouverte à partir de 0. */
export function readShortcut(
  event: Keys,
  shortcuts: Shortcuts,
): Shortcut | number | null {
  const pressed = pressedKeys(event)
  if (!pressed) return null
  return (
    readNumber(event) ??
    NAMES.find((name) => shortcuts[name] === pressed) ??
    null
  )
}

/** Pourquoi ces touches ne conviennent pas à `name`, ou `null` si elles conviennent. */
export function refuseShortcut(
  event: Keys,
  name: Shortcut,
  shortcuts: Shortcuts,
): string | null {
  const pressed = pressedKeys(event)
  if (!pressed) return "Un raccourci commence par Ctrl, sans Alt."
  if (TERMINAL.includes(pressed))
    return `${pressed} sert à copier ou coller dans le terminal.`
  if (readNumber(event) !== null)
    return "Ctrl et un chiffre ouvrent une session selon sa place."
  const taken = NAMES.find((n) => n !== name && shortcuts[n] === pressed)
  return taken ? `${pressed} sert déjà : ${SHORTCUT_NAMES[taken]}.` : null
}

/** `isFree` dit si le clavier est disponible : une question ouverte le garde. */
export function useShortcuts(
  shortcuts: Shortcuts,
  isFree: () => boolean,
  run: (shortcut: Shortcut | number) => void,
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const shortcut = readShortcut(event, shortcuts)
    if (shortcut === null) return
    // Même refusé, un raccourci ne part pas au serveur.
    event.preventDefault()
    event.stopPropagation()
    // Une touche maintenue ne doit pas fermer toutes les sessions.
    if (!event.repeat && isFree()) run(shortcut)
  })
  useEffect(() => {
    // Phase de capture : avant le terminal, qui enverrait la touche au serveur.
    const listening = new AbortController()
    window.addEventListener("keydown", (event) => onKeyDown(event), {
      capture: true,
      signal: listening.signal,
    })
    return () => listening.abort()
  }, [])
}
