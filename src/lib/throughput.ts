let peak = 0
let windowStart = 0
let windowBytes = 0

/** Compte ce qui a réellement été traité par le terminal, par tranches d'au moins 250 ms. */
export function countDisplayed(bytes: number) {
  const now = performance.now()
  // Une pause invalide la mesure en cours.
  if (now - windowStart > 1000) {
    windowStart = now
    windowBytes = 0
    return
  }
  windowBytes += bytes
  const elapsed = now - windowStart
  if (elapsed < 250) return
  peak = Math.max(peak, (windowBytes / elapsed) * 1000)
  windowStart = now
  windowBytes = 0
}

export const peakThroughput = () => peak
