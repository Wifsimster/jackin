// Étape de semantic-release : publie l'installeur signé dans jackin-releases, où les applications
// installées cherchent leurs mises à jour.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"

const REPO = "DamienBattistella/jackin-releases"
const installerOf = (version) => `JackIn_${version}_x64-setup.exe`

// Sans shell : les notes viennent des commits et peuvent contenir n'importe quel caractère.
const gh = (env, ...args) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    env: { ...env, GH_TOKEN: env.RELEASES_TOKEN },
  }).trim()

/** Avant de poser le tag : un jeton absent ou expiré ne doit pas laisser une version à moitié publiée. */
export function verifyConditions(_, { env }) {
  if (!env.RELEASES_TOKEN) throw new Error("Secret RELEASES_TOKEN absent")
  if (gh(env, "api", `repos/${REPO}`, "--jq", ".permissions.push") !== "true")
    throw new Error(`RELEASES_TOKEN ne peut pas écrire dans ${REPO}`)
}

export function verifyRelease(_, { nextRelease: { version } }) {
  const installer = `installeur/${installerOf(version)}`
  for (const file of [installer, `${installer}.sig`])
    if (!existsSync(file)) throw new Error(`${file} absent`)
}

export function publish(_, { env, nextRelease: { version, gitTag, notes } }) {
  const installer = installerOf(version)
  const latest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      "windows-x86_64": {
        signature: readFileSync(`installeur/${installer}.sig`, "utf8"),
        url: `https://github.com/${REPO}/releases/download/${gitTag}/${installer}`,
      },
    },
  }
  writeFileSync("installeur/latest.json", JSON.stringify(latest, null, 2))
  const url = gh(
    env,
    ...["release", "create", gitTag, "--repo", REPO, "--title", `JackIn ${version}`],
    ...["--notes", notes, `installeur/${installer}`, "installeur/latest.json"],
  )
  return { name: "jackin-releases", url }
}
