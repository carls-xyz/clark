---
name: clark-diagnostic
description: >-
  Trouver pourquoi Clark se comporte mal, du symptôme à la cause puis à la correction : tâches qui échouent
  toutes pareil, « Claude n'est pas connecté », tâche ou routine figée, « Déployer » qui refuse, interface
  qui ne se met plus à jour, quota illisible. À lire quand l'utilisateur signale une panne ou une alerte de
  Clark, ou quand un symptôme ci-dessous apparaît dans le journal. S'appuie sur data/logs/, la base
  data/clark.db et les fichiers cités.
---

# Diagnostiquer Clark

Commence par classer le symptôme, puis suis sa branche. Chaque affirmation se vérifie (une commande, une
ligne de journal, une ligne de la base) avant d'être dite. Ne propose jamais de réglage ou d'option que tu
n'as pas trouvé dans le code.

## Où regarder

- **Journal** : `data/logs/clark.log` (le service), `data/logs/launchd.log`, `data/logs/watchdog.log`.
- **État en direct** : `curl -s http://127.0.0.1:4310/api/state` (tâches en cours, accords, moteurs, quota).
- **Base** (lecture seule : `sqlite3 -readonly data/clark.db`) : `tasks` (statut, résultat), `steps`
  (chaque action d'un agent), `improvements` (auto-améliorations), `ideas`.
- **Page Santé** de l'interface : ses alertes viennent de `src/core/health.ts`.

## Avant tout redémarrage

Le service se relance avec `scripts/service.sh restart`, seulement si rien ne tourne :
`/api/state` sans tâche en cours ni accord en attente, et aucune ligne `running` ou `queued` dans `tasks`.
Une tâche coupée par un redémarrage repasse en `needs_check` (`src/core/recovery.ts`) : elle apparaît dans
À traiter, à relancer ou abandonner. Dis-le à l'utilisateur.

## 1. Des tâches échouent toutes pareil

**« Claude Code process exited with code 1 »**, souvent avec l'alerte « Claude n'est pas connecté ».

1. Vérifie la connexion depuis un terminal, avec le dossier de Clark :
   `CLAUDE_CONFIG_DIR="$PWD/data/claude-home" claude auth status --json` → `loggedIn`, `loginExpiresAt`.
2. Si elle dit connecté : l'alerte vient d'une vérification ratée sur le moment (`checkClaudeAuth`,
   `src/engines/claude-auth.ts`, qui lance `claude auth status`). Elle arrive surtout juste après un
   redémarrage ou une coupure réseau. Relance la vérification :
   `curl -s -X POST -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:4310' -d '{}' http://127.0.0.1:4310/api/engines/refresh`.
   Ne fais pas lancer `claude auth login` à l'utilisateur pour rien.
3. Si elle dit non connecté, ou si l'expiration est passée : là, l'utilisateur doit se reconnecter avec la
   commande que donne l'alerte. Il le fait lui-même : jamais un agent qui tape un identifiant.
4. Regarde aussi le réseau dans le journal autour des échecs : des `ENOTFOUND` ou
   `error sending request` (relecture du quota Codex) disent que le Mac était hors ligne.

Les tâches échouées ne repartent pas seules : l'utilisateur les relance depuis Clark.

## 2. Une tâche ou une routine figée

Une ligne `running` dans `tasks` dont la dernière étape (`steps.updated_at`) date de longtemps.

- La surveillance d'inactivité (`checkStalls`, `src/core/hub.ts`) couvre toutes les tâches en cours,
  après « Agent silencieux après » (Réglages, `CLARK_STALL_MINUTES`). Pour une tâche de fond (routine,
  tour de veille), elle ne laisse qu'une note discrète, sans alerte : l'utilisateur ne la voit pas forcément.
- Vérifie que l'agent vit encore (`pgrep -fl claude-agent-sdk`) et ce qu'il a fait en dernier (`steps`).
- Une routine en lecture seule peut être coupée par un redémarrage (voir plus haut) : elle repassera à son
  prochain créneau. Une tâche qui écrit : demande d'abord à l'utilisateur.

## 3. « Déployer » refuse une auto-amélioration

Les refus viennent de `deployImprovement` (`src/core/improve-deploy.ts`) et sont postés dans la
conversation. Le plus trompeur :

**« la version récupérée (…) ne contient pas le commit de fusion de la PR (…) »** : la fiche garde le SHA
du commit de fusion (`improvements.merge_commit`). Si l'historique de `main` a été réécrit depuis la
fusion, ce SHA n'existe plus.

1. Vérifie : `git cat-file -e <sha>^{commit}` échoue, et `git log --grep='(#<numéro>)' main` donne le
   nouveau commit de la même PR.
2. Corrige seulement cette fiche, en vérifiant d'abord que le nouveau commit est bien dans `origin/main`
   (`git merge-base --is-ancestor`), puis `UPDATE improvements SET merge_commit = '<nouveau>' WHERE id = … AND merge_commit = '<ancien>'`.
3. L'utilisateur réappuie sur Déployer. Clark redémarre puis observe 2 h, avec retour arrière automatique
   en cas de régression : ne redémarre pas Clark pendant cette observation (`improvements.watch_deadline`).

Les autres refus (« commit de fusion inconnu », « Une autre amélioration est déjà en observation »,
« git pull --ff-only impossible ») disent leur cause eux-mêmes.

## 4. L'interface ne se met plus à jour

Boutons qui restent grisés, carte qui ne change pas, alors que l'action a bien eu lieu.

1. Compare la page et le serveur : `/api/state` montre-t-il le bon état ? Si oui, le défaut est côté
   interface.
2. L'interface reçoit l'état par `/api/events` (`connect`, `src/web/app/17-mascotte-connexion.js`) et
   redessine chaque section. Cherche une condition qui saute le redessin : une saisie en cours, un panneau
   ouvert (`refuse-panel`). Un redessin sauté doit être rattrapé quand la saisie finit : la page Idées le
   fait avec `ideasStale` (`src/web/app/20-idees.js`), une nouvelle section doit faire pareil.
3. Reproduis dans la démo (skill `clark-tests`, section interface) avant de corriger.

En attendant un correctif, recharger la page débloque l'utilisateur.

## 5. Quota illisible

« échec de la relecture du quota Codex » : une ligne par cause, puis une au retour (`pollQuota`,
`src/engines/codex.ts`). `error sending request` = réseau. `account authentication required` = pas de
compte ChatGPT (normal avec OpenRouter seul : rien à relire).

## Le compte rendu

Le symptôme, ce que tu as vérifié (commandes et résultats), la cause, ce que tu as corrigé, et ce que
l'utilisateur doit faire lui-même. Si la cause n'est pas prouvée, dis-le.
