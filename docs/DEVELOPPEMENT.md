# Développer JackIn

Console SSH pour Windows : Rust (Tauri 2, russh), React, coss ui, xterm.js.

- [Plan et décisions](PLAN.md)
- Installeurs : [jackin-releases](https://github.com/DamienBattistella/jackin-releases/releases/latest), public, et en copie dans les releases de ce dépôt

## Organisation

| Dossier | Rôle |
|---|---|
| `crates/jackin-core` | SSH, authentification, clés, tunnels, liens, moniteur du serveur. Sans interface, testable partout |
| `crates/jackin-store` | Sessions enregistrées, import MobaXterm |
| `src-tauri` | Fenêtre, commandes, mises à jour |
| `src` | Interface React |
| `e2e` | Tests de l'interface dans un navigateur, backend simulé |

## Commandes

Sous Windows : Node 24, Rust stable et les Build Tools C++ de Visual Studio, puis `npm install` et `npm run tauri dev`.

| Commande | Effet |
|---|---|
| `npm run check` | Format, lint et types |
| `npm test`, `npm run e2e` | Tests de l'interface |
| `node scripts/icons.mjs` | Régénère les icônes depuis `src-tauri/icons/logo.svg` et `public/favicon.svg` (petites tailles) |
| `cargo test` | Tests du cœur SSH, contre un vrai OpenSSH sous Linux |
| `cargo clippy -p jackin` | Analyse de l'application, après `npm run build` |

## Données sur le PC

| Donnée | Emplacement |
|---|---|
| Sessions | `%APPDATA%\dev.jackin.app\sessions.toml`, version précédente dans `sessions.bak` |
| Clés | `%USERPROFILE%\.ssh`, au format OpenSSH |
| Mots de passe et passphrases retenus | Gestionnaire d'identification Windows, service « JackIn » |

## Publier une version

1. Changer la version dans `package.json` et `Cargo.toml`, puis pousser sur `main`.
2. Attendre que la CI réussisse : elle installe JackIn sous Windows, le pilote et vérifie le [budget de performance](PLAN.md#budget-de-performance).
3. `scripts/release.sh "Notes de version"` : fait signer l'installeur de cette CI, puis le publie dans `jackin-releases` et dans les releases de ce dépôt. Les applications installées la proposeront d'elles-mêmes : elles ne lisent que `jackin-releases`, qui doit donc rester public et à la même adresse.

La signature a son propre workflow, `signature.yml`, seul à recevoir la clé privée (secret `TAURI_SIGNING_PRIVATE_KEY`). **Si elle est perdue, les versions installées ne pourront plus se mettre à jour.** Si la clé a un mot de passe, il va dans `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

## Diagnostiquer

« À propos » → « Ouvrir le journal » montre `%LOCALAPPDATA%\dev.jackin.app\logs\jackin.log`. Il contient des noms de serveurs et d'utilisateurs, jamais de mot de passe ni de passphrase.
