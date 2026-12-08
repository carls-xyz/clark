import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { paths, type Config } from "../src/config.ts";
import { improveSources } from "../src/core/improve.ts";
import { OWNER_CHAT } from "../src/core/hub.ts";
import { createCodexEngine } from "../src/engines/codex.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

/**
 * Non-régression des 26 et 27 novembre 2026 : « Codex n'a pas pu ouvrir de conversation : error creating
 * thread: failed to load AGENTS.md instructions ». Codex, lancé depuis workspace/, remontait jusqu'au
 * AGENTS.md du dépôt de Clark, fermé par son bac à sable : chaque `thread/start` échouait (veille, brief,
 * idées, conversation). Correctif : `project_root_markers = []` en clé de premier niveau de config.toml,
 * écrit par `writeCodexConfig` au démarrage (`connect()`).
 *
 * Le moteur est lancé par son VRAI chemin de démarrage (sans l'option `transport`, qui saute
 * `writeCodexConfig`) : un faux binaire `codex`, placé en tête du PATH, joue l'app-server. À `thread/start`,
 * il lit le config.toml de son CODEX_HOME et refuse d'ouvrir le fil, avec l'erreur réelle, si la ligne n'y
 * est pas en premier niveau (avant toute table). Il ne lit que la présence de cette ligne : le fichier
 * porte le jeton interne, rien n'en est affiché.
 *
 * Limite : le faux Codex ne prouve que la configuration écrite et le dossier transmis à `thread/start`,
 * pas ce que le vrai Codex charge (par exemple l'AGENTS.md d'une copie de travail).
 */

