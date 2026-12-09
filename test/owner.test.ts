import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { owner } from "../src/core/owner.ts";
import { buildSystemPrompt, memoryRule } from "../src/core/prompt.ts";
import { SETTINGS, validate } from "../src/core/settings.ts";
import { Store } from "../src/memory/store.ts";

afterEach(() => {
  delete process.env.CLARK_OWNER_NAME;
});

test("sans prénom réglé, les consignes parlent de « l'utilisateur », jamais d'un prénom écrit en dur", () => {
  assert.equal(owner(), "l'utilisateur");
  const p = buildSystemPrompt(new Store(":memory:"), "/nope");
  assert.match(p, /Tu es Clark, l'agent personnel de l'utilisateur\./);
  assert.doesNotMatch(p, /Camille/);
  assert.match(memoryRule(), /« l'utilisateur, conversation du 2026-11-18 »/);
});

test("avec un prénom réglé, il remplace partout le propriétaire dans les consignes", () => {
  process.env.CLARK_OWNER_NAME = "Léa";
  const p = buildSystemPrompt(new Store(":memory:"), "/nope");
  assert.match(p, /Tu es Clark, l'agent personnel de Léa\./);
  assert.match(p, /Simplifier la vie de Léa/);
  assert.doesNotMatch(p, /\{\{OWNER\}\}|Camille/);
  process.env.CLARK_AUTO_SOUVENIRS = "lui";
  assert.match(memoryRule(), /Léa t'a laissé confirmer seul/);
  delete process.env.CLARK_AUTO_SOUVENIRS;
});

test("réglage « Ton prénom » : lettres, accents, tiret et apostrophe ; vide permis ; le reste refusé", () => {
  const d = SETTINGS.find((x) => x.key === "ownerName")!;
  assert.equal(d.env, "CLARK_OWNER_NAME");
  for (const ok of ["", "Léa", "Jean-Marc", "Zoë", "D'Arcy", "Anne Sophie"]) assert.equal(validate(d, ok), null, ok);
  for (const bad of ["<b>", "1Léa", "a".repeat(41), "Léa;rm"]) assert.notEqual(validate(d, bad), null, bad);
});

test("plus aucun prénom écrit en dur dans le code, sauf la constante qui relit les données d'avant", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
  const hits = walk("src")
    .filter((f) => /\.(ts|js|html)$/.test(f))
    .flatMap((f) => readFileSync(f, "utf8").split("\n").map((line, i) => ({ f, i, line })))
    .filter((x) => /\bCamille\b/.test(x.line) && !x.line.startsWith("export const LEGACY_OWNER = "));
  assert.deepEqual(hits.map((x) => `${x.f}:${x.i + 1}`), []);
});

test("une tâche d'avant (« Message de Camille : ») cite toujours la demande, pas la consigne interne", async () => {
  const { askedText } = await import("../src/tasks/journal.ts");
  assert.equal(askedText("[Affiché à 9 h]\nnote\n\nMessage de Camille : Rappelle-moi demain"), "Rappelle-moi demain");
  assert.equal(askedText("[Affiché à 9 h]\nnote\n\nMessage de l'utilisateur : Rappelle-moi demain"), "Rappelle-moi demain");
});
