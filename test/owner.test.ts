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
