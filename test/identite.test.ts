import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = (name: string) => readFileSync(new URL("../src/web/app/" + name + ".js", import.meta.url), "utf8");
const escapeText = (s: string) => String(s).replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const stub = { addEventListener() {} };
const conversation = source("01-conversation");
const questions = conversation.slice(conversation.indexOf("function questionPreview"), conversation.indexOf("function renderPost"));

test("question longue : lire avant de choisir, original disponible, aperçu borné", () => {
  const render = new Function("esc", "md", "sprite", "roleOfName", questions + ";return renderQuestion")(escapeText, escapeText, () => "", () => "");
  const q = { id: 12, question: "Écrire dans la fiche ?\n\n## Suivi\n" + "x".repeat(300) + "<script>", options: ["Oui", "Non"] };
  const html = render(q);
  assert.match(html, /Lire la demande et répondre/);
  assert.match(html, /Texte original/);
  assert.doesNotMatch(html, /<script>/);
  assert.ok(html.indexOf("question-reading") < html.indexOf("data-option"));
  assert.ok(html.lastIndexOf("</details>") > html.indexOf("question-free"));
  assert.doesNotMatch(render({ ...q, question: "Quel ton ?" }), /question-reading/);
});

test("bandeau : accès à la question, aucune validation implicite, place rendue à la lecture", () => {
  const state = { questions: [{ id: 4, question: "Une décision ?\n" + "x".repeat(500) }], approvals: [{ id: "a", summary: "Commande :\nA\nB" }] };
  let reading = false;
  const card = { getBoundingClientRect: () => ({ top: 100, bottom: 700 }), querySelector: (sel: string) =>
    sel.includes("[open]") ? reading : { getBoundingClientRect: () => ({ top: 610, bottom: 650 }) } };
  const thread = { ...stub, querySelector: () => card, getBoundingClientRect: () => ({ top: 0, bottom: 600 }) };
  const run = new Function("state", "esc", "CSS", "thread", "document", "window", "view", "pastId", questions + source("36-bandeau-accord") + ";return {askBarItems,askBarHtml,askCardVisible,offscreenAsks}");
  const b = run(state, escapeText, { escape: escapeText }, thread, stub, stub, "chat", null);
  const [approval, q] = b.askBarItems();
  assert.equal(q.line, "Une décision ?");
  assert.match(b.askBarHtml(q, 1, 2), /Voir la question/);
  for (const item of [approval, q]) assert.doesNotMatch(b.askBarHtml(item, 0, 1), /data-answer="ok"/);
  assert.equal(b.askCardVisible(q), false);
  assert.equal(b.offscreenAsks().length, 2);
  reading = true;
  assert.equal(b.offscreenAsks().length, 0);
  assert.equal(b.askCardVisible(q), true);
});

test("journal : regroupe par tâche, sépare les jours et garde les notes isolées", () => {
  const { groupNotes: group, journalExcerpt } = new Function("$", "parseDate", source("22-activite-notes") + ";return {groupNotes,journalExcerpt}")(() => stub, (d: string) => new Date(d));
  assert.equal(journalExcerpt("## Bilan **fait** [PR](https://example.org)"), "Bilan fait PR");
  const notes = [{ taskId: 7 }, { taskId: 2 }, { taskId: 7 }, { id: 4 }, { id: 5 },
    ...["2026-01-03", "2026-01-03", "2026-01-02"].map(at => ({ at, category: "sante" }))];
  assert.deepEqual(group(notes).map((g: unknown[]) => g.length), [2, 1, 1, 1, 2, 1]);
});

test("panneau : aucune promesse de PR pour un audit sans changement, conserve les liens existants", () => {
  const panel = new Function("$", "matchMedia", "state", "esc", "devLive", "sideLabel", "devStatus",
    "const localStorage = {getItem: () => null};" + source("40-panneau-tache") + ";return taskPanelHtml")(() => stub, () => ({ matches: true }), {}, escapeText, () => "", () => "Claude", {});
  const task = { id: 1, status: "accepted", project: "demo", rounds: 1 };
  assert.doesNotMatch(panel(task), /après acceptation|>PR</);
  assert.match(panel({ ...task, tests: { ok: true, round: 0 } }), /version précédente/);
  assert.match(panel({ ...task, commit: "abc" }), /pas encore ouverte/);
  assert.match(panel({ ...task, pr: "https://github.com/x/y/pull/42" }), /#42/);
});
