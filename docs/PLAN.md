# JackIn, client SSH Windows : plan d'implémentation

État au 2026-12-22. Nom affiché : JackIn ; dépôt et exécutable : `jackin`.

## Goal
Une console SSH et Bureau à distance pour Windows, moderne, sombre et réactive, avec gestion des clés et des connexions, moniteur serveur par session et liens ouverts sur le PC. Usage personnel.

## Deliverable
Un installeur Windows (NSIS), un paquet MSI et une version portable, produits par GitHub Actions depuis un dépôt privé.

## Décisions
| Sujet | Décision |
|---|---|
| Application | Tauri 2 + React. [Budget de performance](#budget-de-performance) vérifié par la CI |
| Design system | coss ui (Base UI, MIT), thème sombre, densité compacte |
| Identité | « Fiche » : invite et fiche jack, vert phosphore `#3dfc8a` sur noir, Geist et JetBrains Mono. Logo simplifié jusqu'à 24 pixels |
| Animation de lancement | La fiche se branche une fois l'interface prête, 1,3 s environ. Le premier geste l'écarte ; absente si Windows désactive les effets d'animation |
| Barre de titre | Dessinée par l'application, avec le nom de la session affichée. Windows y reconnaît ses boutons : dispositions de Windows 11 au survol d'« Agrandir », double-clic sur la barre pour agrandir |
| Paramétrage | 100 % dans l'application. Le fichier TOML n'est que le stockage |
| Import / export | Connexions, sans aucun secret : l'import ajoute ce qui manque. À venir : réglages, thèmes, raccourcis, et une option chiffrée par mot de passe pour les secrets |
| Sauvegardes | Une copie avant le premier changement du jour, une avant chaque suppression, import ou restauration ; 30 gardées de chaque sorte. Proposées d'elles-mêmes si le fichier des sessions est illisible, qui est alors mis de côté |
| Sessions | Barre latérale de largeur réglable : ouvertes, puis enregistrées par dossiers. Se connecter enregistre la session ; la tester depuis le formulaire vérifie la connexion, authentification comprise, sans enregistrer la session |
| Dossiers | Se créent, se renomment, se déplacent et se suppriment ; un dossier vide reste. En supprimer un propose de garder son contenu |
| Ordre | Une session ou un dossier se glisse à n'importe quelle place, dans n'importe quel dossier. Un dossier jamais rangé à la main reste trié par nom ; dans les autres, les nouveautés vont à la fin |
| Clavier | Ctrl+K ouvre une palette : sessions ouvertes, sessions enregistrées, actions. Les [raccourcis](#raccourcis) évitent les touches du shell, sauf Ctrl+K |
| Icônes | Une par session et par dossier, choisie dans une liste fixe : pictogrammes (lucide) et logos d'hyperviseurs, de systèmes et d'équipements (simple-icons), d'une seule couleur. Seul son identifiant est enregistré |
| MobaXterm | Import des exports `.mobaconf`, `.mxtsessions`, `.moba` et de `MobaXterm.ini` : sessions SSH et RDP, dossiers, clés, bastions. Une session RDP qui passe par une passerelle est écartée et signalée. Réimporter ne crée pas de doublons. L'export ne contient pas les mots de passe |
| `~/.ssh/config` | Import seulement, jamais modifié, `Include` et `ProxyJump` compris. Les blocs `Match` sont ignorés ; `ProxyCommand` et les dépôts Git sont écartés et signalés |
| Authentification | Clé, mot de passe, 2FA (keyboard-interactive), agent OpenSSH/Pageant, bastion |
| Bureau à distance | RDP par [IronRDP](https://github.com/Devolutions/IronRDP), dessiné dans les mêmes volets que les terminaux. Pas de `mstsc` ni de contrôle ActiveX : ils ne se laissent ni placer ni piloter dans une page |
| Certificat RDP | Vérifié ; s'il n'est pas reconnu, son empreinte est à accepter. Changé, il demande un nouvel accord au lieu de bloquer comme en SSH : Windows renouvelle le sien tous les six mois |
| Fin d'une session RDP | Reconnexion automatique après une coupure ou un redémarrage du serveur, jamais si un autre poste a repris la session : les deux se la disputeraient |
| Tester une session RDP | Non proposé : l'essai ouvrirait une session Windows, ou prendrait celle d'un autre poste |
| Vieux algorithmes | Désactivés, activables serveur par serveur |
| Clés | Dans `~/.ssh`, au format OpenSSH, utilisables par les autres outils. JackIn n'en écrase et n'en supprime aucune |
| Installation d'une clé | Déposée dans `authorized_keys` par une session enregistrée, puis vérifiée par une vraie connexion avant de modifier la session |
| Mots de passe et passphrases | Demandés à la connexion ; retenus dans le coffre Windows seulement si la case est cochée |
| Clé d'hôte modifiée | Connexion bloquée, avec les deux empreintes affichées, même si la nouvelle clé est d'un autre type. Une clé `@revoked` est aussi bloquée |
| Coupures | Serveur muet abandonné après 15 s à la connexion, 120 s à l'authentification ; lien mort détecté en 40 s. Le délai ne court pas pendant une question |
| Reconnexion | Automatique après une coupure, avec un délai croissant de 1 à 60 s, pendant une heure ; aussitôt si le réseau revient. Jamais après un refus du serveur ni après `exit` ; nouveau shell (tmux recommandé pour garder l'état), même terminal : l'affichage est conservé |
| Une seule fenêtre | Relancer JackIn ramène celle qui est ouverte : deux instances s'effaceraient leurs sessions |
| Démarrage | Reconnecte les sessions encore ouvertes à la fermeture, et réessaie si le réseau manque. Une session quittée ou refusée garde son onglet, sans se reconnecter. Se coupe dans les réglages |
| Mises à jour | Téléchargées en arrière-plan, signées, installées seulement au clic. Un MSI se met à jour par un MSI ; la version portable signale la nouvelle version et ouvre la page de téléchargement. Installeurs dans le dépôt public `jackin-releases`, copiés dans les releases du dépôt privé du code |
| Sans carte graphique | Rendu classique du terminal : WebGL émulé est bien plus lent |
| Agents (MCP) | JackIn est un serveur MCP, fermé par défaut. [Détail](#agents) |
| Verrouillage | Repose sur la session Windows ; pas de mot de passe maître en V1 |
| Langue | Français et anglais |

## Terminal : souris et presse-papiers
La copie à la sélection se coupe dans les réglages.

| Geste | Effet |
|---|---|
| Clic gauche + glisser | Sélectionne et copie |
| Double / triple clic | Sélectionne et copie le mot / la ligne |
| Ctrl + clic gauche | Ouvre le lien sur le PC |
| Clic droit | Copie s'il y a une sélection, sinon colle |
| Maj + clic droit | Menu contextuel |
| Ctrl+C | Copie s'il y a une sélection, sinon interrompt |
| Ctrl+V, Ctrl+Maj+V | Colle |
| Maj + glisser | Force la sélection dans tmux, vim, htop |

- Un collage de plusieurs lignes demande confirmation.
- OSC 52 : écriture du presse-papiers autorisée, lecture refusée.

## Raccourcis
Affichés dans la palette, à côté de chaque action. Modifiables dans les réglages, sauf Ctrl et un chiffre. Un raccourci commence par Ctrl, sans Alt, et ne prend ni les touches d'un autre ni celles qui copient et collent.

| Touches | Effet |
|---|---|
| Ctrl+K | Ouvre ou ferme la palette |
| Ctrl+Tab, Ctrl+Maj+Tab | Session ouverte suivante, précédente |
| Ctrl+1 à Ctrl+9 | Session ouverte portant ce numéro, dans l'ordre de la barre latérale |
| Ctrl+Maj+T | Nouvelle session |
| Ctrl+Maj+W | Ferme la session affichée |
| Ctrl+Maj+B | Affiche ou masque la barre latérale |
| Ctrl+Maj+F | Cherche dans le terminal : Entrée remonte, Maj+Entrée redescend |
| Ctrl+Maj+D | Ouvre une seconde session à côté sur le même serveur, ou ne divise plus l'écran |
| Ctrl+, | Ouvre les réglages |

- Écran divisé : des colonnes, qui en empilent chacune une ou plusieurs. Afficher une session qui n'en fait pas partie la montre seule ; revenir à l'une des autres les montre à nouveau ensemble. En fermer une laisse sa place aux autres.
  - Une session se glisse depuis la barre latérale ou par son en-tête : près d'un bord, elle se met de ce côté ; au milieu, elle prend la place, ou l'échange si elle est déjà à l'écran.
  - Le clic droit fait de même : à gauche, à droite, en haut, en bas. « Retirer de l'écran » la laisse connectée.
  - Une session enregistrée déjà ouverte vient à l'endroit visé ; lâchée sur elle-même, elle s'ouvre une seconde fois.
  - Les limites se tirent ; double-clic pour égaliser. La disposition n'est pas retenue au lancement suivant.
- Un raccourci n'est jamais envoyé au serveur. Conséquence : Ctrl+K n'efface plus la fin de la ligne dans le shell, et Ctrl+3 à Ctrl+8 n'envoient plus de caractères de contrôle.
- Les chiffres suivent la position de la touche : sans Maj, même sur un clavier français.
- Une question ou un menu ouvert garde le clavier. Une question du serveur attend que la palette se ferme.

## Liens
- URL détectées dans le texte et liens OSC 8, avec la vraie destination au survol.
- Rust n'ouvre que `http`, `https` et `mailto` ; le reste est refusé.
- `localhost`, `127.0.0.1` et `[::1]` : tunnel automatique (réglage global et par connexion).
  - Écoute sur `127.0.0.1` uniquement, même port local si libre, sinon un autre.
  - Le navigateur ne s'ouvre que si quelque chose répond côté serveur ; sinon JackIn dit pourquoi.
  - Tunnels visibles dans l'interface ; fermés avec la session.

## Moniteur serveur
Barre sous chaque session : nom d'hôte et OS, CPU avec mini-graphe, RAM, débit montant et descendant, uptime, utilisateur, disques.

- Aucun agent à installer : un second canal sur la même connexion SSH, sans nouvelle authentification.
- Un seul processus `sh` distant, qui lit `/proc` à chaque demande de JackIn : toutes les 2 s, disques toutes les 30 s. Sans demande, il ne fait rien.
- `df` limité aux disques locaux et lancé à part : un montage réseau mort ne bloque pas les mesures.
- Un seul collecteur par connexion ; suspendu quand la session n'est pas visible.
- Une ligne d'essai part avant le script : un compte limité à un menu ou un équipement réseau ne le reçoit jamais.
- Réseau : l'interface de la route par défaut, pour ne pas compter deux fois les conteneurs et les VPN.
- Seuils à 80 % (orange) et 90 % (rouge). Éléments affichés : réglables dans la barre. Seuils, intervalle et ordre : étape 6.
- Linux en V1. Un serveur Windows où Git fournit `sh` donne une partie des mesures. Ailleurs, ou si le serveur refuse le canal, la barre se masque sans gêner le terminal.

## Bureau à distance
- Une session occupe son propre fil : IronRDP ne se laisse pas déplacer d'un fil à l'autre.
- Rust garde une copie de l'écran et y regroupe les zones modifiées. Deux images au plus voyagent ; la page accuse réception après les avoir dessinées. Un écran caché n'en demande plus.
- Les images passent par la mémoire partagée de WebView2 : le canal de Tauri plafonne vers 65 Mo/s, soit 6 à 9 images par seconde en 1920×1080, contre 40 à 70. Il sert tant que la mémoire n'est pas prête.
- Le clavier envoie la touche physique et la disposition de Windows ; le serveur en déduit la lettre. Les raccourcis de JackIn restent à JackIn.
- `sessions.toml` passe en version 2 dès qu'il contient une session RDP : une JackIn plus ancienne le refuse au lieu de l'ouvrir en SSH.
- « Programme de démarrage » (`alternate shell`) : vérifié sur xrdp. Windows Server l'ignore sans le rôle Hôte de session Bureau à distance. À confirmer sur un vrai PSM CyberArk.
- Presse-papiers : du texte seulement. Celui de ce PC est lu quand l'écran distant prend le clavier, et le serveur ne voit pas ce qui se copie ensuite ailleurs. Ce qui est copié là-bas arrive tout de suite. Le module natif d'IronRDP demanderait une fenêtre et sa boucle de messages par session. Réglage par session, actif par défaut comme dans le client de Windows.
- À venir, dans l'ordre : bastion SSH, passerelle RD Gateway, son et disques.

## Agents
Serveur MCP (HTTP « streamable », [rmcp](https://github.com/modelcontextprotocol/rust-sdk)) sur `127.0.0.1:47822`, ouvert dans Réglages → « Agents ».

| Outil | Effet |
|---|---|
| `list_servers` | Serveurs enregistrés et sessions connectées |
| `read_terminal` | Dernières lignes d'un terminal |
| `server_status` | Une mesure du moniteur |
| `run_command` | Une commande, sur un canal à part du terminal |

- Un jeton, gardé dans le coffre Windows et exigé à chaque requête ; en changer coupe les agents déjà réglés. Les requêtes d'une page web sont refusées.
- Seulement les sessions déjà connectées : un agent n'ouvre aucune connexion.
- Une commande part aussitôt, sans accord : ouvrir l'accès vaut pour toutes. L'agent a les droits de la session.
- Si l'agent renonce ou disparaît, sa commande en cours est arrêtée.
- Durée limitée à 60 s par défaut, 10 minutes au plus. De chaque sortie, les 16 premiers et 16 derniers Ko sont gardés.
- Chaque action est notée dans un historique avant de commencer, puis à sa fin : date, nom que l'agent se donne, serveur, commande, code de sortie ou erreur. Si l'historique ne peut pas s'écrire, rien n'est fait. Réglages → « Agents » montre les 500 dernières.
- Les commandes y sont en clair, avec les secrets qu'elles contiennent ; leurs sorties n'y sont pas. Le journal de diagnostic ne reçoit ni les unes ni les autres.
- Écartés : l'accord demandé à chaque commande, qui bloquait l'agent, et le Bureau à distance.

## Architecture
- Rust : SSH, clés, secrets, tunnels, moniteur, configuration, ouverture des liens.
- React : affichage et saisie. Ne reçoit jamais de clé privée.
- Sortie du terminal : canal Tauri binaire, regroupement et contrôle de flux par accusés de traitement xterm.js.
- Configuration : schéma versionné, migrations, écriture atomique et copie de sauvegarde.
- Journal : un fichier, mis de côté au démarrage au-delà de 1 Mo. Aucun secret ; la CI y cherche la passphrase de test.

## Budget de performance
La CI Windows refuse une version qui dépasse une de ces limites (`scripts/windows-e2e.mjs`, et `scripts/windows-rdp.mjs` pour le Bureau à distance). Sa machine virtuelle est lente et sans carte graphique : ces valeurs détectent une régression, elles ne disent pas ce que ressent l'utilisateur.

| Mesure | CI, 2026-12-22 | Limite |
|---|---|---|
| Démarrage, meilleur de trois relances | 0,6 à 1,1 s | 3 s |
| Tout premier démarrage, qui dépend surtout du disque | 6,7 à 26,6 s | 45 s, contre un blocage |
| Mémoire après connexion, JackIn seul | 36 à 44 Mo | 60 Mo |
| Mémoire après connexion, avec WebView2 | 378 à 403 Mo | 450 Mo |
| Mémoire avec un Bureau à distance animé en 1920×1080, avec WebView2 | 611 Mo, dont 147 pour JackIn (2026-12-28) | 700 Mo |
| Changer de vue pendant l'affichage de 500 Mo | 0,1 s | 2 s |
| Ctrl+C pendant l'affichage de 500 Mo | 0,1 s ; processeur occupé exprès, plus d'1 s dans 8 essais sur 100 (36 en 0.6.2) | 5 s |

À relever sur un vrai PC avec Réglages → « À propos » → « Copier les mesures », pour fixer l'objectif réel.

## Versions vérifiées (npm / crates.io, 2026-12-22)
### Outils
Rust 1.100.1 · Node 24 LTS (≥ 24.0, exigé par Vitest 5) · cible `x86_64-pc-windows-msvc`

### Rust
| Crate | Version |
|---|---|
| tauri / tauri-build | 2.13.1 / 2.8.1 |
| tauri-plugin-opener | 2.7.3 |
| tauri-plugin-clipboard-manager | 2.5.0 |
| tauri-plugin-dialog | 2.9.0 |
| tauri-plugin-window-state | 2.5.1 |
| tauri-plugin-single-instance | 2.5.5 (Rust seul, pas de paquet npm) |
| tauri-plugin-updater | 2.14.1 |
| russh | 0.66.2 |
| ironrdp-client / connector / input / pdu / tls | 0.3.0 / 0.14.0 / 0.10.0 / 0.12.0 / 0.3.2 |
| tokio | 1.55.0 |
| serde / serde_json / toml | 1.0.230 / 1.0.157 / 1.2.3 |
| keyring-core / windows-native-keyring-store | 1.1.0 / 1.1.0 |
| ssh2-config | 0.10.0 |
| rmcp / axum | 3.17.1 / 0.8 |
| thiserror / tracing / tracing-subscriber | 2.0.21 / 0.1.45 / 0.3.24 |
| zeroize / uuid / bytes / url | 1.9.2 / 1.29.3 / 1.12.2 / 2.5.9 |

### Frontend
| Paquet | Version |
|---|---|
| react / react-dom | 19.3.1 |
| typescript | 7.1.2 |
| vite / @vitejs/plugin-react | 8.4.5 / 6.3.1 |
| tailwindcss / @tailwindcss/vite | 4.3.5 |
| shadcn (CLI) | 4.24.1 |
| @base-ui/react | 1.10.0 |
| @tauri-apps/api / cli | 2.13.0 / 2.13.1 |
| @xterm/xterm | 6.0.0 |
| @xterm/addon-webgl / fit / search | 0.19.0 / 0.11.0 / 0.16.0 |
| @xterm/addon-web-links / clipboard / unicode11 | 0.12.0 / 0.2.0 / 0.9.0 |
| react-resizable-panels | 4.27.7 |
| zustand / zod | 5.1.1 / 4.6.7 |
| lucide-react / simple-icons | 1.95.0 / 16.42.0 |
| vitest / @playwright/test / @biomejs/biome | 5.1.2 / 1.66.1 / 2.6.11 |
| Geist / JetBrains Mono (@fontsource-variable) | 5.3.1 / 5.3.1 |

Écartées : Tauri 3 (alpha), xterm 6.1 (bêta), tauri-specta 2 (release candidate).
Compatibilités déclarées (peer dependencies, MSRV) contrôlées ; compilation réelle à valider à l'étape 1.

## Étapes
Fait : étape 1, puis la barre latérale, les sessions enregistrées, l'import MobaXterm, les bastions et le coffre Windows (0.2.0) ; moniteur serveur, étape 5 (0.3.0) ; clés, étape 4 (0.4.0) ; dossiers, icônes et largeur de la barre latérale (0.5.0) ; empreintes, coupures et journal (0.5.1) ; ordre des sessions et dossiers, palette et raccourcis clavier (0.6.0) ; affichage d'« À propos » et de la barre d'état (0.6.1) ; Ctrl+C pendant l'affichage d'un gros fichier (0.6.2).

1. **Preuve technique** : CI Windows, une connexion, un terminal. Mesures RAM, démarrage, débit.
2. **Terminal quotidien** : onglets, écrans divisés, souris, presse-papiers, liens, recherche, reconnexion.
3. **Connexions** : groupes, tags, import `~/.ssh/config`, bastion, tunnels manuels et automatiques.
4. **Clés** : génération Ed25519 et RSA, import PuTTY et PEM, passphrase, agent, installation sur un serveur.
5. **Moniteur serveur**.
6. **Réglages** : thèmes, polices, raccourcis, options par connexion, import / export.
7. **Livraison** : installeur, mises à jour, tests contre un vrai serveur OpenSSH.

## Constraints
- Windows 10/11 64 bits. Installeur non signé : SmartScreen affichera un avertissement.
- Aucun secret en clair sur disque ni dans les journaux.

## Non-goals (V1)
Explorateur SFTP, ouverture de fichiers distants, terminaux locaux (PowerShell, WSL), synchronisation cloud, enregistrement de sessions, comptes, macOS et Linux.

## Acceptance criteria
1. Connexion par clé avec passphrase, par mot de passe avec 2FA, et à travers un bastion.
2. Ctrl+clic sur `http://localhost:3000` ouvre la page du serveur dans le navigateur du PC.
3. `cat` d'un fichier de 500 Mo : l'interface reste utilisable et Ctrl+C répond.
4. Le moniteur affiche les mêmes valeurs que `free`, `df` et `uptime` ; couper le moniteur n'affecte pas le terminal.
5. Export puis import sur une installation vierge : connexions et réglages identiques, aucun secret dans l'export par défaut.
6. Chaque réglage est accessible dans l'application, sans éditer de fichier.
7. Une clé d'hôte modifiée bloque la connexion.

## Scénario de référence
`demo-web` (10.0.0.12) est accessible via `demo-bastion`. Ctrl+K, « demo-web », Entrée : la session s'ouvre et la barre affiche ses mesures. `npm run dev` affiche `http://localhost:3000` ; Ctrl+clic crée le tunnel et ouvre la page. L'utilisateur sélectionne une ligne d'erreur, clic droit pour la copier, puis Ctrl+C sans sélection arrête le serveur.
