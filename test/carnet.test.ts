import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { carnetBlock, fillCarnet, validCarnet, type CarnetConfig } from "../src/scheduler/carnet.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const NOTE = "Clark/Benchmark/Carnet.md";
const paris = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+01:00`);

function setup() {
  const root = mkdtempSync(join(tmpdir(), "clark-carnet-"));
  mkdirSync(join(root, "Clark", "Benchmark"), { recursive: true });
  const blocks = (n: number) => ["agenda", "obsidian"].map((k) => `### ${k}\n<!-- clark:j${n}-${k}:debut -->\n<!-- clark:j${n}-${k}:fin -->\n| Résultat | __ |`).join("\n\n");
  writeFileSync(join(root, NOTE), `# Carnet\n\n## Jour 1\n${blocks(1)}\n\n## Jour 2\n${blocks(2)}\n\nMes remarques à moi.\n`);
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const agenda = store.automations.create({ name: "Agenda du lendemain", prompt: "Résume l'agenda de demain", frequency: "daily", time: "20:00", thread: "calendar" });
  const obsidian = store.automations.create({ name: "Suivi Obsidian", prompt: "Mets à jour la fiche Portfolio", frequency: "daily", time: "21:30", vaultAccord: true });
  const cfg: CarnetConfig = {
    note: NOTE,
    days: ["2026-12-09", "2026-12-10"],
    routines: [
      { automationId: agenda, key: "agenda", time: "20:00", result: "Calendrier des veilles de Clark, {jour}" },
      { automationId: obsidian, key: "obsidian", time: "21:30", result: "Automatisations › Suivi Obsidian, et la fiche Clark/Projets/Portfolio.md" },
    ],
  };
  /** Un passage planifié : sa tâche créée à l'heure donnée (UTC en base), terminée avec ce résultat. */
  const ran = (autoId: number, day: string, utc: string, result: string) => {
    const taskId = journal.create(5_000_001, "automation", "x");
    store.db.prepare("UPDATE tasks SET created_at = ?, status = 'done', result = ? WHERE id = ?").run(`${day} ${utc}`, result, taskId);
    const run = store.automations.startRun(autoId, `${day}T00:00`, false);
    store.automations.updateRun(run, { status: "started", task_id: taskId, phase: null });
    return taskId;
  };
  return { root, store, cfg, agenda, obsidian, ran, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("carnet : heure observée, où retrouver le résultat, extrait et accord ; jour écoulé sans passage = non observé", () => {
  const s = setup();
  try {
    const t1 = s.ran(s.agenda, "2026-12-09", "19:00:12", "Demain : dentiste à 9 h, puis réunion à 14 h. Doute : deux événements à 18 h se chevauchent.");
    const t2 = s.ran(s.obsidian, "2026-12-09", "20:30:40", "Fiche mise à jour : PR #14 fusionnée.");
    const q = s.store.questions.ask({ taskId: t2, question: "Accord avant écriture", options: ["Écrire", "Ne pas écrire"] });
    s.store.db.prepare("UPDATE questions SET created_at = '2026-12-09 20:31:00' WHERE id = ?").run(q);
    s.store.questions.answer(q, "Écrire");
    s.store.db.prepare("UPDATE questions SET answered_at = '2026-12-09 20:42:00' WHERE id = ?").run(q);

    // Le 10 au matin : le 9 est rempli ; le 10 attend ses passages du soir.
    const morning = paris("2026-12-10", "08:00");
    assert.equal(fillCarnet(s.store.db, s.root, s.cfg, morning), 4);
    const text = readFileSync(join(s.root, NOTE), "utf8");
    assert.match(text, new RegExp(`Déclenchement observé à 20:00 \\(tâche #${t1}, terminée\\)`));
    assert.match(text, /Calendrier des veilles de Clark, 9 décembre/);
    assert.match(text, /Extrait : « Demain : dentiste/);
    assert.match(text, new RegExp(`Déclenchement observé à 21:30 \\(tâche #${t2}`));
    assert.match(text, /Accord demandé à 21:31 : « Écrire » à 21:42/);
    assert.match(text, /En attente : prévu à 20:00/);
    assert.match(text, /Mes remarques à moi\./, "le reste de la note n'est pas touché");
    assert.match(text, /\| Résultat \| __ \|/, "les cases de Charles restent à lui");

    // Rien de nouveau : rien n'est réécrit.
    assert.equal(fillCarnet(s.store.db, s.root, s.cfg, paris("2026-12-10", "08:10")), 0);

    // Le 11 : le 10 est écoulé sans passage.
    fillCarnet(s.store.db, s.root, s.cfg, paris("2026-12-11", "08:00"));
    const after = readFileSync(join(s.root, NOTE), "utf8");
    assert.equal((after.match(/Déclenchement non observé/g) ?? []).length, 2);
  } finally {
    s.done();
  }
});

test("carnet : un passage sauté est noté, le jour même il n'est « non observé » qu'une heure après l'heure prévue", () => {
  const s = setup();
  try {
    const r = { automationId: s.agenda, key: "agenda", time: "20:00", result: "Calendrier" };
    assert.match(carnetBlock(s.store.db, r, "2026-12-09", paris("2026-12-09", "20:30")), /En attente : prévu à 20:00/);
    assert.match(carnetBlock(s.store.db, r, "2026-12-09", paris("2026-12-09", "21:05")), /Déclenchement non observé/);
    const run = s.store.automations.startRun(s.agenda, "2026-12-09T20:00", false);
    s.store.automations.updateRun(run, { status: "skipped", note: "pré-vérification en échec", phase: null });
    assert.match(carnetBlock(s.store.db, r, "2026-12-09", paris("2026-12-09", "21:05")), /sauté : pré-vérification en échec/);
  } finally {
    s.done();
  }
});

test("carnet : la configuration envoyée par l'interface est vérifiée", () => {
  assert.match(String(validCarnet({ note: "Ailleurs/Carnet.md", days: ["2026-12-09"], routines: [] }, [1])), /Clark\//);
  assert.match(String(validCarnet({ note: NOTE, days: ["9 décembre"], routines: [] }, [1])), /AAAA-MM-JJ/);
  assert.match(String(validCarnet({ note: NOTE, days: ["2026-12-09"], routines: [{ automationId: 9, key: "agenda", time: "20:00", result: "x" }] }, [1])), /inconnue/);
  const ok = validCarnet({ note: NOTE, days: ["2026-12-09"], routines: [{ automationId: 1, key: "agenda", time: "20:00", result: "Calendrier" }] }, [1]);
  assert.equal(typeof ok, "object");
});
