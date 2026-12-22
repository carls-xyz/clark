import assert from "node:assert/strict";
import { test } from "node:test";
import { Conversation } from "../src/core/conversation.ts";
import { reviewPrompt } from "../src/core/memory-review.ts";
import { Store } from "../src/memory/store.ts";
import { heartbeatPrompt } from "../src/scheduler/heartbeat.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

function store() {
  const s = new Store(":memory:");
  new TaskJournal(s.db);
  new Conversation(s.db);
  return s;
}

test("souvenir ignoré avec sa raison : retenu, et pas reproposé, même reformulé", () => {
  const s = store();
  const p = s.propose({ kind: "fact", content: "L'utilisateur préfère les réunions le matin", source: "relecture" });
  assert.equal(p.outcome, "proposed");
  assert.ok(s.ignore(p.id, "C'est faux : je préfère l'après-midi"));
  const row = s.db.prepare("SELECT status, reject_reason, rejected_at FROM memories WHERE id = ?").get(p.id) as { status: string; reject_reason: string; rejected_at: string | null };
  assert.equal(row.status, "rejected");
  assert.equal(row.reject_reason, "C'est faux : je préfère l'après-midi");
  assert.ok(row.rejected_at);
  // Le même texte, puis une reformulation proche : refusés, avec la raison donnée.
  const again = s.propose({ kind: "fact", content: "L'utilisateur préfère les réunions le matin", source: "relecture" });
  assert.deepEqual(again, { outcome: "rejected_before", id: p.id, reason: "C'est faux : je préfère l'après-midi" });
  assert.equal(s.propose({ kind: "fact", content: "Il préfère ses réunions plutôt le matin", source: "relecture" }).outcome, "rejected_before");
  // Un souvenir différent passe.
  assert.equal(s.propose({ kind: "fact", content: "L'utilisateur fait du vélo le dimanche", source: "relecture" }).outcome, "proposed");
});

test("relecture de mémoire : les souvenirs ignorés et leur raison sont dans la consigne", () => {
  const prompt = reviewPrompt([{ id: 1, role: "user", text: "salut", created_at: "2026-12-01 10:00:00" }], [], [{ id: 7, content: "Il aime le café", reason: "Pas utile à retenir" }]);
  assert.match(prompt, /Déjà ignoré par l'utilisateur \(ne le repropose pas, même reformulé/);
  assert.match(prompt, /#7 Il aime le café — raison : Pas utile à retenir/);
  assert.match(prompt, /À ne pas retenir[^\n]*l'état d'un travail \(PR ouverte ou fusionnée/, "une PR fusionnée ne devient pas un souvenir");
  assert.doesNotMatch(reviewPrompt([{ id: 1, role: "user", text: "salut", created_at: "2026-12-01 10:00:00" }], []), /Déjà ignoré/);
});

test("idée écartée : sa raison est montrée au tour d'idées, et une reformulation n'est pas reproposée", () => {
  const s = store();
  const a = s.ideas.add({ title: "Bot Discord pour suivre les commandes Shopify", pitch: "…", origin: "scroll" });
  assert.equal(a.outcome, "added");
  s.ideas.setStatus(a.id!, "dropped", { dropReason: "Pas pour moi : je n'utilise pas Discord" });
  assert.ok(s.ideas.knownTitles().includes("Bot Discord pour suivre les commandes Shopify (écartée : Pas pour moi : je n'utilise pas Discord)"));
  assert.equal(s.ideas.add({ title: "Un bot Discord qui suit les commandes Shopify", pitch: "…", origin: "scroll" }).outcome, "dropped_before");
  // Une idée lancée par l'utilisateur lui-même passe toujours.
  assert.equal(s.ideas.add({ title: "Un bot Discord qui suit les commandes Shopify", pitch: "…", origin: "toi" }).outcome, "added");
});

test("tour de veille : un refus dit pourquoi (la raison choisie et les mots de l'utilisateur)", () => {
  const declined = { id: 1, title: "Relancer Studio Pixel", status: "declined", decline_kind: "deja_fait", decline_reason: "je l'ai appelé hier", outcome: null, feedback: null } as never;
  const prompt = heartbeatPrompt([], [declined]);
  assert.match(prompt, /- Relancer Studio Pixel : refusé : déjà fait \(« je l'ai appelé hier »\)/);
});
