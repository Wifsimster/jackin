import type { Hop, KeyInfo, SavedSession } from "@/lib/backend"

/** Windows ne distingue ni la casse ni le sens des barres. */
const normalized = (path: string) => path.replaceAll("\\", "/").toLowerCase()

/** Sessions qui s'ouvrent avec cette clé, bastions compris. */
export function usedBy(path: string, sessions: SavedSession[]) {
  const uses = ({ auth }: Hop) =>
    auth.kind === "key" && normalized(auth.path) === normalized(path)
  return sessions.filter((session) => [session, ...session.jumps].some(uses))
}

/** Premier nom libre : `id_ed25519`, puis `id_ed25519_2`… */
export function freeName(base: string, keys: KeyInfo[]) {
  const taken = new Set(keys.map((key) => key.name.toLowerCase()))
  let name = base
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}_${n}`
  return name
}

/** Nom sans accent ni espace, tel qu'OpenSSH l'accepte partout. */
export const nameFromFile = (file: string) =>
  file
    .replace(/\.(ppk|pem|key|openssh)$/i, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^A-Za-z0-9._@-]+/g, "_")
    .replace(/^[._-]+|[._]+$/g, "") || "cle"
