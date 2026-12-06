import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { cleanTitle, organizeDevTask, renameDevTask, retitle, retitleBacklog, titleIsFinal } from "../src/dev/titles.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * Vue Code : un titre court écrit par Clark (jamais par-dessus un titre renommé), épingler, ranger une tâche
 * finie. Les rangées sortent des listes et restent retrouvables.
 */

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;

function setup(judge?: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config, store, journal, conversation: new Conversation(store.db) }, { ...(judge ? { titler: judge } : {}) } as any);
  const p = store.dev.addProject({ name: "portfolio", path: "/tmp/portfolio-inexistant", baseBranch: "main" });
  const mk = (title: string, status: any = "accepted") =>
    store.dev.create({ projectId: Number(p), title, instruction: `${title} — consigne complète`, engine: null, branch: `b-${Math.random()}`, worktree: "/tmp/x", status });
  return { store, hub, mk };
}

test("titre : nettoyé (JSON, guillemets, point final, longueur) ; « PR #n : » reste provisoire", () => {
  assert.equal(cleanTitle('{"title":"« Titres de /projets plus lisibles sur mobile. »"}'), "Titres de /projets plus lisibles sur mobile");
  assert.equal(cleanTitle("Analytics Vercel sur le portfolio"), "Analytics Vercel sur le portfolio");
  assert.equal(cleanTitle('{"title":""}'), null);
  assert.equal(cleanTitle("{pas du json"), null);
  assert.ok(cleanTitle(`{"title":"${"mot ".repeat(30)}"}`)!.length <= 60);
  assert.ok(titleIsFinal("Pied de page avec la date"), "titre d'un plan : bon tel quel");
  assert.ok(!titleIsFinal("PR #14 : Pars de main sur une nouvelle branche"));
  assert.ok(!titleIsFinal(undefined));
});

test("Clark écrit un titre court, garde « PR #n : », et ne réécrit jamais un titre renommé", async () => {
  const prompts: string[] = [];
  const { store, hub, mk } = setup(async (prompt) => {
    prompts.push(prompt);
    return '{"title":"Titres de /projets plus lisibles sur mobile"}';
  });
  const a = mk("Pars de `main` sur une nouvelle branche pour cette retouche mobile. Laisse la P…");
  const b = mk("PR #14 : Pars de main sur une nouvelle branche pour cette retouche mo…");
  const c = mk("Dans carls-xyz/portfolio, améliore une seule chose…");
  assert.equal(renameDevTask(hub, c, "  Hiérarchie   mobile  "), "done");
  assert.equal(store.dev.get(c)!.title, "Hiérarchie mobile");
  assert.equal(store.dev.get(c)!.title_auto, 2);

  assert.equal(await retitleBacklog(hub), 2, "deux titres provisoires, le renommé n'est pas touché");
  assert.equal(store.dev.get(a)!.title, "Titres de /projets plus lisibles sur mobile");
  assert.equal(store.dev.get(a)!.title_auto, 1);
  assert.equal(store.dev.get(b)!.title, "PR #14 : Titres de /projets plus lisibles sur mobile");
  assert.equal(store.dev.get(c)!.title, "Hiérarchie mobile");
  assert.match(prompts[0], /pas comment travailler : ni branche, ni PR/);
  assert.equal(await retitle(hub, a), false, "déjà titrée");

  assert.deepEqual(renameDevTask(hub, a, " "), { error: "Écris un titre" });
  assert.equal(renameDevTask(hub, 999, "x y"), "missing");
});

test("sans modèle rapide : les titres restent tels quels", async () => {
  const { store, hub, mk } = setup();
  const a = mk("Début de consigne");
  assert.equal(await retitleBacklog(hub), 0);
  assert.equal(store.dev.get(a)!.title_auto, 0);
});

test("épingler et ranger : une tâche finie se range, sort des listes, se ressort ; une tâche en cours ne se range pas", () => {
  const { store, hub, mk } = setup();
  const done = mk("Analytics Vercel");
  const live = mk("Hiérarchie mobile", "working");
  assert.equal(organizeDevTask(hub, live, { pinned: true }), "done");
  assert.equal(store.dev.get(live)!.pinned, 1);
  assert.deepEqual(organizeDevTask(hub, live, { archived: true }), { error: "Seule une tâche acceptée ou jetée se range." });

  assert.equal(organizeDevTask(hub, done, { pinned: true }), "done");
  assert.equal(organizeDevTask(hub, done, { archived: true }), "done");
  assert.equal(store.dev.get(done)!.archived, 1);
  assert.equal(store.dev.get(done)!.pinned, 0, "ranger retire l'épingle");
  assert.ok(!store.dev.list().some((t) => t.id === done), "rangée : hors de la liste");
  assert.deepEqual(store.dev.archivedList().map((t) => t.id), [done]);

  assert.equal(organizeDevTask(hub, done, { archived: false }), "done");
  assert.ok(store.dev.list().some((t) => t.id === done), "ressortie");
  assert.equal(organizeDevTask(hub, 999, { pinned: true }), "missing");
});

test("une tâche épinglée reste dans la liste même au-delà des plus récentes", () => {
  const { store, hub, mk } = setup();
  const old = mk("Vieille tâche épinglée");
  for (let i = 0; i < 5; i++) mk(`Récente ${i}`);
  organizeDevTask(hub, old, { pinned: true });
  assert.ok(store.dev.list(3).some((t) => t.id === old));
  assert.ok(!store.dev.list(3).some((t) => t.title === "Récente 0"), "la limite s'applique au reste");
});
