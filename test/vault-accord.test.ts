import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../src/memory/store.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const NOTE = "Clark/Projets/Portfolio.md";
const fiche = (point: string, perso = "Mes notes") => ["# Portfolio", "", "<!-- clark:portfolio:debut -->", point, "<!-- clark:portfolio:fin -->", "", "## Notes personnelles", perso, ""].join("\n");

function setup(vaultAccord: boolean) {
  const root = mkdtempSync(join(tmpdir(), "clark-accord-"));
  mkdirSync(join(root, "Clark", "Projets"), { recursive: true });
  writeFileSync(join(root, NOTE), fiche("- Ancien point"));
  process.env.CLARK_OBSIDIAN_VAULT = root;
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const autoId = store.automations.create({ name: "Suivi Obsidian", prompt: "Mets à jour la fiche Portfolio", frequency: "daily", time: "21:30", vaultAccord });
  const taskId = journal.create(5_000_001, "automation", "x");
  const run = store.automations.startRun(autoId, "2026-12-09T21:30", false);
  store.automations.updateRun(run, { status: "started", task_id: taskId, phase: null });
  const tools = memoryTools(store, { taskId: () => taskId, writeRefusal: () => null });
  const fp = async () => (await tools.vault_read.run({ note: "Portfolio" })).match(/empreinte ([0-9a-f]{16})/)![1];
  return { root, store, tools, fp, done: () => { delete process.env.CLARK_OBSIDIAN_VAULT; rmSync(root, { recursive: true, force: true }); } };
}

/** Répond à la prochaine question de Clark (comme Camille sur la carte), et rend son texte. */
async function answer(store: Store, text: string, before?: () => void): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const q = store.questions.pending()[0];
    if (q) {
      before?.();
      store.questions.answer(q.id, text);
      return q.question;
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("aucune question posée");
}

test("accord avant écriture : rien à écrire, ni question ni réécriture", async () => {
  const s = setup(true);
  try {
    const r = await s.tools.vault_update_block.run({ note: NOTE, content: "- Ancien point", empreinte: await s.fp() });
    assert.match(r, /déjà à jour/);
    assert.equal(s.store.questions.pending().length, 0);
  } finally {
    s.done();
  }
});

test("accord avant écriture : Camille dit « Écrire », le bloc change et ses notes restent ; « Ne pas écrire », rien ne change", async () => {
  const s = setup(true);
  try {
    const writing = s.tools.vault_update_block.run({ note: NOTE, content: "- Nouveau point", empreinte: await s.fp() });
    const asked = await answer(s.store, "Écrire");
    assert.match(asked, /Accord avant écriture \(Suivi Obsidian\)/);
    assert.match(asked, /- Nouveau point/, "la question montre le nouveau contenu");
    assert.match(await writing, /mis à jour/);
    assert.equal(readFileSync(join(s.root, NOTE), "utf8"), fiche("- Nouveau point"));

    const refused = s.tools.vault_update_block.run({ note: NOTE, content: "- Encore", empreinte: await s.fp() });
    await answer(s.store, "Ne pas écrire");
    assert.match(await refused, /rien n'est écrit/);
    assert.equal(readFileSync(join(s.root, NOTE), "utf8"), fiche("- Nouveau point"));
  } finally {
    s.done();
  }
});

test("accord avant écriture : la fiche modifiée pendant l'attente, rien n'est écrit (édition concurrente)", async () => {
  const s = setup(true);
  try {
    const writing = s.tools.vault_update_block.run({ note: NOTE, content: "- Point de Clark", empreinte: await s.fp() });
    // Camille ajoute une décision à la main dans Obsidian pendant que la question attend, puis dit « Écrire ».
    await answer(s.store, "Écrire", () => writeFileSync(join(s.root, NOTE), fiche("- Ancien point", "Mes notes\n- Décision : livrer le 20 décembre")));
    assert.match(await writing, /Conflit/);
    assert.equal(readFileSync(join(s.root, NOTE), "utf8"), fiche("- Ancien point", "Mes notes\n- Décision : livrer le 20 décembre"), "sa décision est intacte");
  } finally {
    s.done();
  }
});

test("sans le réglage, l'écriture du bloc ne demande rien (comme avant)", async () => {
  const s = setup(false);
  try {
    assert.match(await s.tools.vault_update_block.run({ note: NOTE, content: "- Sans accord", empreinte: await s.fp() }), /mis à jour/);
    assert.equal(s.store.questions.pending().length, 0);
  } finally {
    s.done();
  }
});
