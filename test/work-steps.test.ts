import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Le script des étapes repliées, évalué avec le strict nécessaire autour (pas de navigateur).
function load() {
  const src = readFileSync(new URL("../src/web/app/37-etapes.js", import.meta.url), "utf8");
  const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const stub = { addEventListener() {} };
  const activityStep = (s: { text: string; status: string }) => `<li data-status="${s.status}">${esc(s.text)}</li>`;
  const run = new Function("esc", "document", "activityStep", "activityWho", "CHEVRON", "state", "renderThread", `${src}; return { workPhrase, workBlock, workFirsts, workData };`);
  return run(esc, stub, activityStep, (r: { agent: string }) => r.agent, "›", { running: [] }, () => {}) as {
    workPhrase: (steps: unknown[]) => string;
    workBlock: (taskId: number, convId: number) => string;
    workFirsts: (messages: unknown[]) => Set<number>;
    workData: Map<number, unknown>;
  };
}

const step = (id: number, kind: string, status = "done", effect = "read", text = `étape ${id}`) => ({ id, kind, status, effect, text, at: "", output: false, selfApproved: false });

test("étapes : le résumé dit ce qui a été fait, par familles d'actions", () => {
  const w = load();
  assert.equal(w.workPhrase([step(1, "web"), step(2, "web"), step(3, "web"), step(4, "commande", "done", "write")]), "3 pages consultées · 1 commande");
  assert.equal(w.workPhrase([step(1, "fichier"), step(2, "fichier", "done", "write")]), "1 fichier lu · 1 fichier modifié");
});

test("étapes : replié par défaut, les erreurs et un tour interrompu se voient sans déplier", () => {
  const w = load();
  const byTask = new Map([
    [5, { round: { id: 5, status: "done", steps: [step(1, "web"), step(2, "commande", "error", "write")] }, missions: [] }],
    [6, { round: { id: 6, status: "failed", steps: [step(3, "fichier", "running", "write")] }, missions: [{ id: 7, agent: "Mousse", status: "done", steps: [step(4, "web")] }] }],
  ]);
  w.workData.set(1, { key: "k", byTask });
  const ok = w.workBlock(5, 1);
  assert.match(ok, /<details class="work" data-work="5"/);
  assert.doesNotMatch(ok, /<details[^>]* open/);
  assert.match(ok, /1 erreur/);
  const stopped = w.workBlock(6, 1);
  assert.match(stopped, /Interrompu/);
  assert.match(stopped, /data-status="unknown"/, "plus d'étape « en cours » dans un tour fini");
  assert.match(stopped, /Mousse · mission/);
  assert.equal(w.workBlock(99, 1), "", "rien sans relevé");
});

test("étapes : le résumé va sur la première réponse du tour, ou sur sa note s'il n'y a pas de réponse", () => {
  const w = load();
  const firsts = w.workFirsts([
    { id: 1, role: "user", taskId: 5 },
    { id: 2, role: "clark", taskId: 5 },
    { id: 3, role: "clark", taskId: 5 },
    { id: 4, role: "system", taskId: 6 },
    { id: 5, role: "system", taskId: 6 },
  ]);
  assert.deepEqual([...firsts].sort(), [2, 4]);
});
