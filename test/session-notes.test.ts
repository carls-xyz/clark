import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation, FRESH_CONTEXT_NOTE } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { parseSessionNote, sessionNoteForPrompt, sessionTranscript } from "../src/core/session-notes.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null };

const SUMMARY = JSON.stringify({
  resume: "Camille a préparé ses relances pour Studio Pixel et Banque du Nord.",
  decide: ["Relancer Studio Pixel lundi"],
  ouvert: ["Réponse de Banque du Nord attendue"],
  souvenirs: [{ kind: "project", content: "Camille prospecte Studio Pixel et Banque du Nord pour des missions de design en décembre 2026." }],
});

function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const seenAtRun: string[] = [];
  const summaries: string[] = [];
  const execute = (async (deps: any, taskId: number) => {
    seenAtRun.push(sessionNoteForPrompt(store.db, OWNER_CHAT));
    deps.journal.finish(taskId, "done", "Voici tes relances.", 0);
    return { text: "Voici tes relances.", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  // Le même petit modèle titre la conversation et résume la séance : on reconnaît la demande.
  const titler = async (p: string) => {
    if (p.includes("Voici une séance de conversation")) {
      summaries.push(p);
      await new Promise((r) => setTimeout(r, 30)); // un modèle met un peu de temps
      return SUMMARY;
    }
    return "Relances clients";
  };
  const hub = createHub({ config, store, journal, conversation }, { execute, titler });
  return { store, conversation, hub, seenAtRun, summaries };
}

function age(c: Conversation, store: Store, hours: number) {
  const at = new Date(Date.now() - hours * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
  store.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, c.current(OWNER_CHAT));
  store.db.prepare("UPDATE conversation_current SET opened_at = ? WHERE chat_id = ?").run(at, OWNER_CHAT);
}

test("mémoire de séance : au contexte neuf, la séance est résumée avant la demande suivante, relue dans le prompt", async () => {
  const before = process.env.CLARK_NEW_CONVERSATION_HOURS;
  process.env.CLARK_NEW_CONVERSATION_HOURS = "4";
  try {
    const { store, conversation, hub, seenAtRun, summaries } = setup();
    await hub.enqueue(OWNER_CHAT, "Prépare mes relances pour Studio Pixel et Banque du Nord", "chat", "web");
    store.setSession(OWNER_CHAT, "session-1");
    assert.equal(seenAtRun[0], "", "pas de résumé tant qu'il n'y a pas eu de pause");

    age(conversation, store, 5);
    await hub.enqueue(OWNER_CHAT, "On en était où ?", "chat", "web");
    assert.equal(summaries.length, 1);
    assert.match(summaries[0], /[Ll]'utilisateur : Prépare mes relances/);
    assert.doesNotMatch(summaries[0], /On en était où/, "la nouvelle demande n'est pas dans la séance résumée");
    assert.match(seenAtRun[1], /Studio Pixel et Banque du Nord/, "le résumé est prêt quand la demande part");
    assert.match(seenAtRun[1], /Encore ouvert :\n- Réponse de Banque du Nord attendue/);

    const dir = mkdtempSync(join(tmpdir(), "clark-core-"));
    assert.match(buildSystemPrompt(store, dir), /## Séance précédente\n\nRésumé de la séance/);

    // Le fait durable est proposé, pas retenu d'office ; sa source dit d'où il vient.
    const proposed = store.db.prepare("SELECT content, status, source FROM memories WHERE content LIKE '%Studio Pixel%'").get() as { status: string; source: string };
    assert.equal(proposed.status, "proposed");
    assert.match(proposed.source, /Résumé de la séance du/);

    // Le contexte neuf suivant ne résume que la séance d'après.
    store.setSession(OWNER_CHAT, "session-2");
    age(conversation, store, 5);
    await hub.enqueue(OWNER_CHAT, "Autre chose", "chat", "web");
    assert.equal(summaries.length, 2);
    assert.match(summaries[1], /On en était où/);
    assert.doesNotMatch(summaries[1], /Prépare mes relances/);
  } finally {
    if (before === undefined) delete process.env.CLARK_NEW_CONVERSATION_HOURS;
    else process.env.CLARK_NEW_CONVERSATION_HOURS = before;
  }
});

test("mémoire de séance : réponse illisible ou vide, rien de rangé ; séance sans message de Camille, pas de résumé", () => {
  assert.equal(parseSessionNote("pas de JSON"), null);
  assert.equal(parseSessionNote('{"resume": "  "}'), null);
  const n = parseSessionNote('Voilà : {"resume":"Un point.","decide":"pas une liste","ouvert":["a","",3],"souvenirs":[{"kind":"inconnu","content":"Camille vit à Paris."},{"content":"x"}]}');
  assert.deepEqual(n, { resume: "Un point.", decide: [], ouvert: ["a"], souvenirs: [{ kind: "fact", content: "Camille vit à Paris." }] });

  const store = new Store(":memory:");
  const conversation = new Conversation(store.db);
  conversation.add({ chatId: OWNER_CHAT, role: "clark", text: "Rappel : rendez-vous à 15 h." });
  assert.equal(sessionTranscript(conversation, conversation.current(OWNER_CHAT)), null);
  conversation.add({ chatId: OWNER_CHAT, role: "system", text: FRESH_CONTEXT_NOTE });
  assert.equal(sessionNoteForPrompt(store.db, OWNER_CHAT), "");
});
