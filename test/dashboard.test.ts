import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Conversation, OWNER_CHAT } from "../src/core/conversation.ts";
import { agendaHours, clarkActivity, createDashboard, daysBetween, githubActivity, goalProgress, mergeDays, periodStart, PersonalGoals, vaultActivity, type DayRow } from "../src/core/dashboard.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

function db() {
  const store = new Store(":memory:");
  new TaskJournal(store.db);
  new Conversation(store.db);
  return store.db;
}

const rows = (from: string, to: string, values: Record<string, number> = {}, metric: keyof Omit<DayRow, "day"> = "commits"): DayRow[] =>
  mergeDays(from, to, new Map(), { [metric]: new Map(Object.entries(values)) });

test("tableau : les jours se suivent, mois et heure d'été compris", () => {
  assert.deepEqual(daysBetween("2026-10-24", "2026-10-27"), ["2026-10-24", "2026-10-25", "2026-10-26", "2026-10-27"]);
  assert.deepEqual(daysBetween("2026-11-30", "2026-12-01"), ["2026-11-30", "2026-12-01"]);
});

test("tableau : début de période (lundi pour la semaine, le 1er pour le mois)", () => {
  assert.equal(periodStart("2026-11-30", "jour"), "2026-11-30");
  assert.equal(periodStart("2026-11-30", "semaine"), "2026-11-30"); // lundi
  assert.equal(periodStart("2026-12-06", "semaine"), "2026-11-30"); // dimanche
  assert.equal(periodStart("2026-12-06", "mois"), "2026-12-01");
});

test("tableau : les heures d'agenda sont coupées à minuit (Paris), les journées entières ne comptent pas", () => {
  const h = agendaHours([
    { start: "2026-11-30T09:00:00+01:00", end: "2026-11-30T10:30:00+01:00", allDay: false },
    { start: "2026-11-30T22:00:00+01:00", end: "2026-12-01T02:00:00+01:00", allDay: false },
    { start: "2026-12-01", end: "2026-12-02", allDay: true },
    { start: "2026-12-01T10:00:00+01:00", end: "2026-12-01T09:00:00+01:00", allDay: false },
  ]);
  assert.equal(h.get("2026-11-30"), 3.5);
  assert.equal(h.get("2026-12-01"), 2);
});

test("tableau : l'activité avec Clark, comptée au jour de Paris", () => {
  const d = db();
  const msg = d.prepare("INSERT INTO messages (chat_id, role, text, created_at) VALUES (?, ?, ?, ?)");
  msg.run(OWNER_CHAT, "user", "a", "2026-11-29 22:30:00"); // 23 h 30 à Paris : le 29
  msg.run(OWNER_CHAT, "user", "b", "2026-11-29 23:30:00"); // 0 h 30 à Paris : le 30
  msg.run(OWNER_CHAT, "clark", "réponse", "2026-11-29 23:31:00");
  msg.run(2001, "user", "autre fil interne", "2026-11-29 23:32:00");
  const task = d.prepare("INSERT INTO tasks (chat_id, label, prompt, status, source, created_at, updated_at) VALUES (1, ?, 'x', ?, ?, ?, ?)");
  task.run("team", "done", "web", "2026-11-30 10:00:00", "2026-11-30 10:05:00");
  task.run("chat", "done", "web", "2026-11-30 10:00:00", "2026-11-30 10:05:00"); // déjà compté comme demande
  task.run("heartbeat", "done", "clark", "2026-11-30 10:00:00", "2026-11-30 10:05:00"); // tour de fond
  task.run("team", "failed", "telegram", "2026-11-30 10:00:00", "2026-11-30 10:05:00");
  task.run("chat", "done", "goal:3", "2026-11-30 11:00:00", "2026-11-30 11:05:00");
  const a = clarkActivity(d, "2026-11-29", "2026-11-30");
  assert.deepEqual(a.get("2026-11-29"), { demandes: 1 });
  assert.deepEqual(a.get("2026-11-30"), { demandes: 1, taches: 2 });
});

test("tableau : les notes du coffre de l'utilisateur, sans le dossier de Clark", () => {
  const root = mkdtempSync(join(tmpdir(), "coffre-"));
  mkdirSync(join(root, "Clark", "Journal"), { recursive: true });
  mkdirSync(join(root, "Cours"));
  const at = (file: string, iso: string) => {
    writeFileSync(join(root, file), "# note");
    const t = new Date(iso);
    utimesSync(join(root, file), t, t);
  };
  at("Cours/React.md", "2026-11-30T10:00:00+01:00");
  at("Idées.md", "2026-11-30T23:30:00+01:00");
  at("Vieux.md", "2026-10-01T10:00:00+01:00");
  at("Clark/Journal/Journal 2026-11-30.md", "2026-11-30T23:00:00+01:00");
  const v = vaultActivity(root, "2026-11-01", "2026-11-30");
  assert.equal(v.status.ok, true);
  assert.deepEqual([...v.days], [["2026-11-30", 2]]);
  assert.equal(vaultActivity(null, "2026-11-01", "2026-11-30").status.ok, false);
});

