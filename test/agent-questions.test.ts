import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { delegationsOf } from "../src/core/delegation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { installAgentQuestions } from "../src/dev/agent-question-triage.ts";
import { cardText, needsAccord, NO_ACCORD_REPLY, parseTriage, remoteTriage, validTriage } from "../src/dev/agent-questions.ts";
import { addProject, messageDevTask, startDevTask } from "../src/dev/runner.ts";
import { readThread } from "../src/dev/thread.ts";
import { Store } from "../src/memory/store.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Les données « d'avant » de ces tests portent le prénom de l'utilisateur : celui de son réglage.
process.env.CLARK_OWNER_NAME = "Camille";

/**
 * Les questions d'un agent de code : Clark tranche ce que le brief permet de trancher, sans interrompre
 * L'utilisateur ; le reste part sur la carte de question, avec sa recommandation, et l'agent attend dans son tour.
 * La réponse revient toujours à la tâche existante : ni nouvelle tâche, ni binôme.
 */

const root = mkdtempSync(join(tmpdir(), "clark-agent-q-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
after(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo(name: string) {
  const dir = join(root, name);
  execFileSync("mkdir", ["-p", dir]);
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "projets.css"), ".titre { font-size: 1rem; }\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "départ");
  return dir;
}
const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

// Le brief d'origine de la #36 : il est dans la mission, pas dans la consigne de la tâche (déplacée de projet).
const BRIEF =
  "Dans carls-xyz/portfolio, améliore une seule chose dans la hiérarchie de /projets sur mobile. Choisis une seule retouche qui rend les titres de projets plus lisibles, sans changer les couleurs, le contenu ni les dossiers.";
const INSTRUCTION = "Pars de main sur une nouvelle branche pour cette retouche mobile. Laisse la PR #14 intacte.";

/** Un agent qui pose sa question en plein tour avec l'outil ask_user, puis termine avec la réponse reçue. */
function setup(question: { question: string; options: string[] }, judge: (prompt: string) => Promise<string>) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const replies: string[] = [];
  const turns: string[] = [];
  const fake = (async (deps: any, taskId: number, opts: RunOptions) => {
    turns.push(deps.journal.get(taskId).label);
    const tools = memoryTools(deps.store, { taskId: () => taskId, writeRefusal: () => null });
    const reply = await tools.ask_user.run(question);
    replies.push(reply);
    writeFileSync(join(opts.cwd!, "projets.css"), ".titre { font-size: 1.25rem; }\n");
    deps.journal.finish(taskId, "done", `Fait, d'après : ${reply}\nBILAN : réussi`, 0);
    return { text: "fini", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake, executors: { claude: fake, codex: fake }, judge });
  const uninstall = installAgentQuestions(hub);
  after(uninstall);
  return { store, journal, hub, replies, turns, uninstall };
}

/** La mission d'origine, telle que la conversation l'a déléguée au projet. */
function brief(store: Store, journal: TaskJournal) {
  const parent = journal.create(OWNER_CHAT, "chat", "Sur le portfolio, rends les titres de /projets plus lisibles sur mobile. Ne touche ni aux couleurs, ni au contenu, ni aux dossiers.");
  delegationsOf(store.db).add(parent, "code", BRIEF, "portfolio");
}

test("tri : élargir, préférence inconnue ou accord renvoient à l'utilisateur, même si le juge dit « clark »", () => {
  const q = "Souligner les titres ou les agrandir ?";
  const opts = ["Souligner", "Agrandir"];
  const clark = parseTriage('{"route":"clark","decision":"Agrandir les titres","why":"le brief demande des titres plus lisibles"}', q, opts);
  assert.deepEqual(clark, { route: "clark", decision: "Agrandir les titres", why: "le brief demande des titres plus lisibles" });
  assert.equal(parseTriage('{"route":"clark","decision":"Refaire aussi la page d\'accueil","widens":true}', q, opts)?.route, "user", "mission élargie");
  assert.equal(parseTriage('{"route":"clark","decision":"Titres en anglais","preference":true}', q, opts)?.route, "user", "préférence inconnue");
  const del = parseTriage('{"route":"clark","decision":"Supprimer le dossier old/"}', "Je supprime le dossier old/ ?", ["Oui", "Non"]);
  assert.deepEqual(del, { route: "user", why: "", recommendation: null, accord: true }, "un accord n'est jamais tranché par Clark");
  assert.equal(parseTriage("pas de JSON", q, opts), null);
  assert.equal(parseTriage('{"route":"clark","decision":""}', q, opts)?.route, "user", "décision vide");

  for (const s of ["Je supprime le dossier old/ ?", "je pousse sur main ?", "fusionner la PR #14", "modifier le .env", "envoyer un mail au client"]) assert.ok(needsAccord(s), s);
  for (const s of ["Souligner les titres ou les grossir ?", "supprimer le soulignement au survol", "mettre l'image dans public/images", "design tokens"]) assert.ok(!needsAccord(s), s);

  assert.equal(
    cardText("Titres en anglais ou en français ?", { route: "user", why: "rien ne le dit", recommendation: "En français", accord: false }),
    "Titres en anglais ou en français ?\nClark recommande : En français (rien ne le dit).",
  );
  assert.match(cardText("Je supprime old/ ?", { route: "user", why: "", recommendation: null, accord: true }), /demande ton accord : l'agent attend/);
});

test("hors du processus principal, sans adresse interne : pas de tri, la carte habituelle", async () => {
  const saved = process.env.CLARK_INTERNAL_URL;
  delete process.env.CLARK_INTERNAL_URL;
  assert.equal(await remoteTriage({ taskId: 1, question: "x ?", options: [] }), null);
  if (saved) process.env.CLARK_INTERNAL_URL = saved;
});

test("cas 1 : Clark retrouve le brief de la #36 et tranche sans interrompre l'utilisateur, dans le tour en cours", async () => {
  const prompts: string[] = [];
  const { store, journal, hub, replies, turns } = setup(
    { question: "Deux retouches possibles sur mobile : souligner les titres de projets, ou les agrandir et les passer en gras ?", options: ["Souligner les titres", "Agrandir et graisser les titres"] },
    async (prompt) => {
      prompts.push(prompt);
      // Le juge ne tranche que s'il voit le brief : c'est lui qui fixe « titres plus lisibles, mêmes couleurs ».
      return prompt.includes("sans changer les couleurs, le contenu ni les dossiers")
        ? JSON.stringify({ route: "clark", decision: "Agrandis et graisse les titres de projets sous 640 px, sans toucher aux couleurs.", why: "Brief : rendre les titres de projets plus lisibles, sans changer les couleurs, le contenu ni les dossiers.", widens: false, preference: false, accord: false })
        : JSON.stringify({ route: "user", why: "pas de brief", recommendation: null, widens: false, preference: true, accord: false });
    },
  );
  brief(store, journal);
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio-1") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: INSTRUCTION }) as any;
  await until(() => replies.length === 1);

  assert.match(replies[0], /^Décision de Clark \(d'après le brief de la tâche, l'utilisateur n'est pas interrompu\) : Agrandis et graisse les titres/);
  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM questions").get() as { n: number }).n, 0, "aucune carte de question");
  assert.match(prompts[0], /Question de l'agent : Deux retouches possibles/);
  const trace = readThread(store.dev.get(r.id)!).find((e) => e.who === "clark" && /Tranché sans t'interrompre/.test(e.text));
  assert.ok(trace, "une trace courte dans la Discussion");
  assert.match(trace!.text, /D'après : Brief : rendre les titres de projets plus lisibles/);

  await until(() => store.dev.get(r.id)!.status === "review");
  assert.deepEqual(turns, [`dev:${r.id}`], "un seul tour, celui de la tâche");
  assert.equal(store.dev.list().length, 1, "pas de nouvelle tâche");
  assert.equal(store.dev.get(r.id)!.duo, null, "pas de binôme");
});

test("cas 2 : le contexte manque, l'utilisateur reçoit une seule question avec la recommandation, sa réponse revient à la même tâche", async () => {
  const { store, journal, hub, replies, turns } = setup(
    { question: "Les intitulés des projets restent en français ou passent en anglais ?", options: ["En français", "En anglais"] },
    async () => JSON.stringify({ route: "user", why: "Ni le brief ni la discussion ne disent la langue des titres.", recommendation: "En français, comme le reste du site", widens: false, preference: true, accord: false }),
  );
  brief(store, journal);
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio-2") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: INSTRUCTION }) as any;
  await until(() => store.questions.pending().length === 1);

  const q = store.questions.pending()[0];
  assert.equal(q.question, "Les intitulés des projets restent en français ou passent en anglais ?\nClark recommande : En français, comme le reste du site (Ni le brief ni la discussion ne disent la langue des titres.).");
  assert.deepEqual(JSON.parse(q.options), ["En français", "En anglais"]);
  assert.equal(replies.length, 0, "l'agent attend dans son tour");
  assert.equal(store.dev.get(r.id)!.status, "working");
  assert.ok(hub.questions().some((x) => x.id === q.id), "la carte est affichée");

  // l'utilisateur répond dans la Discussion de la tâche : c'est la réponse à la question, pas une nouvelle mission.
  assert.equal(await messageDevTask(hub, r.id, "En français"), "done");
  await until(() => replies.length === 1);
  assert.equal(replies[0], "Réponse de l'utilisateur : En français");
  await until(() => store.dev.get(r.id)!.status === "review");

  assert.equal((store.db.prepare("SELECT COUNT(*) AS n FROM questions").get() as { n: number }).n, 1, "une seule question");
  assert.deepEqual(turns, [`dev:${r.id}`], "même tour, ni relance ni nouvelle tâche");
  assert.equal(store.dev.list().length, 1);
  assert.equal(store.dev.get(r.id)!.duo, null, "pas de binôme");
  const thread = readThread(store.dev.get(r.id)!);
  assert.ok(thread.some((e) => e.who === "clark" && /posée à toi : Les intitulés/.test(e.text)));
  assert.ok(thread.some((e) => e.who === "toi" && e.text === "Réponse à la question de l'agent : En français"));
});

test("cas 3 : l'option exige l'accord de l'utilisateur, l'agent attend, même si le juge voulait trancher", async () => {
  const { store, journal, hub, replies, turns } = setup(
    { question: "Pour alléger /projets, je supprime le dossier public/old-projets qui ne sert plus ?", options: ["Supprimer le dossier", "Le garder"] },
    async () => JSON.stringify({ route: "clark", decision: "Supprimer le dossier public/old-projets", why: "il ne sert plus", widens: false, preference: false, accord: false }),
  );
  brief(store, journal);
  const p = (await addProject(hub, { name: "portfolio", path: repo("portfolio-3") })) as any;
  const r = startDevTask(hub, { projectId: p.id, instruction: INSTRUCTION }) as any;
  await until(() => store.questions.pending().length === 1);

  const q = store.questions.pending()[0];
  assert.match(q.question, /\nCette option demande ton accord : l'agent attend ta réponse\.$/);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(replies.length, 0, "l'agent attend toujours");
  assert.equal(store.dev.get(r.id)!.status, "working");
  assert.ok(readThread(store.dev.get(r.id)!).some((e) => e.who === "clark" && /Elle demande ton accord : l'agent attend\./.test(e.text)));

  // Réponse depuis la carte : elle repart au même agent, dans le même tour.
  assert.ok(hub.answerQuestion(q.id, "Le garder"));
  await until(() => replies.length === 1);
  assert.equal(replies[0], "Réponse de l'utilisateur : Le garder");
  await until(() => store.dev.get(r.id)!.status === "review");
  assert.deepEqual(turns, [`dev:${r.id}`]);
  assert.equal(store.dev.list().length, 1);
  assert.equal(store.dev.get(r.id)!.duo, null);
});

test("sans réponse à une question d'accord : l'option reste interdite", () => {
  assert.match(NO_ACCORD_REPLY, /son accord n'est pas donné\. N'applique pas cette option/);
});

test("une question hors tâche de code ne passe pas par le tri", async () => {
  let judged = 0;
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config, store, journal, conversation: new Conversation(store.db) }, { judge: async () => (judged++, "{}") } as any);
  const uninstall = installAgentQuestions(hub);
  const task = journal.create(OWNER_CHAT, "redacteur:1", "x");
  const pending = memoryTools(store, { taskId: () => task, writeRefusal: () => null }).ask_user.run({ question: "Ton formel ou détendu ?", options: ["Formel", "Détendu"] });
  await until(() => store.questions.pending().length === 1);
  assert.equal(store.questions.pending()[0].question, "Ton formel ou détendu ?");
  store.questions.answer(store.questions.pending()[0].id, "Détendu");
  assert.equal(await pending, "Réponse de l'utilisateur : Détendu");
  assert.equal(judged, 0);
  uninstall();
});

test("triage : la question va à « user » ; l'ancienne valeur « camille » reste reconnue", () => {
  assert.equal(validTriage({ route: "user", why: "", recommendation: null, accord: false }), true);
  assert.equal(validTriage({ route: "camille", why: "", recommendation: null, accord: false }), true);
  assert.equal(validTriage({ route: "autre", accord: false }), false);
});
