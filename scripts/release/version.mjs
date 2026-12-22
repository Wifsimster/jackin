// Écrit dans GITHUB_OUTPUT la version de ce commit : la prochaine si main a de quoi publier, sinon
// la dernière publiée. Ne modifie rien.
import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import semanticRelease from "semantic-release"
import config from "../../release.config.mjs"

// Le dépôt local sert de dépôt distant : aucun droit d'écriture n'est nécessaire pour calculer.
const result =
  process.env.GITHUB_REF === "refs/heads/main" &&
  (await semanticRelease({
    dryRun: true,
    repositoryUrl: `file://${process.cwd()}`,
    plugins: [config.plugins[0]],
  }))

const version =
  result?.nextRelease?.version ??
  execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"], { encoding: "utf8" })
    .trim()
    .slice(1)
const output = `version=${version}\npublier=${Boolean(result?.nextRelease)}\n`
console.log(output)
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output)
