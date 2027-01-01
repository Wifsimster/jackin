<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" alt="Logo de JackIn" width="96">
</p>

<h1 align="center">JackIn</h1>

<p align="center">
  Tous vos serveurs dans une seule fenêtre Windows : vous vous y connectez en un clic,<br>
  vous y travaillez, et vous voyez tout de suite s'ils vont bien.
</p>

<p align="center">
  <a href="https://github.com/DamienBattistella/jackin-releases/releases/latest"><strong>Télécharger la dernière version</strong></a>
</p>

![Fenêtre de JackIn : la liste des serveurs à gauche, le travail en cours à droite, l'état du serveur en bas](docs/captures/apercu.png)

## Table des matières

- [À quoi sert JackIn ?](#à-quoi-sert-jackin-)
- [Ce que vous pouvez faire](#ce-que-vous-pouvez-faire)
- [Une connexion de confiance](#une-connexion-de-confiance)
- [Démarrer](#démarrer)
- [Où en est le produit](#où-en-est-le-produit)
- [Pour l'équipe technique](#pour-léquipe-technique)
- [Licence](#licence)

## À quoi sert JackIn ?

JackIn s'adresse aux personnes qui interviennent chaque jour sur des serveurs depuis un PC Windows : exploitation, développement, support.

- **Gagner du temps** : chaque serveur est enregistré une fois, puis s'ouvre en un clic.
- **S'y retrouver** : les serveurs sont rangés par client, par projet ou par environnement.
- **Voir venir les problèmes** : l'état du serveur reste affiché pendant le travail.
- **Travailler l'esprit tranquille** : aucun mot de passe n'est conservé sans votre accord.
- **Changer d'outil sans tout ressaisir** : vos serveurs MobaXterm se reprennent en une fois.

## Ce que vous pouvez faire

### Ajouter un serveur en quelques secondes

Un seul formulaire suffit : l'adresse, l'utilisateur, un nom et un dossier. « Se connecter » l'enregistre au passage. « Tester » vérifie d'abord que la connexion fonctionne, sans enregistrer le serveur.

Vous utilisez déjà `ssh` dans un terminal ? « Importer .ssh/config » reprend vos serveurs, leurs clés et leurs bastions, sans toucher au fichier.

Vous venez de MobaXterm ? Au premier lancement, le bouton « Importer depuis MobaXterm » reprend vos serveurs, SSH et Bureau à distance, et leurs dossiers. Les mots de passe n'en font pas partie : JackIn les demande à la connexion. Ensuite, ce bouton se range dans le menu « … », à côté du titre « Enregistrées ».

![Formulaire d'ajout d'un serveur, avec son nom, son dossier et son icône](docs/captures/connexion.png)

### Travailler aussi sur des serveurs Windows

Dans le formulaire, choisissez « Bureau à distance » : l'écran du serveur Windows s'ouvre dans JackIn, à côté de vos terminaux, et prend la taille de la place disponible.

- **CyberArk PSM** : le champ « Programme de démarrage » reçoit la commande, par exemple `psm /u utilisateur /a machine /c PSM-RDP`. Cet usage n'a pas encore été essayé sur un vrai PSM.
- **Touches gardées par Windows** : Ctrl+Alt+Fin envoie Ctrl+Alt+Suppr. Ctrl+K propose aussi la touche Windows.
- **Copier-coller** : le texte copié passe d'un côté à l'autre. Le serveur peut lire le texte que vous avez copié quand vous revenez sur son écran ; pour l'éviter, décochez « Partager le presse-papiers » dans la session.
- **Pas encore possible** : copier des images ou des fichiers, le son, les disques partagés, le passage par un bastion ou une passerelle.

### Ranger ses serveurs à sa façon

Créez des dossiers et des sous-dossiers, puis donnez à chacun une icône pour le repérer d'un coup d'œil. Glissez un serveur ou un dossier à la souris pour le mettre où vous voulez. La recherche retrouve un serveur en quelques lettres.

![Création d'un dossier et choix de son icône](docs/captures/rangement.png)

### Voir plusieurs serveurs à la fois

Glissez un serveur de la liste vers l'écran : il se place à gauche, à droite, au-dessus ou au-dessous de ce qui est affiché. Lâché au milieu, il en prend la place. Le clic droit propose les mêmes déplacements, et les limites entre les serveurs se tirent à la souris.

### Retrouver ses serveurs après une erreur

JackIn garde des copies datées de votre liste : une par jour de changement, et une avant chaque suppression. Menu « … » à côté du titre « Enregistrées », puis « Sauvegardes des connexions » : choisissez une date et restaurez.

Le même écran exporte la liste dans un fichier, pour la mettre à l'abri ou changer de PC. Les mots de passe et les clés n'en font jamais partie.

### Tout faire au clavier

Appuyez sur Ctrl+K, tapez quelques lettres, puis Entrée : le serveur s'ouvre. La même fenêtre lance aussi les actions de JackIn et rappelle leurs raccourcis.

| Touches | Effet |
|---|---|
| Ctrl+K | Aller à un serveur ou lancer une action |
| Ctrl+Tab, Ctrl+Maj+Tab | Serveur ouvert suivant, précédent |
| Ctrl+1 à Ctrl+9 | Serveur ouvert, selon sa place dans la liste |
| Ctrl+Maj+T | Ajouter un serveur |
| Ctrl+Maj+W | Fermer le serveur affiché |
| Ctrl+Maj+B | Afficher ou masquer la liste des serveurs |
| Ctrl+Maj+F | Chercher dans ce que le serveur a affiché |
| Ctrl+Maj+D | Afficher deux terminaux du même serveur côte à côte, ou revenir à un seul |
| Ctrl+, | Régler les couleurs, la police, le comportement et ces raccourcis, comme la roue dentée en bas de la liste |

![Recherche d'un serveur avec Ctrl+K : les serveurs ouverts, puis ceux qui sont enregistrés](docs/captures/palette.png)

### Surveiller la santé du serveur

Une barre affiche en direct la charge, la mémoire, le réseau et l'espace disque. Une mesure trop haute passe à l'orange dès 80 %, puis au rouge dès 90 %.

Il n'y a rien à installer sur le serveur. Cette barre fonctionne avec les serveurs Linux ; ailleurs, elle se masque d'elle-même.

![Barre de suivi du serveur : un disque plein à 92 % est signalé en rouge](docs/captures/moniteur.png)

### Se connecter sans mot de passe

Une clé est un badge numérique qui remplace le mot de passe. JackIn la crée, l'installe sur le serveur de votre choix et vérifie qu'elle fonctionne.

Vous voyez aussi combien de serveurs utilisent chaque clé, et lesquelles ne sont pas protégées.

![Liste des clés, avec leur protection et le nombre de serveurs qui les utilisent](docs/captures/cles.png)

### Relire une page avant sa mise en ligne

Une page encore en préparation sur le serveur s'ouvre dans le navigateur de votre PC : maintenez Ctrl et cliquez sur son lien. Cet accès reste limité à votre PC.

![Lien vers une page en préparation, ouvert depuis JackIn](docs/captures/lien.png)

### Se faire aider par un agent

Un agent, Claude Code par exemple, peut se servir de JackIn : il voit la liste de vos serveurs, l'état de ceux qui sont ouverts et ce qu'affiche leur terminal. Il y exécute aussi des commandes, en totale autonomie : JackIn ne vous demande pas de les valider. Tout ce qu'il fait se retrouve ensuite dans l'historique : Réglages, « Agents », « Voir l'historique ».

Cet accès est fermé au départ. Pour l'ouvrir : Réglages, « Agents », puis collez la commande proposée dans un terminal de votre PC. L'agent ne reçoit jamais vos mots de passe ni vos clés, mais il agit avec les droits de vos sessions ouvertes, et ce qu'il lit part chez son fournisseur.

### Reprendre après une coupure

Si la connexion tombe, ce qui était affiché reste à l'écran et JackIn se reconnecte tout seul dès que possible, au même endroit de la fenêtre.

Au lancement suivant, JackIn se reconnecte aux serveurs qui étaient ouverts. Ceux que vous aviez quittés restent dans la liste, à un clic. Ce retour se coupe dans les réglages.

## Une connexion de confiance

Chaque serveur possède une empreinte, l'équivalent d'une carte d'identité. JackIn la contrôle à chaque connexion.

```mermaid
graph LR
    A[Vous ouvrez un serveur] --> B{Son empreinte<br>est-elle connue ?}
    B -->|Première fois| C[Vous la vérifiez<br>et l'acceptez]
    B -->|Oui, identique| D[Vous vous identifiez]
    B -->|Elle a changé| E[Connexion bloquée]
    C --> D
    D --> F[Vous travaillez]
```

La première fois, JackIn vous demande votre accord. Ensuite, il ne vous dérange que si l'empreinte change : il bloque alors la connexion, car un autre serveur pourrait se faire passer pour le vôtre. Au Bureau à distance, il montre les deux empreintes et vous laisse décider : Windows renouvelle de lui-même son certificat.

![Demande d'accord à la première connexion à un serveur](docs/captures/confiance.png)

- **Mots de passe** : demandés à la connexion. Ils sont retenus seulement si vous cochez la case, et dans le coffre-fort de Windows.
- **Double vérification** : si le serveur demande un code en plus, JackIn vous le demande aussi.
- **Collage protégé** : coller plusieurs lignes demande une confirmation, pour éviter une fausse manœuvre.

## Démarrer

1. **Téléchargez** JackIn depuis la [page des versions](https://github.com/DamienBattistella/jackin-releases/releases/latest). Il faut Windows 10 ou 11, en 64 bits.

   | Fichier | Pour qui |
   |---|---|
   | `…-setup.exe` | La plupart des gens : s'installe sans droits d'administrateur |
   | `….msi` | Un parc d'entreprise : s'installe pour tous les utilisateurs du PC, avec des droits d'administrateur. Si l'autre installeur a déjà servi sur ce compte, il propose le même dossier : choisissez `C:\Program Files\JackIn` |
   | `…-portable.exe` | Rien à installer : le fichier se lance directement. Il demande WebView2, déjà présent sur Windows 11, et garde ses connexions sur le PC, pas à côté de lui |

2. **Installez** JackIn. Windows peut afficher un avertissement, car l'installeur ne porte pas de certificat d'éditeur.
3. **Ajoutez** un premier serveur, ou importez ceux de MobaXterm.

Les nouvelles versions se téléchargent toutes seules, sauf pour la version portable, qui vous envoie sur la page de téléchargement. Elles s'installent uniquement quand vous le décidez, et JackIn vous prévient si des connexions sont ouvertes.

## Où en est le produit

| Disponible | Prévu | Hors périmètre de la première version |
|---|---|---|
| Serveurs, dossiers, icônes, recherche et raccourcis clavier | Export et import des réglages | Explorateur de fichiers du serveur |
| Import depuis MobaXterm, sauvegardes et reconnexion automatique | | Synchronisation entre plusieurs PC |
| Écran divisé, suivi de la santé du serveur, réglages | | Comptes utilisateurs |
| Gestion des clés | Bureau à distance par un bastion | Versions Mac et Linux |
| Bureau à distance | Interface en anglais | |
| Accès des agents (MCP) | | |
| Mises à jour intégrées | | |

## Pour l'équipe technique

- [Guide de développement](docs/DEVELOPPEMENT.md) : organisation du code, commandes, publication d'une version, diagnostic.
- [Plan et décisions](docs/PLAN.md) : choix de conception, étapes et critères d'acceptation.

## Licence

JackIn est distribué sous [licence GPL-3.0](LICENSE) : vous pouvez l'utiliser, le modifier et le partager. Une version modifiée que vous distribuez doit rester sous la même licence, avec son code.

---

<sub>Les captures montrent des serveurs fictifs.</sub>
