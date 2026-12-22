# JackIn

Console SSH pour Windows : Rust (Tauri 2, russh), React, coss ui, xterm.js.

- [Plan et décisions](docs/PLAN.md)
- Installeurs : [jackin-releases](https://github.com/DamienBattistella/jackin-releases/releases/latest)

## Organisation

| Dossier | Rôle |
|---|---|
| `crates/jackin-core` | SSH, authentification, clés, tunnels, liens, moniteur du serveur. Sans interface, testable partout |
| `crates/jackin-store` | Sessions enregistrées, import MobaXterm |
| `src-tauri` | Fenêtre, commandes, mises à jour |
| `src` | Interface React |
| `e2e` | Tests de l'interface dans un navigateur, backend simulé |

## Développer

Sous Windows : Node 24, Rust stable et les Build Tools C++ de Visual Studio, puis `npm install` et `npm run tauri dev`.

| Commande | Effet |
|---|---|
| `npm run check` | Format, lint et types |
| `npm test`, `npm run e2e` | Tests de l'interface |
| `node scripts/icons.mjs` | Régénère les icônes depuis `src-tauri/icons/logo.svg` et `public/favicon.svg` (petites tailles) |
| `cargo test` | Tests du cœur SSH, contre un vrai OpenSSH sous Linux |

## Données sur le PC

| Donnée | Emplacement |
|---|---|
| Sessions | `%APPDATA%\dev.jackin.app\sessions.toml`, version précédente dans `sessions.bak` |
| Clés | `%USERPROFILE%\.ssh`, au format OpenSSH |
| Mots de passe et passphrases retenus | Gestionnaire d'identification Windows, service « JackIn » |

## Publier une version

1. Changer la version dans `package.json` et `Cargo.toml`, puis pousser sur `main`.
2. Attendre que la CI réussisse : elle installe JackIn sous Windows et le pilote.
3. `scripts/release.sh "Notes de version"`. Les applications installées la proposeront d'elles-mêmes.

Les mises à jour sont signées. La clé privée est dans le secret `TAURI_SIGNING_PRIVATE_KEY`. **Si elle est perdue, les versions installées ne pourront plus se mettre à jour.**
