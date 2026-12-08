import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintOf, GATE_MAX_SKIP_MS, gateSignals, lastSkip, recordRun, recordSkip, shouldSkip } from "../src/scheduler/heartbeat-gate.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const base = { day: "2026-12-08", mails: ["m1"], events: ["RDV@2026-12-09T10:00"], memories: "82:120", initiatives: "", ideas: "" };

function quietTask(store: Store, journal: TaskJournal, outcome: "quiet" | null = "quiet") {
  const id = journal.create(0, "heartbeat", "tour");
  journal.finish(id, "done", "Rien à signaler.", 0);
  if (outcome) store.db.prepare("UPDATE tasks SET outcome = ? WHERE id = ?").run(outcome, id);
  return id;
}

test("porte du tour de veille : sautée seulement si le dernier tour n'a rien trouvé, même empreinte, moins de 6 h", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const fp = fingerprintOf(base);
  const t0 = 1_800_000_000_000;

  assert.equal(shouldSkip(store.db, fp, t0), false, "aucun tour encore : on le lance");

  recordRun(store.db, fp, quietTask(store, journal), t0);
  assert.equal(shouldSkip(store.db, fp, t0 + 60_000), true, "rien trouvé, rien changé : sauté");
  assert.equal(shouldSkip(store.db, fingerprintOf({ ...base, mails: ["m1", "m2"] }), t0 + 60_000), false, "un nouveau mail : on regarde");
  assert.equal(shouldSkip(store.db, fingerprintOf({ ...base, day: "2026-12-09" }), t0 + 60_000), false, "un nouveau jour : on regarde");
  assert.equal(shouldSkip(store.db, fp, t0 + GATE_MAX_SKIP_MS), false, "6 h sans tour : on regarde quand même");

  // Le dernier tour a proposé quelque chose : le suivant n'est pas sauté.
  recordRun(store.db, fp, quietTask(store, journal, null), t0 + 120_000);
  assert.equal(shouldSkip(store.db, fp, t0 + 180_000), false);

  // Un tour sauté compte pour l'intervalle.
  assert.equal(lastSkip(store.db), null);
  recordSkip(store.db, fp, t0 + 240_000);
  assert.equal(lastSkip(store.db), t0 + 240_000);
});

test("porte du tour de veille : empreinte sans Google, et Google en erreur sans bloquer", async () => {
  const store = new Store(":memory:");
  const hub = { deps: { store } } as any;
  const now = new Date("2026-12-08T10:00:00Z");
  const off = await gateSignals(hub, now, { status: () => ({ connected: false }) as any, mails: async () => [], events: async () => [] });
  assert.deepEqual([off.mails, off.events, off.day], [[], [], "2026-12-08"]);
  const broken = await gateSignals(hub, now, {
    status: () => ({ connected: true }) as any,
    mails: async () => {
      throw new Error("réseau");
    },
    events: async () => [{ title: "RDV", start: "2026-12-09T10:00" }] as any,
  });
  assert.deepEqual([broken.mails, broken.events], [[], ["RDV@2026-12-09T10:00"]]);
});
