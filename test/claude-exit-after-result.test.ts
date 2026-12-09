// Fiche d'auto-amélioration « Tâches en échec à répétition » (source task, signature 02fa988a2e,
// exemple « Tâche en échec : échec (erreur en cours de route) ») : étiquette `chat`, raison
// « Claude Code process exited with code 1 », sans texte d'erreur après.
//
// Chemin mesuré : le SDK Claude (ProcessTransport.readMessages) rend D'ABORD tous les messages du
// processus, dont le `result` qui dit l'erreur réelle (is_error, arrêt avant la fin…), PUIS, quand le
// processus se termine avec un code non nul, lève « Claude Code process exited with code 1 ». Clark
// prenait cette levée pour une erreur en cours de route (failMidRun) : le vrai message était perdu, et
// toutes ces erreurs différentes s'additionnaient sous une seule signature.
//
// PORTÉE : le correctif couvre la sortie APRÈS le résultat. La signature ne distingue pas cet ordre
// (le code de sortie est normalisé) : une sortie AVANT tout résultat (vrai plantage du processus) donne
// toujours 02fa988a2e, et c'est voulu (cf. « sortie non nulle SANS résultat »). Les traces des cinq
// occurrences observées (1 le 8 décembre, 4 le 9) n'étaient pas lisibles au moment du correctif : leur
// attribution au cas « après le résultat » reste À VÉRIFIER. Après déploiement, le journal dit
// « sortie du processus Claude (code N) après le résultat, résultat gardé » pour chaque cas couvert ;
// toute nouvelle occurrence de 02fa988a2e est donc une sortie sans résultat, à diagnostiquer à part.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { Config } from "../src/config.ts";
import { executeTask } from "../src/core/agent.ts";
import { OWNER_CHAT } from "../src/core/hub.ts";
import { improveSources, ImproveStore, recordSignatures } from "../src/core/improve.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 50, briefHour: null };

const SIG = "02fa988a2e";
const EXIT = "Claude Code process exited with code 1";

/** Le SDK tel qu'il se comporte : le `result` d'abord, puis la levée à la sortie du processus. */
const exitAfterResult = (result: Record<string, unknown> | null, error: unknown = new Error(EXIT)) =>
  (() =>
    (async function* () {
      yield { type: "system", subtype: "init", session_id: "s-exit" } as any;
      if (result) yield { type: "result", total_cost_usd: 0, session_id: "s-exit", ...result } as any;
      throw error;
    })()) as unknown as typeof query;

// Raisons expurgées : aucune vraie donnée, aucun contenu de page.
const RESULTS: Record<string, unknown>[] = [
  { subtype: "success", is_error: true, result: "API Error: 500 erreur interne (exemple)" },
  { subtype: "error_during_execution", is_error: true },
  { subtype: "error_max_turns", is_error: true },
];

async function run(store: Store, journal: TaskJournal, result: Record<string, unknown> | null, opts: { error?: unknown; before?: (id: number) => void } = {}) {
  const id = journal.create(OWNER_CHAT, "chat", "x");
  opts.before?.(id);
  const r = await executeTask({ config, store, journal, query: exitAfterResult(result, opts.error) }, id, { prompt: "x", resume: undefined, mode: "new", approve: async () => false });
  return { id, r };
}

test("02fa988a2e : le calcul de signature est stable — c'est bien « chat » + sortie du processus Claude", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  journal.finish(id, "failed", `Je me suis arrêté sur une erreur (${EXIT}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`, 0);
  store.db.prepare("UPDATE tasks SET updated_at = '2026-12-09 09:00:00' WHERE id = ?").run(id);
  const sources = improveSources({ db: store.db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }) as any, stalled: () => [] });
  const [x] = sources.tasks(new Date("2026-12-09T20:00:00Z"));
  assert.equal(x.signature, SIG);
  assert.equal(x.example, "Tâche en échec : échec (erreur en cours de route)");
});

test("sortie non nulle APRÈS le résultat : la tâche garde le vrai résultat, pas « erreur en cours de route »", async () => {
  for (const result of RESULTS) {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const { id, r } = await run(store, journal, result);
    assert.equal(r.status, "failed");
    assert.doesNotMatch(r.text, /^Je me suis arrêté sur une erreur/, `résultat ${String(result.subtype)} masqué par la sortie du processus`);
    assert.equal(journal.get(id)!.result, r.text);
  }
  // Une réponse réussie suivie d'une sortie non nulle reste une réponse.
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const { r } = await run(store, journal, { subtype: "success", is_error: false, result: "fait" });
  assert.deepEqual([r.status, r.text], ["done", "fait"]);
});

