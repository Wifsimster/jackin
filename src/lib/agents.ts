import { useEffect, useState } from "react"
import { type AgentAccess, setAgents } from "@/lib/backend"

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
