import type { Prompt, SavedSession } from "@/lib/backend"

export type Tab = {
  id: number
  /** Augmente à chaque reconnexion : le terminal reste, seule la session change. */
  attempt: number
  /** Un shell s'est déjà ouvert : son affichage doit survivre à un échec. */
  opened: boolean
  session: SavedSession
  /** `idle` : retrouvé au lancement, déjà terminé la dernière fois. */
  status: "idle" | "connecting" | "connected" | "ended" | "failed"
  message?: string
  prompt: Prompt | null
  /** Dernière connexion réussie, en millisecondes. */
  connectedAt: number | null
  /** Reconnexions automatiques depuis la dernière session stable. */
  retries: number
  /** Heure du prochain essai, `null` si rien n'est prévu. */
  retryAt: number | null
}

export const newTab = (
  id: number,
  session: SavedSession,
  status: Tab["status"],
): Tab => ({
  id,
  attempt: 0,
  opened: false,
  session,
  status,
  prompt: null,
  connectedAt: null,
  retries: 0,
  retryAt: null,
})

/** Connectée, ou en train d'essayer : à reconnecter au prochain lancement. */
export const isLive = ({ status, retryAt }: Tab) =>
  status === "connecting" || status === "connected" || retryAt !== null

const LABELS = {
  idle: "Non connectée",
  connecting: "Connexion…",
  connected: "Connectée",
  ended: "Terminée",
  failed: "Échec",
}

const COLORS = {
  idle: "border border-muted-foreground",
  connecting: "bg-warning animate-pulse",
  connected: "bg-primary",
  ended: "bg-muted-foreground",
  failed: "bg-destructive",
}

export function StatusDot({ tab }: { tab: Tab }) {
  const label = tab.prompt ? "Réponse attendue" : LABELS[tab.status]
  return (
    <span
      aria-label={label}
      className={`size-2 shrink-0 rounded-full ${COLORS[tab.status]}`}
      role="img"
      title={label}
    />
  )
}
