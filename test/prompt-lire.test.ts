import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { Store } from "../src/memory/store.ts";

const dir = mkdtempSync(join(tmpdir(), "clark-prompt-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("Clark lit lui-même au lieu de faire coller des commandes à Charles, et dit où est le bouton Lancer", () => {
  const p = buildSystemPrompt(new Store(":memory:"), dir);
  assert.match(p, /Cherche toi-même avant de demander/);
  assert.match(p, /Ne lui fais jamais copier une commande qui ne fait que lire/);
  assert.match(p, /le bouton Lancer apparaît dans le panneau Terminal de l'interface web, sur le Mac \(pas dans la conversation, pas sur le téléphone\)/);
});
