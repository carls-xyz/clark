import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { canActAlone, decisionsOf, MEMORY_MAX_PER_DAY, safeCorrection, startAutonomy, sweepProposals, undoDecision } from "../src/core/autonomy.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { buildSystemPrompt, memoryRule } from "../src/core/prompt.ts";
import { maintainMemory, parseClashes } from "../src/memory/maintenance.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * Mémoire plus autonome : rappel ciblé par tâche, « Clark confirme » fiable (plafond à part, propositions de
 * la nuit reprises le matin), corrections sûres sans Charles, entretien hebdomadaire.
 */

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
afterEach(() => {
  delete process.env.CLARK_AUTO_SOUVENIRS;
  delete process.env.CLARK_AUTO_MAX;
});

/** Mardi 19 novembre 2026 : 15 h et 23 h 30 à Paris. */
const DAY = new Date("2026-11-19T14:00:00Z");
const NIGHT = new Date("2026-11-19T22:30:00Z");

function setup(clock: { now: Date } = { now: DAY }, judge?: (p: string) => Promise<string>) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (_d, taskId) => {
    journal.finish(taskId, "done", "ok", 0);
    return { text: "ok", costUsd: 0, status: "done" as const };
  }) as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute }, ...(judge ? { judge } : {}) } as any);
  const stop = startAutonomy(hub, () => clock.now);
  const said = () => conversation.messagesOf(conversation.current(OWNER_CHAT)).map((m) => m.text).join("\n");
  return { store, conversation, hub, stop, said };
}

const confirmed = (store: Store, content: string, extra: Record<string, unknown> = {}) => {
  const r = store.propose({ kind: "fact", content, source: "test", ...extra } as any) as { id: number };
  store.confirm(r.id);
  return r.id;
};

