import assert from "node:assert/strict";
import { calendarMonth } from "../src/gateway/web.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { DEFAULT_SOURCES, IDEA_DIG_LABEL, IDEAS_CHAT, IDEAS_TOUR_LABEL, isFeed, MAX_NEW } from "../src/core/ideas.ts";
import { Settings } from "../src/core/settings.ts";
import { Store } from "../src/memory/store.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { effectOf } from "../src/policy/permissions.ts";
import { addIdeaFromOwner, decideIdea, ideaDigPrompt, ideaNote, ideasHour, ideasTourDecision, ideasTourPrompt, runIdeasTour, writeIdeaNote } from "../src/scheduler/ideas.ts";
import { heartbeatPrompt } from "../src/scheduler/heartbeat.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Jamais le vrai coffre de l'utilisateur pendant les tests.
const vault = mkdtempSync(join(tmpdir(), "clark-idees-"));
process.env.CLARK_OBSIDIAN_VAULT = vault;

const config: Config = {
  telegram: null,
  hasApiKey: true,
  engine: "claude",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), "condition jamais atteinte");
};

const idea = (title: string, origin: "scroll" | "toi" | "clark" = "scroll") => ({ title, pitch: `On construirait ${title}, simplement.`, why: "Ça colle à sa stack", origin });

/** onRun : ce que « l'agent » fait pendant la tâche (noter une idée, rendre un avis…). */
function setup(onRun: (store: Store, taskId: number, opts: RunOptions) => void = () => {}) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const calls: { taskId: number; opts: RunOptions }[] = [];
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    calls.push({ taskId, opts });
    onRun(store, taskId, opts);
    deps.journal.finish(taskId, "done", "ok", 0);
    return { text: "ok", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute });
  const said = () => conversation.recent(OWNER_CHAT, 50).map((m) => m.text);
  return { store, journal, conversation, hub, calls, said };
}

test("idées : doublon, idée écartée retenue, plafond des idées à trier (sauf les tiennes)", () => {
  const s = new Store(":memory:");
  const a = s.ideas.add(idea("Tableau de bord des PR"));
  assert.equal(a.outcome, "added");
  assert.equal(s.ideas.add(idea("tableau de bord  des PR !")).outcome, "duplicate", "même titre à la casse et ponctuation près");
  const id = (a as { id: number }).id;
  assert.ok(s.ideas.setStatus(id, "dropped", { dropReason: "déjà fait" }));
  assert.equal(s.ideas.get(id)!.drop_reason, "déjà fait");
  assert.equal(s.ideas.add(idea("Tableau de bord des PR")).outcome, "dropped_before");

  for (let i = 0; i < MAX_NEW; i++) assert.equal(s.ideas.add(idea(`Projet numéro ${i}`)).outcome, "added");
  assert.equal(s.ideas.add(idea("Une de trop")).outcome, "full");
  assert.equal(s.ideas.add(idea("La mienne passe quand même", "toi")).outcome, "added", "une idée de l'utilisateur n'est jamais refusée pour ça");
});

test("idées : avis, recherche interrompue, sites parcourus", () => {
  const s = new Store(":memory:");
  const { id } = s.ideas.add(idea("Extension Safari")) as { id: number };
  s.ideas.setStatus(id, "digging");
  s.ideas.unstick(id);
  assert.equal(s.ideas.get(id)!.status, "new", "recherche coupée : l'idée revient à trier");
  s.ideas.setStatus(id, "digging");
  assert.ok(s.ideas.report(id, "later", "## Ce que c'est\nUne extension."));
  assert.equal(s.ideas.get(id)!.status, "dug");
  assert.equal(s.ideas.get(id)!.verdict, "later");
  s.ideas.setStatus(id, "kept");
  s.ideas.report(id, "go", "Nouvel avis");
  assert.equal(s.ideas.get(id)!.status, "kept", "un nouvel avis ne défait pas « gardée »");

  assert.deepEqual(s.ideas.sources(), DEFAULT_SOURCES.projet);
  assert.deepEqual(s.ideas.sources("design"), DEFAULT_SOURCES.design);
  assert.ok(DEFAULT_SOURCES.projet.length >= 12 && DEFAULT_SOURCES.design.length >= 10, "de quoi tourner plusieurs jours");
  assert.deepEqual(s.ideas.setSources("projet", [" https://a.dev/x ", "pas un lien", "https://a.dev/x", "http://b.dev"]), ["https://a.dev/x", "http://b.dev"]);
  assert.deepEqual(s.ideas.sources(), ["https://a.dev/x", "http://b.dev"]);
  assert.deepEqual(s.ideas.sources("design"), DEFAULT_SOURCES.design, "chaque sorte a sa liste");
});

