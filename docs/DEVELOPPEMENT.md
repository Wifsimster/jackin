# Développer JackIn

Console SSH et Bureau à distance pour Windows : Rust (Tauri 2, russh, IronRDP), React, coss ui, xterm.js.

- [Plan et décisions](PLAN.md)
- Installeurs : [jackin-releases](https://github.com/DamienBattistella/jackin-releases/releases/latest), public, et en copie dans les releases de ce dépôt

## Organisation

| Dossier | Rôle |
|---|---|
| `crates/jackin-core` | SSH, authentification, clés, tunnels, liens, moniteur du serveur. Sans interface, testable partout |
| `crates/jackin-rdp` | Bureau à distance : connexion, certificats acceptés, images et gestes. Sans interface |
| `crates/jackin-mcp` | Accès des agents : serveur MCP local et ses outils. Sans interface |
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
| `node scripts/captures.mjs` | Refait les captures du README, après `npm run build` ; demande Chrome |
| `cargo test` | Tests du cœur SSH, contre un vrai OpenSSH sous Linux, du RDP et des sessions |
| `cargo clippy -p jackin` | Analyse de l'application, après `npm run build` |

## Données sur le PC

| Donnée | Emplacement |
|---|---|
| Sessions | `%APPDATA%\dev.jackin.app\sessions.toml`, version précédente dans `sessions.bak`, copies datées dans `sauvegardes` |
| Clés | `%USERPROFILE%\.ssh`, au format OpenSSH |
| Certificats RDP acceptés | `%APPDATA%\dev.jackin.app\certificats-rdp.txt`, un serveur par ligne ; effacer une ligne le fait redemander |
| Historique des agents | `%LOCALAPPDATA%\dev.jackin.app\logs\agents.jsonl`, mis de côté dans `agents.ancien.jsonl` au-delà de 2 Mo |
| Mots de passe et passphrases retenus, jeton des agents | Gestionnaire d'identification Windows, service « JackIn » |

## Publier une version

Rien à lancer : fusionner dans `main` suffit. Une fois la CI réussie (elle installe JackIn sous Windows, le pilote, ouvre un vrai Bureau à distance et vérifie le [budget de performance](PLAN.md#budget-de-performance)), `publication.yml` signe les installeurs qu'elle a testés (NSIS et MSI). [semantic-release](https://semantic-release.gitbook.io) les publie, avec la version portable, ensuite dans `jackin-releases`, puis dans les releases de ce dépôt.

Le titre du commit décide de la suite, sous la forme `type(zone): description` :

| Titre | Version publiée |
|---|---|
| `feat(clavier): palette Ctrl+K` | Mineure : 0.6.1 → 0.7.0 |
| `fix: …`, `perf: …`, `revert: …` | Correctif : 0.6.1 → 0.6.2 |
| `feat!: …`, ou `BREAKING CHANGE: …` en bas du message | Mineure tant que la règle `breaking` reste dans `release.config.mjs`, majeure ensuite |
| `docs`, `test`, `refactor`, `style`, `build`, `ci`, `chore` | Aucune |

- La description des `feat`, `fix`, `perf` et `revert` devient une ligne des notes de version, publiques : l'écrire pour les utilisateurs.
- Fusionner les PR en « squash » : leur titre devient celui du commit. `titre.yml` le vérifie.
- La version n'est écrite nulle part dans le code : elle vient du dernier tag. Une application compilée sur un PC affiche 0.0.0.

Les applications installées cherchent la nouvelle version au démarrage puis toutes les 15 minutes, et la proposent d'elles-mêmes : elles ne lisent que `jackin-releases`, qui doit donc rester public et à la même adresse.

| Secret | Rôle |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Signe les installeurs. **S'il est perdu, les versions installées ne pourront plus se mettre à jour.** Si la clé a un mot de passe, il va dans `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` |
| `RELEASES_DEPLOY_KEY` | Clé de déploiement SSH, limitée à l'écriture dans `jackin-releases`, sans expiration. Pour la remplacer : `ssh-keygen`, puis clé publique dans les « Deploy keys » de `jackin-releases` et clé privée dans ce secret |

Si la publication échoue après la création du tag, corriger la cause, supprimer le tag (`git push --delete origin vX.Y.Z`) et les releases déjà créées, puis relancer l'exécution.

## Diagnostiquer

Réglages → « À propos » → « Ouvrir le journal » montre `%LOCALAPPDATA%\dev.jackin.app\logs\jackin.log`. Il contient des noms de serveurs et d'utilisateurs, jamais de mot de passe ni de passphrase.
