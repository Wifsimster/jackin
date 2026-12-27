import { useEffect, useEffectEvent } from "react"

/**
 * Affichés tels quels dans l'interface. Ctrl+Maj+lettre ne prend rien au shell : un terminal n'envoie
 * rien pour ces touches. Ctrl+K, si : il y efface la fin de la ligne.
 */
export const SHORTCUTS = {
  palette: "Ctrl+K",
  next: "Ctrl+Tab",
  previous: "Ctrl+Maj+Tab",
  new: "Ctrl+Maj+T",
  close: "Ctrl+Maj+W",
  sidebar: "Ctrl+Maj+B",
  search: "Ctrl+Maj+F",
}
export type Shortcut = keyof typeof SHORTCUTS

/** Nombre de sessions ouvertes joignables par leur numéro. */
const NUMBERED = 9
export const numberShortcut = (index: number) =>
  index < NUMBERED ? `Ctrl+${index + 1}` : undefined

type Keys = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey"
>

/** Raccourci demandé, ou numéro d'une session ouverte à partir de 0. */
export function readShortcut(event: Keys): Shortcut | number | null {
  // AltGr se présente comme Ctrl+Alt sur les claviers français.
  if (!event.ctrlKey || event.altKey || event.metaKey) return null
  // La touche, pas le caractère : un clavier français demande Maj pour écrire un chiffre.
  const digit = /^Digit([1-9])$/.exec(event.code)
  if (digit && !event.shiftKey) return Number(digit[1]) - 1
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  const pressed = `Ctrl+${event.shiftKey ? "Maj+" : ""}${key}`
  const names = Object.keys(SHORTCUTS) as Shortcut[]
  return names.find((name) => SHORTCUTS[name] === pressed) ?? null
}

/** `isFree` dit si le clavier est disponible : une question ouverte le garde. */
export function useShortcuts(
  isFree: () => boolean,
  run: (shortcut: Shortcut | number) => void,
) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const shortcut = readShortcut(event)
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
