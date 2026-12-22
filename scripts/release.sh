#!/usr/bin/env bash
# Fait signer l'installeur construit par la CI pour le commit courant de main, puis le publie dans
# jackin-releases, puis dans les releases de ce dépôt.
# Usage : scripts/release.sh "Notes de version"
set -euo pipefail
cd "$(dirname "$0")/.."
notes=${1:?Notes de version attendues}
version=$(node -p 'require("./package.json").version')
releases=DamienBattistella/jackin-releases
sha=$(git rev-parse HEAD)

fail() { echo "$1" >&2; exit 1; }

[ "$sha" = "$(git ls-remote origin refs/heads/main | cut -f1)" ] || fail "$sha n'est pas le dernier commit de main"
run=$(gh run list --workflow ci.yml --branch main --event push --commit "$sha" --status success \
  --limit 1 --json databaseId --jq '.[0].databaseId // empty')
[ -n "$run" ] || fail "Aucune CI réussie pour $sha"

request="$version-$(date +%s)"
gh workflow run signature.yml --ref main -f run="$run" -f demande="$request"
signing=
for _ in {1..30}; do
  # GitHub met quelques secondes à créer l'exécution.
  sleep 2
  signing=$(gh run list --workflow signature.yml --limit 20 --json databaseId,displayTitle \
    --jq ".[] | select(.displayTitle == \"Signature $request\") | .databaseId")
  [ -z "$signing" ] || break
done
[ -n "$signing" ] || fail "La signature n'a pas démarré"
gh run watch "$signing" --exit-status > /dev/null || fail "La signature a échoué : gh run view $signing --log-failed"

work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
gh run download "$signing" --name installeur-signe --dir "$work"
installer="JackIn_${version}_x64-setup.exe"
[ -f "$work/$installer" ] && [ -f "$work/$installer.sig" ] || fail "$installer signé absent"

VERSION=$version NOTES=$notes SIGNATURE=$(cat "$work/$installer.sig") \
URL="https://github.com/$releases/releases/download/v$version/$installer" \
node -e '
const { VERSION: version, NOTES: notes, SIGNATURE: signature, URL: url } = process.env
console.log(JSON.stringify({ version, notes, pub_date: new Date().toISOString(),
  platforms: { "windows-x86_64": { signature, url } } }, null, 2))' > "$work/latest.json"

gh release create "v$version" --repo "$releases" --title "JackIn $version" --notes "$notes" \
  "$work/$installer" "$work/latest.json"
git tag "v$version" && git push origin "v$version"

# Copie pour ceux qui consultent le dépôt du code. Sans latest.json : privé, il ne peut pas servir
# les mises à jour, que l'application lit dans jackin-releases.
gh release create "v$version" --verify-tag --title "JackIn $version" --notes "$notes" "$work/$installer"
