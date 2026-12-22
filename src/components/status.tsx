import type { Prompt, SavedSession } from "@/lib/backend"

export type Tab = {
  id: number
  /** Augmente à chaque reconnexion : le terminal reste, seule la session change. */
  attempt: number
  /** Un shell s'est déjà ouvert : son affichage doit survivre à un échec. */
  opened: boolean
  session: SavedSession
  status: "connecting" | "connected" | "ended" | "failed"
  message?: string
  prompt: Prompt | null
}

const LABELS = {
  connecting: "Connexion…",
  connected: "Connectée",
  ended: "Terminée",
  failed: "Échec",
}

const COLORS = {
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
