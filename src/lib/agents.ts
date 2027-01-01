import { useEffect, useState } from "react"
import { type AgentAccess, type AgentAction, setAgents } from "@/lib/backend"

export type Agents = {
  /** `null` tant que l'accès n'est pas ouvert. */
  access: AgentAccess | null
  /** Pourquoi l'accès n'a pas pu s'ouvrir. */
  error: string | null
  /** Change le jeton : les agents déjà réglés n'entrent plus. */
  renew: () => void
}

/** Ouvre l'accès des agents selon le réglage. */
export function useAgents(
  enabled: boolean,
  onFail: (reason: unknown) => void,
): Agents {
  const [access, setAccess] = useState<AgentAccess | null>(null)
  const [error, setError] = useState<string | null>(null)

  const apply = async (renew: boolean, isCurrent = () => true) => {
    try {
      const opened = await setAgents(enabled, renew)
      if (!isCurrent()) return
      setAccess(opened)
      setError(null)
    } catch (reason) {
      if (!isCurrent()) return
      setAccess(null)
      setError(String(reason))
      onFail(reason)
    }
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: seulement quand le réglage change
  useEffect(() => {
    let current = true
    void apply(false, () => current)
    return () => {
      current = false
    }
  }, [enabled])

  return { access, error, renew: () => void apply(true) }
}

/** Ce que fait chaque outil, dans l'historique. */
export const TOOLS: Record<string, string> = {
  list_servers: "Liste des serveurs",
  read_terminal: "Lecture du terminal",
  server_status: "Mesure du serveur",
  run_command: "Commande",
}

const seconds = new Intl.NumberFormat("fr", { maximumFractionDigits: 1 })
/** Plus que la plus longue commande permise. */
const LONGEST = 11 * 60 * 1000

export function actionEnd({ at, end }: AgentAction, now: number) {
  if (!end)
    return {
      text: now - at < LONGEST ? "En cours" : "Fin inconnue",
      failed: false,
    }
  const time = `${seconds.format((end.at - at) / 1000)} s`
  if (end.error) return { text: `Échec en ${time}`, failed: true }
  if (end.stopped) return { text: `Arrêtée après ${time}`, failed: true }
  if (end.status) return { text: `Code ${end.status} en ${time}`, failed: true }
  return { text: `Réussie en ${time}`, failed: false }
}

/** Un caractère invisible, ou qui change l'ordre du texte, ne doit pas déguiser une commande. */
export const revealHidden = (text: string) =>
  text.replace(
    /(?![\n\t])[\p{Cc}\p{Cf}]/gu,
    (c) =>
      `⟨U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}⟩`,
  )

/** À coller dans un terminal, pour Claude Code. */
export const claudeCommand = ({ url, token }: AgentAccess) =>
  `claude mcp add --scope user --transport http jackin ${url} --header "Authorization: Bearer ${token}"`

/** Forme que lisent la plupart des autres agents. */
export const agentConfig = ({ url, token }: AgentAccess) =>
  JSON.stringify(
    {
      mcpServers: {
        jackin: {
          type: "http",
          url,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  )