test("tableau : commits GitHub par jour, pages suivies, erreurs dites clairement", async () => {
  const calls: string[][] = [];
  const page = (n: number, date: string) => JSON.stringify({ total_count: 150, items: Array.from({ length: n }, () => ({ commit: { author: { date } } })) });
  const gh = async (args: string[]) => {
    calls.push(args);
    if (args[1] === "user") return "carls-xyz\n";
    return args.includes("page=1") ? page(100, "2026-11-30T09:00:00Z") : page(50, "2026-11-29T23:30:00Z");
  };
  const r = await githubActivity("2026-11-01", gh);
  assert.equal(r.status.ok, true);
  assert.equal(r.days.get("2026-11-30"), 150); // 23 h 30 UTC le 29 = 0 h 30 le 30 à Paris
  assert.equal(r.truncated, false);
  assert.ok(calls[1].includes("q=author:carls-xyz author-date:>=2026-11-01"));
  const down = await githubActivity("2026-11-01", async () => {
    throw new Error("spawn gh ENOENT");
  });
  assert.deepEqual(down.status, { ok: false, detail: "gh n'est pas installé" });
});

test("tableau : progression d'un objectif chiffré et série de périodes atteintes", () => {
  const r = rows("2026-11-02", "2026-12-02", { "2026-11-10": 3, "2026-11-17": 4, "2026-11-24": 3, "2026-11-30": 1, "2026-12-01": 1 });
  const week = goalProgress({ metric: "commits", target: 3, period: "semaine" }, r, "2026-12-02");
  assert.deepEqual(week, { value: 2, target: 3, periodStart: "2026-11-30", reached: false, streak: 3, streakKnown: true });
  // Atteint cette semaine : la série compte la semaine en cours.
  const done = goalProgress({ metric: "commits", target: 2, period: "semaine" }, r, "2026-12-02");
  assert.equal(done?.reached, true);
  assert.equal(done?.streak, 4);
  // La série remonte au-delà des jours fournis : elle est dite incomplète.
  const daily = goalProgress({ metric: "commits", target: 0.5, period: "jour" }, rows("2026-11-30", "2026-12-01", { "2026-11-30": 1, "2026-12-01": 1 }), "2026-12-01");
  assert.equal(daily?.streakKnown, false);
  assert.equal(goalProgress({ metric: null, target: null, period: null }, r, "2026-12-02"), null);
});

test("tableau : objectifs libres et chiffrés, étapes cochées, contrôles des entrées", () => {
  const g = new PersonalGoals(db());
  assert.deepEqual(g.addMetric("inconnu", 3, "semaine"), { error: "Mesure inconnue" });
  assert.ok("error" in g.addMetric("commits", -1, "semaine"));
  assert.ok("error" in g.addMetric("commits", 3, "année"));
  const m = g.addMetric("commits", 5, "semaine");
  assert.ok("id" in m);
  assert.ok("error" in g.addFree("   "));
  const f = g.addFree("Finir le portfolio", ["Page Clark", "", "Mettre en ligne"]);
  assert.ok("id" in f);
  const free = g.get(f.id)!;
  assert.equal(free.kind, "libre");
  assert.deepEqual(free.steps.map((s) => s.text), ["Page Clark", "Mettre en ligne"]);
  assert.ok(g.toggleStep(free.steps[0].id, true));
  assert.ok(g.addStep(f.id, "Écrire le post"));
  assert.equal(g.addStep(999, "x"), false);
  assert.deepEqual(g.get(f.id)!.steps.map((s) => s.done), [true, false, false]);
  assert.ok(g.setDone(f.id, true));
  // Atteint : rangé après les objectifs en cours.
  assert.deepEqual(g.list().map((x) => x.kind), ["chiffre", "libre"]);
  assert.equal(g.get(m.id)!.title, "Commits GitHub : au moins 5 par semaine");
  assert.ok(g.remove(f.id));
  assert.equal(g.get(f.id), null);
});

test("tableau : le relevé assemble les sources, compare à la période d'avant, et dit ce qui manque", async () => {
  const d = db();
  d.prepare("INSERT INTO messages (chat_id, role, text, created_at) VALUES (1, 'user', 'x', '2026-11-30 09:00:00')").run();
  d.prepare("INSERT INTO messages (chat_id, role, text, created_at) VALUES (1, 'user', 'y', '2026-11-20 09:00:00')").run();
  const dash = createDashboard({
    db: d,
    vault: () => null,
    googleConnected: () => true,
    events: async () => [{ start: "2026-11-30T14:00:00+01:00", end: "2026-11-30T16:00:00+01:00", allDay: false }],
    gh: async () => {
      throw new Error("réseau coupé");
    },
    now: () => new Date("2026-11-30T12:00:00Z"),
  });
  dash.goals.addMetric("demandes", 1, "jour");
  const r = await dash.report(7);
  assert.equal(r.rows.length, 7);
  assert.equal(r.rows[0].day, "2026-11-24");
  assert.equal(r.totals.demandes, 1);
  assert.equal(r.previous.demandes, 1);
  assert.equal(r.totals.agenda, 2);
  assert.equal(r.sources.github.ok, false);
  assert.match(r.sources.github.detail ?? "", /GitHub injoignable/);
  assert.equal(r.sources.obsidian.ok, false);
  assert.deepEqual(r.goals[0].progress && { value: r.goals[0].progress.value, reached: r.goals[0].progress.reached }, { value: 1, reached: true });
});
