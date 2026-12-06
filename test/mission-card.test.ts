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

test("carte prête à relire : livré, contrôles de cette version, ce qui ne compte plus, action principale et liens", () => {
  const ui = load({ dev: { tasks: [] } });
  (globalThis as any).location ??= { hostname: "127.0.0.1" };
  const review = {
    delivered: "Le menu s'ouvre en plein écran sur mobile.",
    version: "tour 2 (après 1 tour précédent)",
    checks: [
      { key: "tests", label: "Tests", state: "todo", text: "pas encore relancés sur cette version", url: null },
      { key: "apercu", label: "Aperçu", state: "todo", text: "pas encore démarré sur cette version", url: null },
    ],
    stale: ["Tests réussis sur le tour 1", "Aperçu démarré au tour 1"],
    left: [],
    decision: "Regarde l'aperçu de cette version, puis relis le diff et accepte, ou demande une retouche.",
    primary: { label: "Voir l'aperçu", href: "#dev/7", external: false, action: "preview" },
    links: [{ label: "Relire le diff", href: "#dev/7/diff", external: false }, { label: "Journal", href: "#dev/7/journal", external: false }],
    hold: null,
  };
  const html = ui.missionCard(task({ mission: mission({ verdict: "à vérifier", review }) }));
  assert.match(html, /Livré<\/span> Le menu s&#39;ouvre en plein écran sur mobile\./);
  assert.match(html, /Contrôles de la version proposée <span class="quiet">· tour 2/);
  assert.match(html, /data-state="todo"><span class="mission-proof-state">à vérifier<\/span><span>Tests : pas encore relancés/);
  assert.match(html, /Ne comptent pas pour cette version : Tests réussis sur le tour 1 ; Aperçu démarré au tour 1\./);
  assert.match(html, /data-mission-preview="7">Voir l&#39;aperçu</);
  assert.match(html, /href="#dev\/7\/diff">Relire le diff</);
  assert.match(html, /Demander une retouche/);

  const held = ui.missionCard(task({ status: "accepted", mission: mission({ verdict: "accepté", review: { ...review, stale: [], hold: "laisse-la ouverte pour ma relecture", primary: { label: "Relire le diff", href: "https://github.com/x/y/pull/17/files", external: true }, links: [] } }) }));
  assert.match(held, /PR laissée ouverte pour ta relecture : Clark ne la fusionne pas\./);
  assert.match(held, /class="btn primary" href="https:\/\/github.com\/x\/y\/pull\/17\/files" target="_blank" rel="noreferrer noopener">Relire le diff</);
});
