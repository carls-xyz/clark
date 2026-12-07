import assert from "node:assert/strict";
import { test } from "node:test";
import { changeDescription, verifiedLine } from "../src/dev/pr-body.ts";

/**
 * Texte d'une PR ouverte par Clark : le changement, sans ce que l'agent dit de son bac à sable (faux une fois
 * la PR ouverte), puis ce que Clark a vérifié sur ce commit, tiré des résultats enregistrés.
 */

// Le compte rendu de la tâche #38 (PR #18 du portfolio), tel que l'agent l'a écrit.
const PR18 = `J’ai ajouté la section « Tests » juste après « Lancer en local » dans le \`README.md\`. Elle indique de lancer \`npm test\`. Seul ce fichier a été modifié, et j’ai vérifié l’emplacement de l’ajout.

Le bac à sable a empêché l’exécution des tests et de la vérification TypeScript, ainsi que l’accès aux métadonnées Git. La modification reste dans la copie de travail. La PR reste à ouvrir après les vérifications hors du bac à sable.

BILAN : réussi`;

test("PR #18 : les phrases sur le bac à sable, git et « la PR reste à ouvrir » disparaissent, le changement reste", () => {
  const out = changeDescription(PR18);
  assert.equal(out, "J’ai ajouté la section « Tests » juste après « Lancer en local » dans le `README.md`. Elle indique de lancer `npm test`. Seul ce fichier a été modifié, et j’ai vérifié l’emplacement de l’ajout.");
  assert.doesNotMatch(out, /bac à sable|PR reste à ouvrir|copie de travail|BILAN/);
});

test("un changement qui parle de GitHub, d'une branche ou d'un push reste intact", () => {
  const text = "La carte d'activité GitHub se met à jour dès le push.\n\n- Le menu affiche la branche courante.\n- Les fichiers style.css et index.html sont touchés.";
  assert.equal(changeDescription(text), text);
});

test("une puce vidée de son texte disparaît avec elle ; rien d'utile : chaîne vide (la consigne prend le relais)", () => {
  assert.equal(changeDescription("- Titre corrigé.\n- Je n'ai pas pu lancer les tests dans le bac à sable."), "- Titre corrigé.");
  assert.equal(changeDescription("Le réseau est coupé dans le bac à sable.\nBILAN : réussi"), "");
});

test("vérifié : seulement ce qui a tourné sur cette version (tests, aperçu, relecture croisée)", () => {
  const name = (e: string) => (e === "claude" ? "Claude" : "Codex");
  const t = { rounds: 2, reviewer: "claude", review_state: "approved", tests: JSON.stringify({ ok: true, round: 2, steps: [{ command: "npm test", ok: true }] }), preview: JSON.stringify({ ready_round: 2 }) };
  assert.equal(verifiedLine(t, name), "Vérifié par Clark sur ce commit : `npm test` réussi, aperçu démarré, relecture croisée approuvée par Claude.");
  // Une retouche après les contrôles : ils ne valent plus pour ce commit.
  assert.equal(verifiedLine({ ...t, rounds: 3, review_state: null }, name), null);
  assert.equal(verifiedLine({ ...t, tests: JSON.stringify({ ok: false, round: 2, steps: [{ command: "npm test" }, { command: "npm run build" }] }), preview: null, reviewer: null }, name), "Vérifié par Clark sur ce commit : `npm test`, `npm run build` en échec.");
});
