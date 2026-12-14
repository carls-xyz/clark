---
name: clark-tests
description: >-
  Tester un changement du dépôt Clark et en rendre compte honnêtement. À lire avant d'écrire ou de lancer
  des tests dans ce dépôt, avant de dire « les tests passent », et quand un test échoue sans rapport
  apparent avec le changement. S'appuie sur AGENTS.md, test-support/clean-env.ts, package.json et les
  tests existants.
---

# Tester Clark

Un résultat de test ne vaut que pour la version sur laquelle il a tourné. Tout le reste en découle.

## 1. Noter la version avant de lancer

```bash
git rev-parse HEAD            # la version testée
git status --short            # rien en cours qui ne soit dans ce commit
```

Relance les tests si le moindre fichier change après coup, même une retouche de commentaire. Un vert obtenu
avant une retouche ne prouve rien sur la retouche. Dans ton compte rendu, donne le SHA testé.

## 2. Les commandes

```bash
npm run typecheck                                                        # tsc --noEmit
TZ=Europe/Paris node --import ./test-support/clean-env.ts --test test/x.test.ts            # un fichier
TZ=Europe/Paris node --import ./test-support/clean-env.ts --test --test-name-pattern="…" test/x.test.ts
TZ=Europe/Paris node --import ./test-support/clean-env.ts --test --test-concurrency=2 test/  # la suite
```

- **Le fuseau est obligatoire** (`TZ=Europe/Paris`) : des tests de dates et d'agenda en dépendent.
- **`clean-env.ts` efface tous les réglages `CLARK_*`** et pointe `.env` vers un fichier vide. Un test qui
  a besoin d'un réglage le pose lui-même (`process.env.CLARK_OWNER_NAME = "Camille"`) et le retire après.
  Ne compte jamais sur le `.env` de l'utilisateur.
- **Un test qui écrit des fichiers** pointe son dossier avec la variable prévue (`CLARK_SKILLS_DIR`,
  `CLARK_COMMANDS_DIR`, `CLARK_DEMO_DB`…) vers un dossier temporaire, jamais vers le dépôt.

## 3. La suite complète sur le Mac de l'utilisateur

Le Mac a 8 Go de mémoire. La suite complète (plus de 900 tests) le sature :

- Lance-la **seule** : pas de deuxième instance de Clark, pas de démo, pas d'autre suite en même temps.
- Avec `--test-concurrency=2`, en arrière-plan, la sortie dans un fichier.
- Elle peut faire relancer le service Clark par sa surveillance si le Mac étouffe : ne la lance pas
  pendant qu'une tâche importante tourne.

## 4. Un test qui échoue

Avant de conclure à un bug :

1. **Relance-le seul** (`--test-name-pattern`). Un test lent (plusieurs secondes, des tâches en
   parallèle, un navigateur) peut échouer sous la charge et passer seul.
2. **S'il échoue seul, lance-le sur `main`**, dans une copie de travail à part
   (`git worktree add ../clark-original origin/main`). S'il échoue aussi sur `main`, l'échec existait
   avant ton changement : dis-le, avec son nom, au lieu de le corriger en douce ou de le cacher.
3. **S'il échoue seulement avec ton changement**, c'est ton changement.

Les tests qui lancent Chrome (`test/extension-e2e.test.ts`) dépendent de la machine : leur échec ne dit
rien de ton code tant qu'il se reproduit sur `main`.

## 5. Écrire un test

- **Il doit échouer quand le comportement casse.** Change mentalement le code (inverse une condition,
  retire une ligne) : le test doit passer au rouge. Vérifie la valeur exacte, pas seulement « pas d'erreur ».
- **Base en mémoire** : `new Store(":memory:")`, puis `createHub(…)` comme dans `test/openrouter.test.ts`.
- **Moteur Codex simulé** : la fonction `fakeCodex` de `test/openrouter.test.ts` (ou `test/codex.test.ts`)
  répond aux requêtes selon un scénario et garde tout ce que Clark envoie. Pas de vrai moteur, pas de réseau.
- **Un refus se teste aussi** : un accord refusé, une réponse `"no"`, un accès en lecture seule. AGENTS.md
  l'exige pour tout changement de règle, d'accord ou de sécurité.
- Données déterministes : pas d'heure réelle sans fuseau fixé, pas de hasard, pas de réseau.

## 6. L'interface (`src/web/app/*.js`)

Le dépôt n'a pas d'outil pour simuler un navigateur dans les tests. Un changement d'interface se vérifie
dans la démo, qui a sa propre base et ses fausses données :

```bash
TMPDIR=/tmp/demo CLARK_WEB_PORT=4641 CLARK_PREVIEW_PORT=4645 CLARK_DEMO_DB=/tmp/demo/demo.db node scripts/demo.ts --reset
```

Reproduis d'abord le geste qui posait problème, puis vérifie qu'il marche, en lisant l'état réel
(`/api/state`) et la page. Dis clairement que la vérification s'est faite à la main, dans la démo.

## 7. Le compte rendu

- Le SHA testé, les commandes lancées, le nombre de tests et d'échecs.
- Chaque échec restant, avec ce que tu as vérifié (seul, sur `main`) et ta conclusion.
- Ce qui n'a pas pu être vérifié, et pourquoi.

Jamais « tout passe » sans ces chiffres.
