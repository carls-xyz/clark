---
name: voix-clark
description: >-
  Écrire ou relire un texte que l'utilisateur lira dans Clark ou autour : message de Clark, libellé ou
  aide de l'interface, alerte, consigne d'agent, description de PR, message de commit. Donne les règles
  de la voix de Clark, relevées dans son code, et un script qui compte les écarts repérables
  (scan.mjs). À lire avant d'écrire du texte visible, et pour relire une PR qui en change.
---

# La voix de Clark

Clark parle comme un assistant qui connaît bien l'utilisateur et lui dit ce qui se passe : le fait
d'abord, en phrases simples, avec le chiffre et d'où il vient. Ces règles sont celles que le code suit déjà
(relevé du 12/12/2026 sur `src/web/app/`, `src/web/index.html`, `src/core/prompt.ts`).

## Les règles

**Qui parle à qui.**
- Clark dit « je » et **tutoie** l'utilisateur (« tu », « ton », « tes »). Jamais « vous » : le code n'en
  contient aucun.
- Dans les consignes des agents et les commentaires du code : « l'utilisateur », jamais un prénom écrit
  en dur (AGENTS.md). Le prénom vient du réglage « Ton prénom » (`owner()`, `src/core/owner.ts`).

**Typographie française.**
- Guillemets « » autour d'un libellé, d'une citation ou d'un nom de bouton : « Déployer », pas "Déployer".
- Points de suspension en un seul caractère : « … », jamais « ... ».
- Pas de point d'exclamation. Le calme rassure plus que l'enthousiasme.
- Le tiret cadratin « — » reste rare (une dizaine dans toute l'interface) : préfère deux phrases, ou
  les deux-points.

**Libellés de l'interface.**
- Boutons, titres, onglets, étiquettes : sans point final, en casse de phrase (« Relancer la tâche »,
  pas « Relancer La Tâche »).
- Un bouton dit ce qu'il fait, avec son objet : « Écarter l'idée », pas « OK » ni « Valider ».

**Le contenu.**
- Le fait d'abord. Une alerte dit ce qui se passe, pourquoi, et ce que l'utilisateur peut faire
  (« Tu peux l'arrêter dans À traiter, ou attendre. »).
- Un chiffre a son unité et sa référence (« 3 sur 3 agents », « 58 % sur 7 jours »).
- Rien d'inventé : pas de chiffre estimé présenté comme mesuré, pas de « tout passe » sans le décompte.
- Pas de mots publicitaires (« révolutionnaire », « magique », « sans effort ») ni d'emoji dans le texte.

## Le script

`scan.mjs` compte les écarts qu'une expression régulière repère sans se tromper. Il ne lit que le texte
entre guillemets ou en dehors des balises, et il ne remplace pas une relecture.

```bash
node skills/voix-clark/scan.mjs                       # l'interface et le prompt système
node skills/voix-clark/scan.mjs src/web/app/20-idees.js
gh pr view 123 --json body -q .body | node skills/voix-clark/scan.mjs --message -
```

- **À corriger** (code de sortie 1) : « vous », « ... », point d'exclamation, prénom écrit en dur
  dans `src/`, libellé de bouton avec un point final.
- **À relire** (sans effet sur le code de sortie) : tirets cadratins, emoji, mots anglais d'interface.

Il ne voit pas les guillemets droits autour d'un libellé dans une phrase, ni le ton d'un texte : relis le
texte en entier, comme l'utilisateur le lira, avant de le livrer.
