import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { Store } from "../src/memory/store.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { effectOf } from "../src/policy/permissions.ts";
import { listSkills } from "../src/skills/library.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const METHOD = "1. Relire le devis envoyé.\n2. Vérifier la date limite.\n3. Écrire une relance courte, polie, avec la date.";
let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-skills-"));
  process.env.CLARK_SKILLS_DIR = join(dir, "skills");
  process.env.CLARK_CLAUDE_SKILLS_DIR = join(dir, "claude-skills");
});
afterEach(() => {
  delete process.env.CLARK_SKILLS_DIR;
  delete process.env.CLARK_CLAUDE_SKILLS_DIR;
});

/** Une tâche, et l'outil qui répond à la question posée à l'utilisateur. */
function setup(reply: string | null) {
  const store = new Store(":memory:");
  const taskId = new TaskJournal(store.db).create(1, "chat", "Relance le devis");
  const tools = memoryTools(store, { taskId: () => taskId, writeRefusal: () => null });
  const asked: string[] = [];
  store.questions.ask = ((q: { question: string }) => (asked.push(q.question), 1)) as typeof store.questions.ask;
  store.questions.wait = (async () => reply) as typeof store.questions.wait;
  return { store, tools, asked };
}

const skill = { name: "relance-devis", description: "Relancer un client sur un devis resté sans réponse", method: METHOD, source: "tâche du 2026-12-09, relance Studio Pixel" };

test("skill proposé : l'utilisateur voit la méthode exacte ; « Ranger » l'écrit dans les skills de Clark", async () => {
  const { tools, asked } = setup("Ranger");
  assert.match(await tools.propose_skill.run(skill), /^Skill « relance-devis » rangé, avec l'accord de l'utilisateur/);
  assert.match(asked[0], /^Ranger cette méthode dans les skills de Clark \?\n\nrelance-devis : Relancer un client/);
  assert.ok(asked[0].includes(METHOD), "le texte exact, avant de ranger");
  const file = join(dir, "skills", "relance-devis", "SKILL.md");
  const text = readFileSync(file, "utf8");
  assert.match(text, /^---\nname: relance-devis\ndescription: "Relancer un client sur un devis resté sans réponse"\n---\n\n1\. Relire le devis/);
  assert.match(text, /Proposé par Clark et validé par l'utilisateur/);
  assert.deepEqual(listSkills().map((s) => [s.name, s.source]), [["relance-devis", "clark"]], "il apparaît dans la liste");
});

test("skill proposé : refusé, rien n'est écrit, et il n'est plus jamais reproposé sous ce nom", async () => {
  const { tools, store } = setup("Ne pas ranger");
  assert.match(await tools.propose_skill.run(skill), /n'a pas voulu le ranger/);
  assert.ok(!existsSync(join(dir, "skills", "relance-devis")));
  const again = memoryTools(store, { taskId: () => 1, writeRefusal: () => null });
  assert.match(await again.propose_skill.run(skill), /a déjà refusé un skill « relance-devis »\. Ne le repropose pas/);
});

test("skill proposé : sans réponse, rien n'est écrit ; un nom déjà pris ou une tâche en lecture seule sont refusés", async () => {
  const { tools } = setup(null);
  assert.match(await tools.propose_skill.run(skill), /Pas de réponse.*n'est pas rangé/);
  assert.ok(!existsSync(join(dir, "skills", "relance-devis")));

  const ok = setup("Ranger");
  await ok.tools.propose_skill.run(skill);
  assert.match(await ok.tools.propose_skill.run(skill), /Un skill porte déjà ce nom : relance-devis/);

  const ro = memoryTools(new Store(":memory:"), { taskId: () => 1, writeRefusal: () => "Lecture seule : refusé." });
  await assert.rejects(ro.propose_skill.run({ ...skill, name: "autre" }), /Lecture seule/);
  assert.equal(effectOf("mcp__memory__propose_skill"), "write");
});

test("skill proposé : la consigne dit quand le proposer, et quand ne pas le faire", () => {
  assert.match(buildSystemPrompt(new Store(":memory:"), "/nope"), /propose de la ranger comme skill avec propose_skill.*pas pour un cas unique/);
});

test("skill proposé avec des annexes : l'utilisateur les voit en entier, elles sont rangées à côté du SKILL.md", async () => {
  const { tools, asked } = setup("Ranger");
  const annexes = [{ file: "exemples.md", content: "Exemple : relance envoyée trois jours après le devis, une phrase." }];
  assert.match(await tools.propose_skill.run({ ...skill, annexes }), /rangé/);
  assert.ok(asked[0].includes("--- exemples.md ---") && asked[0].includes(annexes[0].content), "le texte exact de l'annexe, avant de ranger");
  assert.equal(readFileSync(join(dir, "skills", "relance-devis", "exemples.md"), "utf8"), `${annexes[0].content}\n`);
});

test("skill proposé : une annexe au nom invalide ou en double est refusée, rien n'est écrit", async () => {
  const { saveSkill } = await import("../src/skills/library.ts");
  const bad = (file: string) => saveSkill({ ...skill, name: `essai-${file.length}`, annexes: [{ file, content: "Un contenu assez long pour passer." }] });
  for (const file of ["../fuite.md", "SKILL.md", "notes.txt", "Majuscule.md"]) assert.ok("error" in bad(file), file);
  const twice = saveSkill({ ...skill, name: "essai-double", annexes: [{ file: "a.md", content: "x".repeat(30) }, { file: "a.md", content: "y".repeat(30) }] });
  assert.ok("error" in twice);
  assert.ok(!existsSync(join(dir, "skills", "essai-double")));
});
