import assert from "node:assert/strict";
import { test } from "node:test";
import { Bot, GrammyError, HttpError } from "grammy";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { startReminders, remindersOf } from "../src/core/reminders.ts";
import { NotifyStore, setNotifyStore } from "../src/core/notify.ts";
import { redactSecrets } from "../src/core/redact.ts";
import { listenTelegram, telegramProblem } from "../src/gateway/telegram-poll.ts";
import { createTelegramQueue, QUEUE_MAX_MS, type Parcel } from "../src/gateway/telegram-queue.ts";
import { createTelegram } from "../src/gateway/telegram.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";
import { waitFor } from "./_wait.ts";

const config = { telegram: { token: "123:test", ownerId: 1 }, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const offline = () => new HttpError("Network request for 'sendMessage' failed!", new Error("ENOTFOUND"));
const refused = (code: number) => new GrammyError("refusé", { ok: false, error_code: code, description: "refusé" }, "sendMessage", {});

/** Hub et canal Telegram, avec un réseau qu'on coupe et qu'on rétablit. */
function setup(store = new Store(":memory:"), clock = { at: Date.parse("2026-12-22T13:00:00Z") }) {
  const journal = new TaskJournal(store.db);
  const hub = createHub({ config, store, journal, conversation: new Conversation(store.db) });
  const bot = new Bot(config.telegram!.token);
  const net = { up: true };
  const sent: { text: string; buttons: string[] }[] = [];
  bot.api.config.use(async (_prev, method, payload) => {
    if (method !== "sendMessage") return { ok: true, result: true } as never;
    if (!net.up) throw offline();
    const p = payload as { text: string; reply_markup?: { inline_keyboard?: { callback_data: string }[][] } };
    sent.push({ text: p.text, buttons: (p.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.callback_data) });
    return { ok: true, result: { message_id: sent.length, date: 0, chat: { id: 1, type: "private" } } } as never;
  });
  createTelegram(hub, { ...config.telegram!, bot, now: () => clock.at });
  const waiting = () => (store.db.prepare("SELECT type FROM telegram_queue ORDER BY id").all() as { type: string }[]).map((r) => r.type);
  return { store, journal, hub, net, sent, clock, waiting };
}

test("Telegram sans réseau : un rappel attend, puis part dans l'ordre avec le message suivant, en disant de quand il date", async () => {
  const s = setup();
  s.net.up = false;
  remindersOf(s.store.db).add("appeler Studio Pixel", "2026-12-22 13:00:00");
  startReminders(s.hub, () => new Date(s.clock.at))();
  await waitFor(() => s.waiting().length === 1);
  assert.equal(s.sent.length, 0);
  s.clock.at += 45 * 60_000;
  s.net.up = true;
  await s.hub.post(OWNER_CHAT, "Le réseau est revenu.");
  assert.equal(s.sent.length, 2);
  assert.match(s.sent[0].text, /^\(Message de \d\d:\d\d, retardé par une coupure de réseau\.\)\n\nRappel : appeler Studio Pixel$/);
  assert.equal(s.sent[1].text, "Le réseau est revenu.");
  assert.deepEqual(s.waiting(), []);
});

test("Telegram sans réseau : la file survit à un redémarrage", async () => {
  const store = new Store(":memory:");
  const first = setup(store);
  first.net.up = false;
  await first.hub.post(OWNER_CHAT, "Avant l'arrêt");
  assert.deepEqual(first.waiting(), ["message"]);
  const second = setup(store);
  await second.hub.post(OWNER_CHAT, "Après");
  assert.deepEqual(second.sent.map((m) => m.text), ["Avant l'arrêt", "Après"]);
});

test("Telegram sans réseau : une question ou un accord tranché entre-temps n'est plus envoyé ; ce qui attend encore l'est, avec ses boutons", async () => {
  const s = setup();
  s.net.up = false;
  const task = s.journal.create(OWNER_CHAT, "chat", "x");
  s.journal.setStatus(task, "running");
  const answered = s.store.questions.ask({ taskId: task, question: "Quel ton ?", options: ["Direct", "Formel"] });
  const open = s.store.questions.ask({ taskId: task, question: "Quelle date ?", options: ["Lundi", "Mardi"] });
  await waitFor(() => s.waiting().filter((t) => t === "question").length === 2);
  s.hub.answerQuestion(answered, "Direct");
  s.net.up = true;
  await s.hub.post(OWNER_CHAT, "Fini");
  assert.deepEqual(s.sent.map((m) => m.buttons).filter((b) => b.length), [[`qa:${open}:0`, `qa:${open}:1`]], "la question déjà répondue ne part pas");
  assert.equal(s.sent.at(-1)!.text, "Fini");
  assert.deepEqual(s.waiting(), []);
});

test("Telegram sans réseau : une alerte « à vérifier » n'est comptée remise qu'une fois partie, et une seule fois", async () => {
  const s = setup();
  s.net.up = false;
  const id = s.journal.create(OWNER_CHAT, "chat", "x");
  s.journal.finish(id, "needs_check", "Cette écriture a peut-être eu lieu", 0);
  await s.hub.recover();
  await s.hub.recover(); // un second démarrage la redemande
  assert.deepEqual(s.waiting(), ["alerte"]);
  assert.equal(s.journal.get(id)!.alerted_at, null);
  s.net.up = true;
  await s.hub.post(OWNER_CHAT, "Fini");
  assert.deepEqual(s.sent[0].buttons, [`task:resume:${id}`, `task:drop:${id}`]);
  assert.equal(s.sent.length, 2);
  assert.ok(s.journal.get(id)!.alerted_at);
});

test("file Telegram : gardée seulement si réessayer a un sens, abandonnée au bout d'un jour, retenue pendant les heures calmes", async () => {
  const store = new Store(":memory:");
  const sent: string[] = [];
  let fail: (() => Error) | null = null;
  let at = Date.parse("2026-12-22T13:00:00Z");
  const q = createTelegramQueue(store.db, {
    now: () => at,
    wanted: () => true,
    emit: async (p) => {
      if (fail) throw fail();
      sent.push(p.text);
    },
  });
  const message = (text: string, over: Partial<Parcel> = {}): Parcel => ({ type: "message", notify: "reply", text, ...over });
  fail = () => refused(400);
  await assert.rejects(q.push(message("mal formé")), /refusé/);
  assert.equal(q.waiting(), 0, "Telegram l'a refusé : le garder ne servirait à rien");
  for (const e of [offline, () => refused(429), () => refused(502)]) {
    fail = e;
    assert.equal(await q.push(message("plus tard")), false);
  }
  assert.equal(q.waiting(), 3);
  at += QUEUE_MAX_MS + 1;
  fail = null;
  await q.flush();
  assert.deepEqual(sent, [], "trop vieux");
  assert.equal(q.waiting(), 0);

  // Le réseau revient pendant les heures calmes : le message attend la fin, l'accord passe.
  const prefs = new NotifyStore(store.db);
  const p = prefs.get();
  assert.deepEqual(prefs.set({ ...p, quiet: { ...p.quiet, on: true, from: "23:00", to: "08:00", approvals: true } }), { ok: true });
  setNotifyStore(prefs);
  try {
    at = Date.parse("2026-12-22T21:30:00Z"); // 22 h 30 à Paris
    fail = offline;
    await q.push(message("bilan"));
    await q.push(message("je peux ?", { type: "accord", ref: "a1", notify: "approval" }));
    fail = null;
    at += 3600_000;
    await q.flush();
    assert.deepEqual(sent, ["je peux ?"]);
    at = Date.parse("2026-12-23T07:01:00Z");
    await q.flush();
    assert.deepEqual(sent, ["je peux ?", "bilan"]);
  } finally {
    setNotifyStore(null);
  }
});

test("écoute de Telegram : une erreur se réessaie de plus en plus lentement, un jeton refusé s'arrête là ; Clark continue", async () => {
  const waits: number[] = [];
  const outcomes: (Error | "up")[] = [refused(409), refused(409), offline(), "up"];
  let starts = 0;
  let stopping = false;
  const bot = {
    start: async (o?: { onStart?: (me: never) => unknown }) => {
      starts++;
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      await o?.onStart?.(undefined as never);
      assert.equal(telegramProblem(), null);
    },
  };
  await listenTelegram(bot as never, { stopping: () => stopping, wait: async (ms) => void waits.push(ms) });
  assert.equal(starts, 4);
  assert.deepEqual(waits, [5_000, 10_000, 20_000]);

  outcomes.push(refused(401), "up");
  await listenTelegram(bot as never, { stopping: () => stopping, wait: async () => assert.fail("réessayer ne sert à rien") });
  assert.equal(starts, 5);
  assert.match(telegramProblem()!, /refuse le jeton/);

  outcomes.length = 0;
  outcomes.push(offline());
  await listenTelegram(bot as never, { stopping: () => stopping, wait: async () => void (stopping = true) });
  assert.equal(starts, 6, "arrêt demandé pendant l'attente : on n'insiste pas");
});

test("erreur que personne n'attrape : écrite dans le journal sans le jeton, puis arrêt", async () => {
  const { spawnSync } = await import("node:child_process");
  const { resolve } = await import("node:path");
  const { pathToFileURL } = await import("node:url");
  const redact = pathToFileURL(resolve(import.meta.dirname, "../src/core/redact.ts")).href;
  const fake = `bot${"1".repeat(9)}:${"A".repeat(35)}`;
  for (const how of ["setTimeout(() => { throw new Error(url) })", "Promise.reject(new Error(url))"]) {
    const code = `import { installLogRedaction, logFatalErrors } from ${JSON.stringify(redact)}; installLogRedaction(); logFatalErrors(); const url = "https://api.telegram.org/${fake}/getUpdates"; ${how}; setInterval(() => {}, 1000);`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /arrêt sur une erreur inattendue/);
    assert.ok(!(r.stderr + r.stdout).includes(fake), "le jeton n'apparaît pas");
  }
  assert.ok(!redactSecrets(fake).includes("AAAA"));
});
