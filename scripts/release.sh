#!/usr/bin/env bash
# Publie l'installeur construit par la CI pour le commit courant de main dans jackin-releases.
# Usage : scripts/release.sh "Notes de version"
set -euo pipefail
cd "$(dirname "$0")/.."
notes=${1:?Notes de version attendues}
version=$(node -p 'require("./package.json").version')
releases=DamienBattistella/jackin-releases
sha=$(git rev-parse HEAD)

run=$(gh run list --workflow ci.yml --commit "$sha" --status success --limit 1 --json databaseId --jq '.[0].databaseId // empty')
[ -n "$run" ] || { echo "Aucune CI réussie pour $sha" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
gh run download "$run" --name installeur --dir "$work"
installer="JackIn_${version}_x64-setup.exe"
[ -f "$work/$installer" ] && [ -f "$work/$installer.sig" ] || { echo "$installer signé absent de la CI" >&2; exit 1; }

VERSION=$version NOTES=$notes SIGNATURE=$(cat "$work/$installer.sig") \
URL="https://github.com/$releases/releases/download/v$version/$installer" \
node -e '
const { VERSION: version, NOTES: notes, SIGNATURE: signature, URL: url } = process.env
console.log(JSON.stringify({ version, notes, pub_date: new Date().toISOString(),
  platforms: { "windows-x86_64": { signature, url } } }, null, 2))' > "$work/latest.json"

gh release create "v$version" --repo "$releases" --title "JackIn $version" --notes "$notes" \
  "$work/$installer" "$work/latest.json"
git tag "v$version" && git push origin "v$version"