test("rappel ciblé : les souvenirs liés à la demande entrent dans le prompt, en plus des plus importants", () => {
  const store = new Store(":memory:");
  for (let i = 0; i < 16; i++) confirmed(store, `Préférence numéro ${i} : écrire court`, { kind: "preference", importance: 5 });
  const target = confirmed(store, "Le portfolio est déployé sur Vercel, projet carls-xyz", { importance: 1 });
  const without = buildSystemPrompt(store, "/nope", DAY);
  assert.doesNotMatch(without, /déployé sur Vercel/, "hors des 15 plus importants");
  const withFocus = buildSystemPrompt(store, "/nope", DAY, "Vérifie le déploiement Vercel du portfolio");
  assert.match(withFocus, /## Souvenirs liés à cette demande[\s\S]*déployé sur Vercel/);
  assert.equal(store.get(target)!.use_count, 0, "un rappel automatique ne compte pas comme un usage");
});

test("règle de mémoire : elle suit le réglage, la réponse de l'outil dit si c'est retenu", () => {
  assert.match(memoryRule(), /Tu ne retiens rien seul/);
  process.env.CLARK_AUTO_SOUVENIRS = "lui";
  assert.match(memoryRule(), /L'utilisateur t'a laissé confirmer seul/);
  assert.doesNotMatch(buildSystemPrompt(new Store(":memory:"), "/nope", DAY), /Tu ne retiens rien seul/);
});

test("plafonds : les souvenirs ont le leur, ils n'épuisent plus celui des autres décisions", () => {
  const store = new Store(":memory:");
  const d = decisionsOf(store.db);
  process.env.CLARK_AUTO_MAX = "3";
  for (let i = 0; i < 8; i++) d.add({ kind: "souvenir", title: `s${i}`, reason: "r", refType: "memory", refId: i });
  assert.deepEqual(canActAlone(d, DAY), { ok: true }, "8 souvenirs ne bloquent pas une initiative");
  for (let i = 0; i < 3; i++) d.add({ kind: "veille", title: `v${i}`, reason: "r" });
  assert.equal(canActAlone(d, DAY).ok, false);
  assert.equal(canActAlone(d, DAY, "souvenir").ok, true, "et 3 initiatives ne bloquent pas un souvenir");
  for (let i = 0; i < MEMORY_MAX_PER_DAY; i++) d.add({ kind: "souvenir", title: `m${i}`, reason: "r", refType: "memory", refId: 100 + i });
  assert.equal(canActAlone(d, DAY, "souvenir").ok, false);
});

test("la nuit, la proposition attend ; au matin, Clark la retient seul (elle n'attend plus Charles pour toujours)", () => {
  process.env.CLARK_AUTO_SOUVENIRS = "lui";
  const clock = { now: NIGHT };
  const { store, hub, stop, said } = setup(clock);
  const r = store.propose({ kind: "fact", content: "Rendu Java Club le 28 novembre", source: "mail du 19/11", sourceTaskId: 1 }) as { id: number };
  assert.equal(store.get(r.id)!.status, "proposed", "la nuit : rien seul");
  clock.now = new Date("2026-11-20T08:00:00Z");
  assert.equal(sweepProposals(hub, decisionsOf(store.db), clock.now), 1);
  assert.equal(store.get(r.id)!.status, "confirmed");
  assert.match(said(), /J'ai retenu : « Rendu Java Club le 28 novembre »/);
  stop();
});

test("correction sûre : la source cite Charles mot pour mot → corrigée seule, annulable ; sinon elle attend Charles", () => {
  process.env.CLARK_AUTO_SOUVENIRS = "lui";
  const { store, conversation, hub, stop, said } = setup();
  const old = confirmed(store, "Studio Pixel : relance le 20 novembre");
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Non, la relance Studio Pixel c'est le 21 novembre finalement" });

  const vague = store.propose({ kind: "fact", content: "Studio Pixel : relance le 22 novembre", source: "je crois avoir lu ça", replacesId: old }) as { id: number };
  assert.equal(store.get(vague.id)!.status, "proposed", "pas de citation : à Charles");
  assert.equal(safeCorrection(store.db, { replaces_id: old, source: "Charles : « la relance Studio Pixel c'est le 23 novembre »" }), false, "citation absente de ses messages");

  const sure = store.propose({ kind: "fact", content: "Studio Pixel : relance le 21 novembre", source: "Charles, aujourd'hui : « la relance Studio Pixel c'est le 21 novembre »", replacesId: old }) as { id: number };
  assert.equal(store.get(sure.id)!.status, "confirmed");
  assert.equal(store.get(old)!.status, "superseded");
  assert.match(said(), /J'ai corrigé un souvenir : « Studio Pixel : relance le 20 novembre » devient « Studio Pixel : relance le 21 novembre »/);

  const d = decisionsOf(store.db).recent().find((x) => x.ref_type === "memory-correction")!;
  assert.equal(undoDecision(hub, d.id).ok, true);
  assert.equal(store.get(old)!.status, "confirmed", "l'ancienne version revient");
  assert.equal(store.get(old)!.archived, 0);
  assert.equal(store.get(sure.id)!.archived, 1);
  stop();
});

test("entretien : expirés archivés, doublons fusionnés, contradictions proposées, jamais servis signalés ; tout s'annule", async () => {
  const judge = async () => JSON.stringify([{ id: 0, because: 0, fix: "remplacé plus bas" }]);
  const { store, hub, stop, said } = setup({ now: DAY }, judge);
  const expired = confirmed(store, "Soldes jusqu'au 1er novembre", { expiresAt: "2026-11-01" });
  const a = confirmed(store, "Charles préfère le thé au café", { importance: 4 });
  const b = confirmed(store, "charles préfère le thé, au café !", { importance: 2 });
  const oldCity = confirmed(store, "Charles habite à Lyon");
  const newCity = confirmed(store, "Charles a déménagé à Paris en octobre");
  store.db.prepare("UPDATE memories SET created_at = '2026-08-01', confirmed_at = '2026-08-01', importance = 1 WHERE id = ?").run(oldCity);
  (hub as any).judge = async () => JSON.stringify([{ id: oldCity, because: newCity, fix: "Charles habite à Paris depuis octobre 2026" }, { id: 999, because: 1, fix: "inconnu" }]);

  const r = await maintainMemory(hub, "2026-11-19");
  assert.deepEqual(r.expired.map((m) => m.id), [expired]);
  assert.equal(store.get(expired)!.archived, 1);
  assert.equal(r.merged.length, 1);
  assert.equal(r.merged[0].kept.id, a, "le plus important reste");
  assert.equal(store.get(b)!.archived, 1);
  assert.equal(r.contradictions, 1, "un souvenir inconnu du modèle est écarté");
  const fix = store.proposals().find((p) => p.replaces_id === oldCity)!;
  assert.equal(fix.content, "Charles habite à Paris depuis octobre 2026");
  assert.ok(r.unused.some((m) => m.id === oldCity), "jamais servi depuis deux mois : signalé");
  assert.equal(store.get(oldCity)!.archived, 0, "signalé, pas archivé");
  assert.match(said(), /Entretien de ta mémoire :\n- 1 souvenir expiré archivé\n- 1 doublon fusionné\n- 1 contradiction/);

  const undo = decisionsOf(store.db).recent().find((d) => d.ref_type === "memory-archive" && d.ref_id === b)!;
  assert.equal(undoDecision(hub, undo.id).ok, true);
  assert.equal(store.get(b)!.archived, 0, "doublon remis en vigueur");
  stop();
});

test("contradictions : seul un JSON propre, sur des souvenirs connus, est retenu", () => {
  const known = new Set([1, 2]);
  assert.deepEqual(parseClashes('Voici : [{"id": 1, "because": 2, "fix": "Version juste"}]', known), [{ id: 1, because: 2, fix: "Version juste" }]);
  assert.deepEqual(parseClashes('[{"id": 1, "because": 1, "fix": "x x x"}]', known), [], "pas contre lui-même");
  assert.deepEqual(parseClashes("rien", known), []);
});