test("sortie non nulle SANS résultat : toujours une erreur en cours de route (rien ne change)", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const { r } = await run(store, journal, null);
  assert.equal(r.status, "failed");
  assert.equal(r.text, `Je me suis arrêté sur une erreur (${EXIT}). Aucune écriture n'était en cours : tu peux renvoyer ta demande.`);
});

test("après le résultat, toute AUTRE exception reste une erreur en cours de route", async () => {
  for (const error of [new Error("disque plein (exemple)"), "pas une Error (exemple)", new Error(`${EXIT} et autre chose`)]) {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const { r } = await run(store, journal, RESULTS[0], { error });
    assert.equal(r.status, "failed");
    assert.match(r.text, /^Je me suis arrêté sur une erreur \(/, `exception ${String(error)} absorbée à tort`);
  }
  // La sortie avec un extrait de stderr reste reconnue (seul le code est lu).
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const { r } = await run(store, journal, RESULTS[0], { error: new Error(`${EXIT}. stderr: trace factice`) });
  assert.match(r.text, /^Erreur de l'API/);
});

test("après le résultat, une écriture encore incertaine garde needs_check (vérification avant reprise)", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const before = (id: number) => journal.recordStep({ taskId: id, toolUseId: "w-1", tool: "Write", input: { file_path: "/ws/note.md" }, tier: "auto", status: "running" });
  const { r } = await run(store, journal, { subtype: "success", is_error: false, result: "fait" }, { before });
  assert.equal(r.status, "needs_check");
  assert.match(r.text, /^Je me suis arrêté sur une erreur \(Claude Code process exited with code 1\)\.\n\nCette écriture a peut-être déjà eu lieu/);
});

test("journal : la sortie après le résultat n'écrit qu'un libellé fixe et le code, rien du message brut", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const logged: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  try {
    await run(store, journal, RESULTS[0], { error: new Error("Claude Code process exited with code 1. stderr: jeton-factice-xyz") });
  } finally {
    console.warn = warn;
  }
  const line = logged.find((l) => /après le résultat/.test(l));
  assert.ok(line);
  assert.match(line!, /sortie du processus Claude \(code 1\) après le résultat, résultat gardé$/);
  assert.doesNotMatch(logged.join("\n"), /jeton-factice|stderr/);
});

test("02fa988a2e : cinq sorties APRÈS le résultat, les 8 et 9 décembre, ne produisent plus d'occurrence ; l'historique (1, 4) reste intact", async () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const improve = new ImproveStore(store.db);
  // Historique déjà en base : 0 du 3 au 7 (pas de ligne), 1 le 8, 4 le 9.
  improve.record("2026-12-08", "task", SIG, 1, "Tâche en échec : échec (erreur en cours de route)");
  improve.record("2026-12-09", "task", SIG, 4, "Tâche en échec : échec (erreur en cours de route)");
  const rowsOf = () => store.db.prepare("SELECT day, count, example FROM improve_signatures WHERE signature = ? ORDER BY day").all(SIG);
  const rows0 = rowsOf();
  // Les mêmes échecs rejoués : 1 le 8 décembre, 4 le 9, causes variées.
  const plan: [string, Record<string, unknown>][] = [
    ["2026-12-08 10:00:00", RESULTS[0]],
    ["2026-12-09 08:00:00", RESULTS[0]],
    ["2026-12-09 10:00:00", RESULTS[1]],
    ["2026-12-09 12:00:00", RESULTS[2]],
    ["2026-12-09 14:00:00", RESULTS[0]],
  ];
  for (const [at, result] of plan) {
    const { id } = await run(store, journal, result);
    store.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(at, id);
  }
  const sources = improveSources({ db: store.db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }) as any, stalled: () => [] });
  // Ce que produit le scénario, AVANT rangement (le rangement garde le maximum du jour : il masquerait une récidive).
  const produced = sources.tasks(new Date("2026-12-09T20:00:00Z"));
  assert.equal(produced.reduce((n, x) => n + x.count, 0), 5, "les cinq échecs sont bien relevés");
  assert.deepEqual(produced.filter((x) => x.signature === SIG), [], "la signature 02fa988a2e ne réapparaît plus, ni le 8 ni le 9");
  assert.ok(produced.every((x) => !x.example.endsWith("(erreur en cours de route)")), "aucune « erreur en cours de route »");
  for (const now of [new Date("2026-12-08T20:00:00Z"), new Date("2026-12-09T20:00:00Z")]) recordSignatures(improve, sources, now);
  assert.deepEqual(rowsOf(), rows0, "historique 02fa988a2e intact (1 le 8, 4 le 9)");
});
