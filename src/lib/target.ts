export type Address = { host: string; port?: number; user?: string }

/** Accepte `hôte`, `user@hôte`, `user@hôte:2222`, `ssh://…` et `[::1]:2222`. */
export function parseAddress(text: string): Address | null {
  let rest = text.trim().replace(/^ssh:\/\//i, "")
  let user: string | undefined
  const at = rest.lastIndexOf("@")
  if (at > 0) {
    user = rest.slice(0, at)
    rest = rest.slice(at + 1)
  }
  rest = rest.replace(/\/$/, "")
  const match =
    /^\[([^\]]+)\](?::(\d+))?$/.exec(rest) ?? /^([^:]+)(?::(\d+))?$/.exec(rest)
  // Une IPv6 sans crochets ne peut pas porter de port.
  const host = match?.[1] ?? (/^[0-9a-f:.]+$/i.test(rest) ? rest : "")
  if (!host || /\s/.test(host)) return null
  const port = match?.[2] ? Number(match[2]) : undefined
  if (port !== undefined && !validPort(port)) return null
  return { host, port, user }
}

export const validPort = (port: number) =>
  Number.isInteger(port) && port >= 1 && port <= 65535
