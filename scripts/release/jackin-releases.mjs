// Étape de semantic-release : publie les installeurs signés dans jackin-releases, où les applications
// installées cherchent leurs mises à jour. Une clé de déploiement limitée à ce dépôt y pousse les
// fichiers sur une branche provisoire ; jackin-releases.yml, poussé avec eux, y crée la release.
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const REPO = "DamienBattistella/jackin-releases"
const REMOTE = `git@github.com:${REPO}.git`
// Clé publique de GitHub : https://api.github.com/meta
const HOST =
  "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl\n"
const filesOf = (version) => ({
  nsis: `JackIn_${version}_x64-setup.exe`,
  msi: `JackIn_${version}_x64.msi`,
  portable: `JackIn_${version}_x64-portable.exe`,
})

/** Dépôt git vide et provisoire, qui s'identifie avec la clé de déploiement. */
function repository(env) {
  const dir = mkdtempSync(join(tmpdir(), "jackin-releases-"))
  const [key, hosts, work] = ["key", "hosts", "work"].map((name) => join(dir, name))
  writeFileSync(key, `${env.RELEASES_DEPLOY_KEY.trim()}\n`, { mode: 0o600 })
  writeFileSync(hosts, HOST)
  mkdirSync(work)
  const ssh = `ssh -i ${key} -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=${hosts}`
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=JackIn", "-c", "user.email=noreply@github.com", ...args], {
      cwd: work,
      env: { ...env, GIT_SSH_COMMAND: ssh },
    })
  git("init", "--quiet")
  return { git, work }
}

/** Avant de poser le tag : une clé absente ou refusée ne doit pas laisser une version à moitié publiée. */
export function verifyConditions(_, { env }) {
  if (!env.RELEASES_DEPLOY_KEY) throw new Error("Secret RELEASES_DEPLOY_KEY absent")
  const { git } = repository(env)
  git("commit", "--quiet", "--allow-empty", "--message", "Essai")
  git("push", "--quiet", "--dry-run", REMOTE, "HEAD:refs/heads/essai")
}

export function verifyRelease(_, { nextRelease: { version } }) {
  const { nsis, msi, portable } = filesOf(version)
  for (const file of [nsis, `${nsis}.sig`, msi, `${msi}.sig`, portable])
    if (!existsSync(`installeur/${file}`)) throw new Error(`installeur/${file} absent`)
}

export async function publish(_, { env, nextRelease: { version, gitTag, notes } }) {
  const files = filesOf(version)
  const update = (file) => ({
    signature: readFileSync(`installeur/${file}.sig`, "utf8"),
    url: `https://github.com/${REPO}/releases/download/${gitTag}/${file}`,
  })
  const latest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      // Une application installée par le MSI cherche d'abord la première, les autres la seconde.
      "windows-x86_64-msi": update(files.msi),
      "windows-x86_64": update(files.nsis),
    },
  }
  const { git, work } = repository(env)
  mkdirSync(join(work, ".github/workflows"), { recursive: true })
  copyFileSync(
    new URL("jackin-releases.yml", import.meta.url),
    join(work, ".github/workflows/publication.yml"),
  )
  for (const file of Object.values(files)) copyFileSync(`installeur/${file}`, join(work, file))
  writeFileSync(join(work, "latest.json"), JSON.stringify(latest, null, 2))
  writeFileSync(join(work, "notes.md"), notes)
  git("add", "--all")
  git("commit", "--quiet", "--message", `JackIn ${version}`)
  git("push", "--quiet", "--force", REMOTE, `HEAD:refs/heads/publication/${gitTag}`)

  const url = `https://github.com/${REPO}/releases/tag/${gitTag}`
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(5000)
    if ((await fetch(url)).ok) return { name: "jackin-releases", url }
  }
  throw new Error(`Release absente après 5 minutes : https://github.com/${REPO}/actions`)
}
