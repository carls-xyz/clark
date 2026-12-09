import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { cleanSuggestions, extractSuggestions, suggestionsFor } from "../src/core/suggestions.ts";
import { snapshot, threadView } from "../src/gateway/web.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";
import { waitFor } from "./_wait.ts";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null };

const REPLY = `J'ai deux pistes pour la page d'accueil : garder la grille, ou passer à une seule colonne.

<propositions>
- Garde la grille
- Passe à une colonne
- Montre-moi les deux
</propositions>`;

function setup(reply = REPLY) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const fake = (async () => ({ text: reply, costUsd: 0, status: "done" })) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute: fake });
  return { store, journal, conversation, hub };
}

test("propositions : le bloc est retiré du texte, les réponses gardées dans l'ordre", () => {
  const r = extractSuggestions(REPLY);
  assert.equal(r.text, "J'ai deux pistes pour la page d'accueil : garder la grille, ou passer à une seule colonne.");
  assert.deepEqual(r.suggestions, ["Garde la grille", "Passe à une colonne", "Montre-moi les deux"]);
  // Bloc coupé en route (pas de balise fermante) : rien de visible ne reste.
  const cut = extractSuggestions("Je lance ?\n<propositions>\n- Oui\n- Non");
  assert.equal(cut.text, "Je lance ?");
  assert.deepEqual(cut.suggestions, ["Oui", "Non"]);
});

test("propositions : courtes, sans doublon, 4 au plus, et jamais une seule", () => {
  const long = "x".repeat(61);
  assert.deepEqual(cleanSuggestions(["- Oui", "- oui", `- ${long}`, "1. Non", "* « Plus tard »", "- Autre", "- Encore une"]), ["Oui", "Non", "Plus tard", "Autre"]);
  assert.deepEqual(cleanSuggestions(["- Oui"]), [], "une seule : pas un choix");
  assert.deepEqual(cleanSuggestions(["x".repeat(60), "Non"]), ["x".repeat(60), "Non"], "60 caractères passent");
  // Un bloc vide ou d'une ligne est retiré du texte quand même.
  assert.deepEqual(extractSuggestions("Fait.\n<propositions>\n- Merci\n</propositions>"), { text: "Fait.", suggestions: [] });
});

test("propositions : sans bloc, le texte reste tel quel et rien n'est proposé", () => {
  const text = "La PR #42 est fusionnée.\n\n- tests verts\n- rien à faire de ton côté";
  assert.deepEqual(extractSuggestions(text), { text, suggestions: [] });
  const { conversation } = setup();
  const m = conversation.add({ chatId: OWNER_CHAT, role: "clark", text });
  assert.equal(m.text, text);
  assert.equal(m.suggestions, null);
  assert.deepEqual(threadView([m])[0].suggestions, []);
});

test("propositions : seul un message de Clark en porte ; le tien garde son texte", () => {
  const { conversation } = setup();
  const mine = conversation.add({ chatId: OWNER_CHAT, role: "user", text: REPLY, source: "web" });
  assert.equal(mine.text, REPLY);
  assert.equal(mine.suggestions, null);
});

test("propositions : gardées en base, servies sous le dernier message de Clark, masquées après ta réponse", async () => {
  const { hub, conversation, journal } = setup();
  await hub.enqueue(OWNER_CHAT, "Tu me proposes quoi pour l'accueil ?", "chat", "web");
  await waitFor(() => conversation.recent(OWNER_CHAT).some((m) => m.role === "clark"));
  const saved = conversation.recent(OWNER_CHAT).find((m) => m.role === "clark")!;
  // En base : texte nettoyé, propositions à part (elles survivent à un rechargement).
  assert.doesNotMatch(saved.text, /propositions/);
  assert.deepEqual(JSON.parse(saved.suggestions!), ["Garde la grille", "Passe à une colonne", "Montre-moi les deux"]);
  // Le résultat de la tâche (Activité) n'a pas le bloc non plus.
  assert.doesNotMatch(journal.get(saved.task_id!)!.result ?? "", /propositions/);

  let view = snapshot(hub).messages;
  assert.deepEqual(view.at(-1)!.suggestions, ["Garde la grille", "Passe à une colonne", "Montre-moi les deux"]);
  assert.ok(view.slice(0, -1).every((m) => m.suggestions.length === 0));

  // Une note du système après la réponse (étape, accord) ne les cache pas.
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: "Je continue.", taskId: saved.task_id! });
  assert.equal(suggestionsFor(conversation.recent(OWNER_CHAT)).get(saved.id)?.length, 3);

  // Camille répond (clic ou texte tapé) : elles disparaissent, même si la réponse de Clark n'est pas encore là.
  conversation.add({ chatId: OWNER_CHAT, role: "user", text: "Garde la grille", source: "web" });
  view = snapshot(hub).messages;
  assert.ok(view.every((m) => m.suggestions.length === 0));
});

test("propositions : la consigne est dans le prompt de conversation", () => {
  const store = new Store(":memory:");
  const prompt = buildSystemPrompt(store, "/nonexistent-core-dir");
  assert.match(prompt, /<propositions>/);
  assert.match(prompt, /60 caractères au plus/);
  assert.match(prompt, /Pas de bloc quand rien n'attend l'utilisateur/);
  assert.doesNotMatch(prompt, /\{\{REPONSES_PROPOSEES\}\}/);
});