test("outils : note_idea (scroll pendant le tour, sinon Clark), permis en lecture seule ; idea_report", () => {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const tour = journal.create(IDEAS_CHAT, IDEAS_TOUR_LABEL, "tour");
  const chat = journal.create(OWNER_CHAT, "chat", "salut");
  const none = memoryTools(store, { taskId: () => undefined, writeRefusal: () => null });
  const arg = { title: "Clark sur VPS", pitch: "Faire tourner Clark sur un petit serveur, joint par Tailscale.", why: "Il dort avec le Mac", source_url: "https://news.ycombinator.com/item?id=1", source_label: "Show HN" };
  assert.match(none.note_idea.run(arg), /^Refusé/);

  const ro = memoryTools(store, { taskId: () => tour, writeRefusal: () => "lecture seule" });
  assert.match(ro.note_idea.run(arg), /^Idée #1 notée/, "noter une idée n'agit sur rien : permis en lecture seule");
  assert.equal(store.ideas.get(1)!.origin, "scroll");
  assert.equal(store.ideas.get(1)!.source_label, "Show HN");
  assert.match(ro.note_idea.run(arg), /Déjà notée/);

  const fromChat = memoryTools(store, { taskId: () => chat, writeRefusal: () => null });
  fromChat.note_idea.run({ ...arg, title: "Résumé des PR du matin" });
  assert.equal(store.ideas.get(2)!.origin, "clark");

  assert.match(ro.idea_report.run({ id: 99, verdict: "go", report: "x".repeat(60) }), /introuvable/);
  assert.match(ro.idea_report.run({ id: 1, verdict: "go", report: "## Ce que c'est\n" + "x".repeat(60) }), /enregistré/);
  assert.equal(store.ideas.get(1)!.status, "dug");

  assert.equal(effectOf("mcp__memory__note_idea"), "read");
  assert.equal(effectOf("mcp__memory__idea_report"), "read");
});

test("consignes : le tour donne les sites, les idées déjà vues et les gardées ; la recherche donne l'idée", () => {
  const p = ideasTourPrompt({ projet: ["https://news.ycombinator.com/show"], design: ["https://godly.website/"] }, ["Vieille idée"], [{ title: "Idée gardée", kind: "projet" } as any, { title: "Grille de Linear", kind: "design" } as any], new Date("2026-11-22T14:00:00Z"));
  assert.match(p, /\[Tour d'idées\]/);
  assert.match(p, /news\.ycombinator\.com\/show/);
  assert.match(p, /- Vieille idée/);
  assert.match(p, /Projets que [Ll]'utilisateur a gardés[^\n]*\n- Idée gardée/);
  assert.match(p, /Références design qu'il a gardées[^\n]*\n- Grille de Linear/);
  assert.match(p, /Pour le design :\n- https:\/\/godly\.website\//);
  assert.match(p, /kind « projet » ou « design »/);
  assert.doesNotMatch(p, /écrits par lui|verre dépoli/, "aucun goût écrit en dur : sans réglage, rien n'est supposé");
  assert.match(p, /ne te connecte jamais/);
  assert.match(p, /nothing_new/);

  const d = ideaDigPrompt({ id: 7, title: "Extension", pitch: "Une extension", why: "Pour lui", source_url: "https://x.dev", source_label: "GitHub" } as any);
  assert.match(d, /\[Idée #7 à creuser\]/);
  assert.match(d, /idea_report \(id 7\)/);
  assert.match(d, /Source : https:\/\/x\.dev \(GitHub\)/);

  assert.match(heartbeatPrompt([], [], new Date(), undefined, ["Clark sur VPS"]), /Idées de projets que [Ll]'utilisateur a gardées[\s\S]*- Clark sur VPS/);
  assert.doesNotMatch(heartbeatPrompt([], []), /Idées de projets/);
});

test("goûts et sujets : ceux des réglages, dans le tour et quand on creuse ; rien d'écrit en dur", () => {
  const sites = { projet: ["https://x.com/home"], design: ["https://godly.website/"] };
  const design = { id: 8, kind: "design", title: "Grille", pitch: "Une grille", why: "", source_url: "https://x.dev", source_label: "" } as any;
  const perso = /portfolio|boutique|alternance|e-commerce/;
  delete process.env.CLARK_DESIGN_TASTE;
  delete process.env.CLARK_TOPICS;
  const vide = ideasTourPrompt(sites, [], []);
  assert.match(vide, /ses sujets \(ceux que tu connais de lui\)/);
  assert.doesNotMatch(vide, perso);
  assert.match(ideaDigPrompt(design), /3\. Compare avec ses goûts en design \(recall\)\. Si/);
  assert.doesNotMatch(ideaDigPrompt(design), perso);
  assert.doesNotMatch(ideaDigPrompt({ ...design, kind: "projet" }), perso);

  process.env.CLARK_DESIGN_TASTE = " J'aime les grilles nettes.\nPas de néon. ";
  process.env.CLARK_TOPICS = "photo, vélo";
  try {
    const p = ideasTourPrompt(sites, [], []);
    assert.match(p, /ses sujets \(photo, vélo\)/);
    assert.match(p, /écrits par lui : « J'aime les grilles nettes\.\nPas de néon\. » Ne note pas/);
    assert.match(ideaDigPrompt(design), /écrits par lui : « J'aime les grilles nettes\.\nPas de néon\. » Si/);
  } finally {
    delete process.env.CLARK_DESIGN_TASTE;
    delete process.env.CLARK_TOPICS;
  }
});

test("réglages « Tes goûts en design » et « Tes sujets » : texte libre, borné, appliqué tout de suite, effaçable", () => {
  const settings = new Settings(new Store(":memory:").db);
  try {
    assert.deepEqual(settings.set("designTaste", "Sobre.\nPeu de couleurs."), { ok: true, restart: false });
    assert.equal(process.env.CLARK_DESIGN_TASTE, "Sobre.\nPeu de couleurs.");
    assert.deepEqual(settings.set("topics", ""), { ok: true, restart: false });
    assert.match((settings.set("designTaste", "x".repeat(1001)) as { error: string }).error, /1000 caractères au plus \(là : 1001\)/);
    assert.equal(settings.stored("designTaste"), "Sobre.\nPeu de couleurs.", "un texte refusé ne remplace rien");
    settings.set("designTaste", null);
    assert.equal(process.env.CLARK_DESIGN_TASTE, undefined);
  } finally {
    delete process.env.CLARK_DESIGN_TASTE;
    delete process.env.CLARK_TOPICS;
  }
});

test("tour d'idées : à l'heure, une fois par jour, pas avec trop d'idées à trier", () => {
  // 16 h à Paris (UTC+1).
  const at = new Date("2026-11-22T15:00:00Z");
  const base = { hour: 15, engineReady: true, ranToday: false, busy: false, newCount: 0, quotaPercent: null };
  assert.deepEqual(ideasTourDecision(base, at), { run: true, why: "maintenant" });
  assert.match(ideasTourDecision({ ...base, hour: null }, at).why, /coupé/);
  assert.match(ideasTourDecision({ ...base, hour: 17 }, at).why, /aujourd'hui à 17 h/);
  assert.match(ideasTourDecision({ ...base, ranToday: true }, at).why, /fait aujourd'hui/);
  assert.match(ideasTourDecision({ ...base, newCount: MAX_NEW }, at).why, /trie d'abord/);
  assert.match(ideasTourDecision({ ...base, busy: true }, at).why, /attend/);
  assert.match(ideasTourDecision({ ...base, engineReady: false }, at).why, /aucun moteur/);

  const before = process.env.CLARK_IDEAS_HOUR;
  process.env.CLARK_IDEAS_HOUR = "";
  assert.equal(ideasHour(), null, "vide : coupé");
  process.env.CLARK_IDEAS_HOUR = "9";
  assert.equal(ideasHour(), 9);
  if (before === undefined) delete process.env.CLARK_IDEAS_HOUR;
  else process.env.CLARK_IDEAS_HOUR = before;
});

test("tour d'idées : à part, en lecture seule, sans reprendre de session ; rien dans ta conversation, tout dans le calendrier", async () => {
  const { store, hub, calls, said } = setup((s, taskId) => {
    s.ideas.add({ ...idea("Clark sur VPS"), taskId });
    s.ideas.add({ ...idea("Résumé des PR"), taskId });
  });
  store.setSession(IDEAS_CHAT, "vieille-session");
  await runIdeasTour(hub);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.access, "read");
  assert.equal(calls[0].opts.resume, undefined, "chaque tour repart de zéro");
  assert.match(calls[0].opts.prompt, /\[Tour d'idées\]/);
  assert.ok(!said().some((t) => t.includes("Tour d'idées")), "ni la consigne ni une annonce dans ta conversation");
  const tour = hub.deps.journal.lastCreated(IDEAS_TOUR_LABEL);
  const month = (tour ?? new Date().toISOString()).slice(0, 7);
  const entry = calendarMonth(hub, month).runs.find((r) => r.kind === "ideas")!;
  assert.equal(entry.name, "Tour d'idées");
  assert.deepEqual(
    entry.ideas.map((i) => i.title),
    ["Clark sur VPS", "Résumé des PR"],
  );
});

test("creuser : recherche en lecture seule ; avis annoncé, ou l'idée revient à trier", async () => {
  let answer = true;
  const { store, hub, calls, said } = setup((s, _taskId, opts) => {
    const id = Number(opts.prompt.match(/Idée #(\d+)/)?.[1]);
    if (answer) s.ideas.report(id, "go", "## Ce que c'est\nBien.");
  });
  const { id } = store.ideas.add(idea("Extension Safari")) as { id: number };
  assert.deepEqual(decideIdea(hub, id, "dig"), { ok: true });
  assert.equal(store.ideas.get(id)!.status, "digging");
  assert.equal((decideIdea(hub, id, "dig") as { status: number }).status, 409, "pas deux recherches en même temps");
  await until(() => store.ideas.get(id)!.status === "dug");
  assert.equal(calls[0].opts.access, "read");
  await until(() => said().some((t) => t.includes("creusée : à faire")));

  answer = false;
  const other = (store.ideas.add(idea("Autre idée")) as { id: number }).id;
  decideIdea(hub, other, "dig");
  await until(() => store.ideas.get(other)!.status === "new");
  await until(() => said().some((t) => t.includes("je n'ai pas pu la creuser")));
  const tasks = store.db.prepare("SELECT label, chat_id FROM tasks ORDER BY id").all() as { label: string; chat_id: number }[];
  assert.ok(tasks.every((t) => t.label === IDEA_DIG_LABEL && t.chat_id === IDEAS_CHAT));
});

test("garder écrit la note dans Clark/Idées ; lancer passe par ta conversation ; écarter, remettre, supprimer", async () => {
  const { store, hub, calls } = setup();
  const { id } = store.ideas.add(idea("Clark sur VPS")) as { id: number };
  store.ideas.report(id, "go", "## Premier pas\nLouer un VPS.");
  decideIdea(hub, id, "keep");
  assert.equal(store.ideas.get(id)!.status, "kept");
  const note = join(vault, "Clark", "Idées", "Clark sur VPS.md");
  assert.ok(existsSync(note));
  assert.match(readFileSync(note, "utf8"), /statut: gardée[\s\S]*# Clark sur VPS[\s\S]*## Avis de Clark[\s\S]*Louer un VPS/);

  decideIdea(hub, id, "start");
  await until(() => calls.length === 1);
  assert.equal(store.ideas.get(id)!.status, "started");
  assert.ok(store.ideas.get(id)!.task_id, "la tâche lancée est notée sur l'idée");
  assert.match(calls[0].opts.prompt, /Je lance l'idée #\d+ « Clark sur VPS »[\s\S]*start_code_task/);
  assert.equal((decideIdea(hub, id, "start") as { status: number }).status, 409);

  const other = (store.ideas.add(idea("Autre")) as { id: number }).id;
  decideIdea(hub, other, "drop");
  assert.equal(store.ideas.get(other)!.status, "dropped");
  decideIdea(hub, other, "reopen");
  assert.equal(store.ideas.get(other)!.status, "new");
  decideIdea(hub, other, "delete");
  assert.equal(store.ideas.get(other), undefined);
  assert.equal((decideIdea(hub, 999, "keep") as { status: number }).status, 404);
});

test("idée lancée en vrac : le lien devient la source, et Clark la creuse", async () => {
  const { store, hub, calls } = setup();
  const r = addIdeaFromOwner(hub, "  une appli qui range mes captures   https://github.com/x/y  ");
  assert.ok("id" in r);
  const i = store.ideas.get((r as { id: number }).id)!;
  assert.equal(i.origin, "toi");
  assert.equal(i.title, "une appli qui range mes captures");
  assert.equal(i.source_url, "https://github.com/x/y");
  await until(() => calls.length === 1);
  assert.match(calls[0].opts.prompt, /à creuser/);

  assert.equal((addIdeaFromOwner(hub, "ok") as { status: number }).status, 400);
  assert.match((addIdeaFromOwner(hub, "Une appli qui range mes captures") as { error: string }).error, /déjà/);
  const quiet = addIdeaFromOwner(hub, "Une idée sans recherche", false);
  assert.equal(store.ideas.get((quiet as { id: number }).id)!.status, "new");
});

test("note d'une idée : nom de fichier propre, rien sans coffre", () => {
  const i = { id: 1, title: 'Un "titre" / bizarre : ok', pitch: "P", why: null, status: "kept", verdict: null, report: null, source_url: null } as any;
  assert.match(ideaNote(i), /^---\ntype: idee\nsorte: projet\nstatut: gardée/);
  const root = mkdtempSync(join(tmpdir(), "clark-vault-"));
  mkdirSync(join(root, "Clark"), { recursive: true });
  assert.equal(writeIdeaNote(i, root), "Clark/Idées/Un titre bizarre ok.md");
  assert.equal(writeIdeaNote(i, null), null);
});

test("sites : quelques-uns par tour, à tour de rôle, sans en sauter", () => {
  const s = new Store(":memory:");
  s.ideas.setSources("projet", ["https://a.dev", "https://b.dev", "https://c.dev", "https://d.dev", "https://e.dev", "https://f.dev"]);
  s.ideas.setSources("design", ["https://x.dev", "https://y.dev", "https://z.dev"]);
  assert.deepEqual(s.ideas.nextSites(), s.ideas.nextSites(), "regarder n'avance pas");
  const first = s.ideas.nextSites(true);
  assert.deepEqual(first, { projet: ["https://a.dev", "https://b.dev", "https://c.dev", "https://d.dev"], design: ["https://x.dev", "https://y.dev"] });
  assert.deepEqual(s.ideas.nextSites(true), { projet: ["https://e.dev", "https://f.dev", "https://a.dev", "https://b.dev"], design: ["https://z.dev", "https://x.dev"] });
  s.ideas.setSources("design", []);
  assert.deepEqual(s.ideas.nextSites().design, [], "liste vide : rien pour cette sorte");
});

test("fil X : lu à chaque tour en plus de la rotation, et vraiment défilé", () => {
  const s = new Store(":memory:");
  s.ideas.setSources("projet", ["https://a.dev", "https://x.com/home", "https://b.dev", "https://c.dev", "https://d.dev", "https://e.dev"]);
  const first = s.ideas.nextSites(true).projet;
  const second = s.ideas.nextSites(true).projet;
  assert.equal(first[0], "https://x.com/home", "le fil d'abord");
  assert.equal(second[0], "https://x.com/home", "et à chaque tour");
  assert.deepEqual(first.slice(1), ["https://a.dev", "https://b.dev", "https://c.dev", "https://d.dev"], "la rotation continue sans le fil");
  assert.ok(isFeed("https://x.com/home") && isFeed("https://twitter.com/i/lists/123") && !isFeed("https://x.com/someone/status/1"));
  const p = ideasTourPrompt({ projet: first, design: [] }, [], []);
  assert.match(p, /https:\/\/x\.com\/home \(fil\)/);
  assert.match(p, /fais-le défiler 8 à 10 fois/);
  assert.match(p, /Ne like, ne suis, ne réponds, ne reposte rien/);
  assert.doesNotMatch(ideasTourPrompt({ projet: ["https://a.dev"], design: [] }, [], []), /\(fil\)|défiler 8 à 10/, "sans fil, rien en plus");
});

test("design : sorte notée par l'outil et par « design : … », recherche et note adaptées", async () => {
  const { store, hub, calls } = setup();
  const journal = new TaskJournal(store.db);
  const tour = journal.create(IDEAS_CHAT, IDEAS_TOUR_LABEL, "tour");
  const t = memoryTools(store, { taskId: () => tour, writeRefusal: () => "lecture seule" });
  t.note_idea.run({ kind: "design", title: "Grille éditoriale de Stripe Press", pitch: "Une grille à deux colonnes, des titres serrés, beaucoup d'air.", why: "Pour la page projets du portfolio", source_url: "https://press.stripe.com" });
  const d = store.ideas.get(1)!;
  assert.equal(d.kind, "design");
  assert.match(ideaDigPrompt(d), /référence design[\s\S]*Ce qui marche : Une grille[\s\S]*Où le réutiliser : Pour la page[\s\S]*« Comment le refaire »/);
  assert.doesNotMatch(ideaDigPrompt({ ...d, kind: "projet" }), /Comment le refaire/);
  assert.match(ideaNote({ ...d, status: "kept" }), /sorte: design[\s\S]*clark\/idee\/design[\s\S]*\*\*Où le réutiliser :\*\*/);

  const r = addIdeaFromOwner(hub, "Design : le menu de linear.app https://linear.app", false);
  const mine = store.ideas.get((r as { id: number }).id)!;
  assert.equal(mine.kind, "design");
  assert.equal(mine.title, "le menu de linear.app");
  const forced = addIdeaFromOwner(hub, "Une page de prix très claire", false, "design");
  assert.equal(store.ideas.get((forced as { id: number }).id)!.kind, "design");
  assert.equal(store.ideas.get((addIdeaFromOwner(hub, "Un projet tout simple", false) as { id: number }).id)!.kind, "projet");

  decideIdea(hub, 1, "start");
  await until(() => calls.length === 1);
  assert.match(calls[0].opts.prompt, /Je lance l'idée design #1[\s\S]*où tu l'appliquerais/);
});

test("idées d'avant la sorte design : la colonne est ajoutée, elles deviennent des projets", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-idees-migr-"));
  const path = join(dir, "clark.db");
  const first = new Store(path);
  first.db.exec("DROP TABLE ideas");
  first.db.exec("CREATE TABLE ideas (id INTEGER PRIMARY KEY, title TEXT NOT NULL, title_key TEXT NOT NULL, pitch TEXT NOT NULL, why TEXT, origin TEXT NOT NULL, source_url TEXT, source_label TEXT, status TEXT NOT NULL DEFAULT 'new', verdict TEXT, report TEXT, drop_reason TEXT, task_id INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
  first.db.exec("INSERT INTO ideas (title, title_key, pitch, origin) VALUES ('Vieille', 'vieille', 'Une vieille idée', 'scroll')");
  first.db.close();
  const again = new Store(path);
  assert.equal(again.ideas.get(1)!.kind, "projet");
  again.db.close();
});

test("idées à trier : creuser une idée ne la fait pas remonter (la carte voisine ne glisse pas sous le pointeur)", () => {
  const store = new Store(":memory:");
  const a = (store.ideas.add(idea("Brouillons modifiables")) as { id: number }).id;
  const b = (store.ideas.add(idea("Deux niveaux typographiques")) as { id: number }).id;
  const order = () => store.ideas.list().map((i) => i.id);
  assert.deepEqual(order(), [b, a]);
  store.ideas.setStatus(a, "digging");
  assert.deepEqual(order(), [b, a], "même ordre pendant qu'elle est creusée");
  store.ideas.setStatus(a, "kept");
  assert.deepEqual(order(), [b, a], "gardée : après celles à trier");
});
