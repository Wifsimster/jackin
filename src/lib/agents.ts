import { useEffect, useState } from "react"
import {
  type AgentAccess,
  type AgentOrder,
  answerPrompt,
  onAgentOrder,
  onAgentWithdrawn,
  setAgents,
} from "@/lib/backend"

export type Agents = {
  /** `null` tant que l'accès n'est pas ouvert. */
  access: AgentAccess | null
  /** Pourquoi l'accès n'a pas pu s'ouvrir. */
  error: string | null
  /** Change le jeton : les agents déjà réglés n'entrent plus. */
  renew: () => void
}

const without = (orders: AgentOrder[], id: number) =>
  orders.filter((order) => order.id !== id)

/** Ouvre l'accès des agents selon le réglage, et tient la file de leurs commandes à approuver. */
export function useAgents(enabled: boolean, onFail: (reason: unknown) => void) {
  const [access, setAccess] = useState<AgentAccess | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [orders, setOrders] = useState<AgentOrder[]>([])

  useEffect(() => {
    const listening = [
      onAgentOrder((order) => setOrders((all) => [...all, order])),
      onAgentWithdrawn((id) => setOrders((all) => without(all, id))),
    ]
    return () => {
      for (const listener of listening) void listener.then((stop) => stop())
    }
  }, [])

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

  const answer = (id: number, accepted: boolean) => {
    void answerPrompt(id, accepted ? [] : null)
    setOrders((all) => without(all, id))
  }
  const agents: Agents = { access, error, renew: () => void apply(true) }
  return { agents, orders, answer }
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
