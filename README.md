# Clark

**Clark est un assistant personnel auto-hébergé qui suit tes missions dans la durée.** Tu lui donnes un objectif. Il peut l'exécuter, le découper entre plusieurs agents ou te demander de trancher. Tu peux reprendre la conversation plus tard, retrouver le travail accompli et voir ce qui attend ta décision.

Clark tourne sur un Mac ou sur un serveur Linux (Ubuntu 24.04) : voir [docs/GUIDE.md](docs/GUIDE.md).

Le projet part d'une idée simple : donner à un assistant assez de mémoire et d'outils pour suivre tes projets, avec un endroit où tu peux voir ce qu'il fait et garder la main sur les décisions.

## Ce que Clark sait faire

- **Orchestrer une équipe.** Clark peut composer une équipe avec des agents spécialisés, y inclure tes agents personnalisés, faire travailler en parallèle ceux qui peuvent avancer indépendamment et faire relire leurs résultats. Tu peux choisir Claude ou Codex comme moteur.
- **Mener des tâches de code longues.** Chaque tâche travaille dans une copie Git isolée. Clark peut découper une refonte, lancer les tests, faire relire le diff par un binôme Claude/Codex et préparer une PR. Tu peux comparer deux versions, demander des retouches ou reprendre le travail après une interruption.
- **Garder le contexte.** Les conversations et les souvenirs persistent. Clark peut retrouver des notes par leur sens, tenir un journal et synchroniser sa mémoire avec Obsidian.
- **Prendre des initiatives.** Il peut lancer des routines planifiées, suivre un objectif sur plusieurs tours et proposer une action pendant ses veilles. Après exécution, il peut comparer le résultat au critère de réussite et tenir compte de ton avis dans les prochaines propositions.
- **Travailler avec tes outils.** Gmail, Google Agenda, Slack, navigateur supervisé, terminal, iMessage sur Mac et outils MCP. Depuis le web ou Telegram, tu peux suivre le travail et répondre aux demandes d'accord. La vue **À traiter** regroupe les tâches qui tournent, les décisions et les résultats à relire.
- **Ranger ce qui marche.** Après une tâche réussie qui resservira, Clark propose d'en faire un skill (une méthode réutilisable) ; tu valides avant qu'il soit rangé.
- **S'améliorer avec ton accord.** Clark peut relever des problèmes récurrents dans son propre fonctionnement et préparer des améliorations. Quand tu déclenches le déploiement d'une amélioration, il peut surveiller la version, revenir en arrière en cas de régression et dresser un bilan.

## Quoi lui confier

- **Reprendre un dossier.** « Retrouve les derniers échanges sur ce devis, dis-moi qui doit répondre et prépare une relance. » Connecte Gmail pour lui donner accès aux échanges. Tu valides le texte avant l'envoi.
- **Faire avancer un projet de code.** « Corrige ce bug, lance les tests et montre-moi les changements. » Clark travaille dans une copie Git isolée. Depuis la fiche, tu peux relire le diff, demander une retouche et préparer une PR. Les missions plus longues peuvent être découpées ou relues par un binôme Claude et Codex.
- **Suivre une routine.** « Chaque lundi, prépare un point sur mes échéances de la semaine. » Configure la fréquence dans Automatisations. Clark peut aussi te proposer des initiatives pendant ses tours de veille et tenir compte de tes retours.

## Données et accords

L'historique et la mémoire sont stockés sur la machine qui héberge Clark. Les demandes et le contexte nécessaires à leur traitement sont transmis au moteur choisi. Les actions comme envoyer un mail ou ajouter un rendez-vous passent par ton accord.

## Essayer Clark

Avec Git et Node.js 26 :

```bash
git clone https://github.com/carls-xyz/clark.git
cd clark
npm ci
npm run demo
```

Ouvre [localhost:4311](http://localhost:4311). La démo utilise un moteur simulé et des données d'exemple. Tu peux explorer l'interface sans connecter de compte.

### Installer ta propre instance

**Sur Mac.** Avec [Homebrew](https://brew.sh), depuis le dépôt cloné :

```bash
scripts/install-mac.sh
```

Le script installe ce qu'il faut (Node 26, git, gh, ffmpeg, les outils de Claude et Codex…), prépare `.env` et installe le service qui fait tourner Clark en tâche de fond. Il se relance sans risque. Options : `--dictee` pour le modèle de dictée, `--app` pour l'app Mac.

Ouvre ensuite [localhost:4310](http://localhost:4310) : l'accueil te guide une fois (ton prénom et ton fuseau horaire, puis un moteur, Claude ou Codex, par abonnement ou clé d'API ; enfin, si tu veux, Google, Telegram, Slack et ton coffre Obsidian). Le [guide de démarrage](docs/GUIDE.md#démarrer-mvp-sur-le-mac) détaille chaque étape.

**Sur un serveur.** Le [guide Linux](docs/GUIDE.md#serveur-linux-vps) couvre l'installation sur Ubuntu 24.04 x86_64, le service systemd et l'accès privé depuis ton téléphone via Tailscale. Certaines intégrations, dont iMessage, nécessitent macOS.

Clark n'a pas d'abonnement propre. Tu fournis ton accès au moteur. Les frais éventuels du moteur et de l'hébergement dépendent de ce que tu choisis.

Pour une installation qui tourne en continu, le guide explique aussi [la surveillance](docs/GUIDE.md#alertes-et-surveillance) et [les sauvegardes](docs/GUIDE.md#sauvegardes-et-restauration).

## Développement

Clark utilise TypeScript exécuté directement par Node, SQLite et une interface web en JavaScript et CSS.

```bash
npm run typecheck
TZ=Europe/Paris npm test
```

[Mode d'emploi](docs/GUIDE.md) · [Feuille de route](ROADMAP.md) · Licence [MIT](LICENSE)

## Première mission

Pour un premier essai sur un projet, écrire à Clark :

```text
Résume ce projet en trois phrases et suggère une première tâche à lui confier.
```
