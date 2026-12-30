import type { ITerminalOptions } from "@xterm/xterm"
import { SHORTCUTS, type Shortcuts } from "@/lib/shortcuts"
import { THEMES, type ThemeName } from "@/lib/themes"
import { useStored } from "@/lib/use-stored"

export type Settings = {
  theme: ThemeName
  /** Vide : celle de JackIn. */
  font: string
  fontSize: number
  cursorBlink: boolean
  /** Lignes gardées au-dessus de l'écran. */
  scrollback: number
  copyOnSelect: boolean
  reconnect: boolean
  restoreTabs: boolean
  /** Laisse des agents se servir des sessions ouvertes. */
  agents: boolean
  shortcuts: Shortcuts
}

export const FONT_SIZES = { min: 8, max: 32 }

const defaults: Settings = {
  theme: "jackin",
  font: "",
  fontSize: 14,
  cursorBlink: true,
  scrollback: 10_000,
  copyOnSelect: true,
  reconnect: true,
  restoreTabs: true,
  agents: false,
  shortcuts: SHORTCUTS,
}

/** Ne sont retenus que les réglages changés : les autres suivent les valeurs de JackIn. */
export function useSettings() {
  const [changed, setChanged] = useStored<Partial<Settings>>(
    "jackin.settings",
    {},
  )
  const settings: Settings = {
    ...defaults,
    ...changed,
    shortcuts: { ...SHORTCUTS, ...changed.shortcuts },
  }
  const change = (part: Partial<Settings>) =>
    setChanged((all) => ({ ...all, ...part }))
  return [settings, change, () => setChanged({})] as const
}

/** Une police absente du PC laisse la place à celle de JackIn. */
export const fontFamily = ({ font }: Pick<Settings, "font">) =>
  [font.replace(/["\\]/g, "").trim(), "JetBrains Mono Variable", "Consolas"]
    .filter(Boolean)
    .map((name) => `"${name}"`)
    .concat("monospace")
    .join(", ")

export const themeOf = ({ theme }: Settings) =>
  (THEMES[theme] ?? THEMES.jackin).colors

export const terminalOptions = (settings: Settings) =>
  ({
    cursorBlink: settings.cursorBlink,
    fontFamily: fontFamily(settings),
    fontSize: settings.fontSize,
    scrollback: settings.scrollback,
    theme: {
      scrollbarSliderBackground: "#f5f5f533",
      scrollbarSliderHoverBackground: "#f5f5f559",
      scrollbarSliderActiveBackground: "#f5f5f573",
      ...themeOf(settings),
    },
  }) satisfies ITerminalOptions
