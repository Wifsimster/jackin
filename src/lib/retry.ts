import type { Tab } from "@/components/status"

/** En secondes : une coupure brève passe inaperçue, une longue ne harcèle pas le serveur. */
const DELAYS = [1, 2, 5, 10, 20, 30, 60]
/** Une heure environ. Un PC en veille ne compte pas : ses minuteries s'arrêtent aussi. */
const MAX = 65
/** Coupée plus tôt, la session n'a pas vraiment repris : les délais continuent de s'allonger. */
const STABLE = 30_000

/** Ce qui change dans un onglet dont la connexion vient d'être coupée. */
export function afterLoss(tab: Tab, now: number): Partial<Tab> {
  const lasted = tab.connectedAt !== null && now - tab.connectedAt > STABLE
  return planRetry({ ...tab, retries: lasted ? 0 : tab.retries }, now)
}

export function planRetry({ retries, opened }: Tab, now: number): Partial<Tab> {
  const delay = DELAYS[Math.min(retries, DELAYS.length - 1)] ?? 0
  return {
    status: "ended",
    prompt: null,
    message: opened ? "Connexion coupée" : "Connexion impossible",
    connectedAt: null,
    retries,
    retryAt: retries < MAX ? now + delay * 1000 : null,
  }
}
