import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Le script des cartes de mission, évalué avec le strict nécessaire autour (pas de navigateur).
function load(state: unknown) {
  const src = readFileSync(new URL("../src/web/app/38-mission.js", import.meta.url), "utf8");
  const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const stub = { addEventListener() {} };
  const run = new Function("state", "esc", "document", "CHEVRON", "render", "post", `${src}; return { missionCard, missionSummary, missionPreview, missionMentions, missionAsk };`);
  return run(state, esc, stub, "›", () => {}, async () => ({})) as {
    missionCard: (t: unknown) => string;
    missionSummary: (t: unknown) => string;
    missionPreview: (t: unknown) => string;
    missionMentions: (m: unknown[]) => Map<number, number[]>;
    missionAsk: Map<number, string>;
  };
}

const mission = (over = {}) => ({ verdict: "terminé", headline: "2 fichiers modifiés (+4 −1) · vérifié : tests réussis", done: ["2 fichiers modifiés (+4 −1)", "tests réussis"], todo: [], blocked: null, expected: "Relis le diff et accepte, ou demande une retouche.", ...over });
const task = (over = {}) => ({ id: 7, title: "Pied de page", project: "site", status: "review", thread: [], previewChecks: [], mission: mission(), ...over });

test("carte de mission : ce qui a changé, l'état de la vérification, l'action attendue, le détail à portée de clic", () => {
  const ui = load({ dev: { tasks: [] } });
  const html = ui.missionCard(task());
  assert.match(html, /data-tone="ok">terminé</);
  assert.match(html, /2 fichiers modifiés \(\+4 −1\) · vérifié : tests réussis/);
  assert.match(html, /À toi :<\/strong> Relis le diff/);
  assert.match(html, /Le détail/);
  assert.match(html, /Poser une question/);
  assert.match(html, /Demander une retouche/);
  assert.doesNotMatch(html, /data-mission-resume/, "rien à reprendre");
});

test("carte de mission : bloquée, « Reprendre » est en premier ; en cours, pas de retouche", () => {
  const ui = load({ dev: { tasks: [] } });
  const blocked = ui.missionCard(task({ status: "failed", mission: mission({ verdict: "bloqué", expected: "Connecte-toi à Vercel, puis écris « reprends » dans le fil.", blocked: { cause: "connexion Vercel", need: "connecte-toi", remaining: ["le lien Personnel"] } }) }));
  assert.match(blocked, /data-mission-resume="7">Reprendre/);
  assert.match(blocked, /Il restait/);
  const working = ui.missionCard(task({ status: "working", mission: mission({ verdict: "en cours", expected: null }) }));
  assert.match(working, /Rien ne t'attend : il travaille/);
  assert.doesNotMatch(working, /Demander une retouche/);
});

test("carte de mission : la question et la retouche disent leur conséquence", () => {
  const ui = load({ dev: { tasks: [] } });
  ui.missionAsk.set(7, "question");
  assert.match(ui.missionCard(task()), /sans toucher au code/);
  ui.missionAsk.set(7, "retouche");
  assert.match(ui.missionCard(task()), /Il modifie la copie de la tâche ; tu relis ensuite la nouvelle version/);
});

test("carte de mission : sous le dernier message qui cite la tâche, une seule fois", () => {
  const ui = load({ dev: { tasks: [task()] } });
  const map = ui.missionMentions([
    { id: 1, role: "clark", text: "Je m'y mets : tâche dev #7 sur site." },
    { id: 2, role: "user", text: "et la tâche dev #7 ?" },
    { id: 3, role: "clark", text: "La tâche de code #7 est prête." },
    { id: 4, role: "clark", text: "Tâche dev #99 inconnue." },
  ]);
  assert.deepEqual([...map], [[3, [7]]]);
});

test("aperçu dans la fiche : bloqué, la raison, ce qui débloque, « Reprendre les contrôles » ; fini, le bilan en trois états", () => {
  const ui = load({ dev: { tasks: [] } });
  const blocked = ui.missionPreview(task({ previewChecks: [{ id: 1, url: "https://a.vercel.app/", status: "blocked", reason: "connexion Vercel", unblock: "connecte-toi, puis écris « reprends »", checks: [{ label: "Date", state: "todo", note: null }] }] }));
  assert.match(blocked, /Bloqué :<\/strong> connexion Vercel/);
  assert.match(blocked, /Reprendre les contrôles/);
  const done = ui.missionPreview(task({ previewChecks: [{ id: 1, url: "https://a.vercel.app/", status: "done", reason: null, unblock: null, checks: [{ label: "Date", state: "passed", note: null }, { label: "Lien", state: "anomaly", note: "404" }, { label: "Mobile", state: "unverifiable", note: null }] }] }));
  assert.match(done, /passé<\/span><span>Date/);
  assert.match(done, /anomalie<\/span><span>Lien <span class="quiet">— 404/);
  assert.match(done, /invérifiable<\/span><span>Mobile/);
  assert.match(ui.missionPreview(task()), /Lancer la vérification/);
});
