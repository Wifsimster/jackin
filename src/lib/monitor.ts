import type { Reading } from "@/lib/backend"

/** Deux minutes, à une mesure toutes les deux secondes. */
export const HISTORY = 60

/** Après une pause, le graphe repart de zéro : son axe du temps serait faux. */
export function remember(past: Reading[], reading: Reading) {
  const last = past.at(-1)
  const continuous = last && Math.abs(reading.uptime - last.uptime) < 10
  return [...(continuous ? past.slice(1 - HISTORY) : []), reading]
}

export type Level = "normal" | "warning" | "critical"

/** `share` de 0 à 1. */
export const level = (share: number): Level =>
  share >= 0.9 ? "critical" : share >= 0.8 ? "warning" : "normal"

const precise = new Intl.NumberFormat("fr", { maximumSignificantDigits: 3 })
const whole = new Intl.NumberFormat("fr", { maximumFractionDigits: 0 })
const decimal = new Intl.NumberFormat("fr", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function scale(value: number, step: number, units: string[]) {
  let index = 0
  // 999,5 s'afficherait 1000 : passer à l'unité suivante avant.
  while (value >= Math.min(step, 999.5) && index < units.length - 1) {
    value /= step
    index++
  }
  return `${(value < 100 ? precise : whole).format(value)} ${units[index]}`
}

/** Comme `free -h` et `df -h`, par pas de 1024. */
export const size = (bytes: number) =>
  scale(bytes, 1024, ["o", "Ko", "Mo", "Go", "To", "Po"])

export const rate = (bytesPerSecond: number) =>
  `${scale(Math.round(bytesPerSecond), 1000, ["o", "Ko", "Mo", "Go"])}/s`

export const percent = (share: number) => `${whole.format(share * 100)} %`

export const load = (values: number[]) =>
  values.map((value) => decimal.format(value)).join("  ")

export function duration(seconds: number) {
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days) return `${days} j ${hours % 24} h`
  if (hours) return `${hours} h ${minutes % 60} min`
  return `${minutes} min`
}

/** Points d'une courbe de 0 à 1, la mesure la plus récente à droite. */
export function curve(
  shares: number[],
  { width, height }: { width: number; height: number },
) {
  // Le trait fait 1,5 px : garder sa demi-épaisseur dans le cadre.
  const inset = 1
  const step = width / (HISTORY - 1)
  return shares.map((share, index) => ({
    x: width - (shares.length - 1 - index) * step,
    y: inset + (1 - share) * (height - 2 * inset),
  }))
}