const config: Config = {
  telegram: null,
  hasApiKey: false,
  engine: "codex",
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

const root = mkdtempSync(join(tmpdir(), "clark-codex-agents-md-"));
after(() => rmSync(root, { recursive: true, force: true }));
// La consigne du moteur liste les skills : un dossier vide, pas ceux de l'utilisateur (fermés dans le bac à sable).
process.env.CLARK_CLAUDE_SKILLS_DIR = mkdtempSync(join(root, "skills-"));

const AGENTS_ERROR = "error creating thread: failed to load AGENTS.md instructions";
const CAUSE = "conversation Codex impossible";

/**
 * Le faux `codex app-server` (CommonJS, lancé par le Node qui fait tourner les tests). Mode « normal » :
 * il juge le config.toml tel quel. Mode « sans-marqueurs » : il le juge sans la ligne, comme une version
 * de Clark qui ne l'écrirait pas (la panne de novembre).
 */
function fakeCodexSource(mode: "normal" | "sans-marqueurs") {
  return `#!${process.execPath}
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const MODE = ${JSON.stringify(mode)};
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");

// La ligne doit être en premier niveau : après la première table TOML, elle appartiendrait à cette table.
// Seule sa présence est lue ; le contenu du fichier (jeton interne) n'est jamais écrit nulle part.
function markersAtTopLevel() {
  let text;
  try {
    text = fs.readFileSync(path.join(process.env.CODEX_HOME || "", "config.toml"), "utf8");
  } catch {
    return false;
  }
  const lines = text.split("\\n");
  for (const raw of MODE === "sans-marqueurs" ? lines.filter((l) => !/^\\s*project_root_markers\\s*=/.test(l)) : lines) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) return false;
    if (/^project_root_markers\\s*=\\s*\\[\\s*\\]$/.test(line)) return true;
  }
  return false;
}

const threads = new Map();
let next = 1;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined) return; // notifications (« initialized ») et réponses : rien à faire
  const reply = (result) => send({ id: msg.id, result });
  const fail = (code, message) => send({ id: msg.id, error: { code, message } });
  const p = msg.params || {};
  switch (msg.method) {
    case "initialize":
      return reply({ userAgent: "faux-codex" });
    case "account/read":
      return reply({ account: { type: "chatgpt", email: null, planType: "plus" }, requiresOpenaiAuth: true });
    case "account/rateLimits/read":
      return reply({ rateLimits: { planType: "plus", primary: null, secondary: null } });
    case "thread/start": {
      if (!markersAtTopLevel()) return fail(-32603, ${JSON.stringify(AGENTS_ERROR)});
      const id = "fil-" + next++;
      threads.set(id, p.cwd);
      return reply({ thread: { id } });
    }
    case "turn/start": {
      const threadId = p.threadId;
      reply({ turn: { id: "tour-1", status: "inProgress" } });
      send({ method: "item/completed", params: { threadId, turnId: "tour-1", item: { type: "agentMessage", id: "m1", text: "Fil ouvert dans : " + threads.get(threadId), phase: "final_answer" } } });
      send({ method: "turn/completed", params: { threadId, turn: { id: "tour-1", status: "completed", error: null } } });
      return;
    }
    default:
      return fail(-32601, "méthode non simulée : " + msg.method);
  }
});
`;
}

/** Un dossier qui contient le faux `codex`, exécutable. */
function fakeCodexDir(mode: "normal" | "sans-marqueurs") {
  const dir = join(root, `bin-${mode}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "codex"), fakeCodexSource(mode), { mode: 0o755 });
  return dir;
}

/** Le scénario : un vrai démarrage du moteur (sans `transport`), le faux `codex` en tête du PATH le temps du test. */
async function scenario(mode: "normal" | "sans-marqueurs", runs: { label: string; cwd?: string }[]) {
  const dir = mkdtempSync(join(root, `${mode}-`));
  const codexHome = join(dir, "codex-home");
  const db = join(dir, "clark.db");
  const store = new Store(db);
  const journal = new TaskJournal(store.db);
  const engine = createCodexEngine({ codexHome, db });
  const oldPath = process.env.PATH;
  // spawnCodex reçoit codexProcessEnv → agentEnv, qui garde PATH (liste blanche) : le faux binaire est trouvé.
  process.env.PATH = [fakeCodexDir(mode), oldPath].filter(Boolean).join(delimiter);
  const tasks: { id: number; status: string; text: string }[] = [];
  try {
    for (const r of runs) {
      const id = journal.create(OWNER_CHAT, r.label, "Un tour de veille");
      const res = await engine.execute({ config, store, journal }, id, {
        prompt: "Un tour de veille",
        resume: undefined,
        approve: async () => false,
        mode: "new",
        ...(r.cwd ? { cwd: r.cwd, codeTask: true } : {}),
      });
      tasks.push({ id, status: journal.get(id)!.status, text: res.text });
    }
  } finally {
    process.env.PATH = oldPath;
    engine.close();
  }
  const configWritten = existsSync(join(codexHome, "config.toml"));
  const readings = improveSources({ db: store.db, logFile: "/dev/null", alerts: () => ({ seen: {}, active: {}, gone: {}, history: [] }), stalled: () => [] }).tasks(new Date());
  store.db.close();
  return { tasks, readings, configWritten };
}

const isAgentsCause = (r: { source: string; example: string }) => r.source === "task" && r.example.includes(`(${CAUSE})`);

test("AGENTS.md : avec project_root_markers écrit au démarrage, le fil s'ouvre et la cause « conversation Codex impossible » n'apparaît pas", async () => {
  const copie = join(root, "copie-de-travail");
  mkdirSync(copie, { recursive: true });
  const { tasks, readings, configWritten } = await scenario("normal", [{ label: "heartbeat" }, { label: "dev:41", cwd: copie }]);
  // Une seule comparaison : en cas de régression, l'écart montre le résultat des tâches et la cause classée.
  assert.deepEqual(
    { taches: tasks.map((t) => [t.status, t.text]), causes: readings.map((r) => r.example) },
    {
      // Dossier transmis à thread/start : workspace par défaut, la copie de travail telle quelle pour une tâche de code.
      taches: [
        ["done", `Fil ouvert dans : ${paths.workspace}`],
        ["done", `Fil ouvert dans : ${copie}`],
      ],
      causes: [],
    },
    "les deux fils s'ouvrent, aucune occurrence de la cause « conversation Codex impossible »",
  );
  assert.equal(readings.filter(isAgentsCause).length, 0);
  assert.ok(configWritten, "writeCodexConfig a écrit config.toml dans le CODEX_HOME du test");
});

test("AGENTS.md : sans la ligne en premier niveau, la panne de novembre est reproduite et classée « conversation Codex impossible »", async () => {
  const { tasks, readings } = await scenario("sans-marqueurs", [{ label: "heartbeat" }, { label: "heartbeat" }]);

  for (const t of tasks) {
    assert.equal(t.status, "failed");
    assert.ok(t.text.startsWith("Codex n'a pas pu ouvrir de conversation : "), "le résultat commence par la cause attendue");
    assert.ok(t.text.includes("failed to load AGENTS.md"), "l'erreur de Codex est transmise");
  }

  // Une seule signature pour les deux échecs : même étiquette, même cause, même détail → même condensé, compté deux fois.
  const hits = readings.filter(isAgentsCause);
  assert.equal(hits.length, 1, "une seule signature pour le même scénario");
  assert.equal(hits[0].count, 2);
  assert.match(hits[0].signature, /^[0-9a-f]{10}$/);

  // Stable d'une base à l'autre : le même scénario, rejoué ailleurs, donne la même signature.
  const again = await scenario("sans-marqueurs", [{ label: "heartbeat" }]);
  assert.deepEqual(again.readings.filter(isAgentsCause).map((r) => r.signature), [hits[0].signature]);
});
