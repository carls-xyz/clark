import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { failureStreaks, healthReport, repeatedErrors, toolOutages, userStopped } from "../src/core/health.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { redactSecrets } from "../src/core/redact.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

// Les données « d'avant » de ces tests portent le prénom de l'utilisateur : celui de son réglage.
process.env.CLARK_OWNER_NAME = "Camille";

const config: Config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null };
const root = mkdtempSync(join(tmpdir(), "clark-health-"));
after(() => rmSync(root, { recursive: true, force: true }));

function setup() {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const hub = createHub({ config, store, journal, conversation }, { execute: (async () => ({ text: "", costUsd: 0, status: "done" })) as unknown as typeof executeTask });
  return { store, journal, hub };
}

const TOKEN = "bot8123456789:AAEqpHRAZwfFlIc-mNzqcgdQoQKNiPRkNk0";

test("secrets masqués : jeton Telegram, clés d'API, jetons dans une adresse", () => {
  const line = `request to https://api.telegram.org/${TOKEN}/sendMessage failed (sk-ant-api03-abcdefghijkl, ghp_abcdefghijklmnopqrstuvwxyz12, https://x.test/?access_token=secret123&a=1)`;
  const out = redactSecrets(line);
  assert.doesNotMatch(out, /AAEqpHRA|abcdefghijkl|ghp_abc|secret123/);
  assert.match(out, /bot•••\/sendMessage/);
  assert.match(out, /access_token=•••&a=1/);
});

test("erreurs du journal : depuis le dernier démarrage, regroupées, secrets masqués", () => {
  const log = [
    "[clark] canal telegram : vieille erreur d'avant",
    "[clark] démarré — moteur claude",
    `[clark] canal telegram : HttpError: request to https://api.telegram.org/${TOKEN}/sendMessage failed`,
    `[clark] canal telegram : HttpError: request to https://api.telegram.org/${TOKEN}/sendMessage failed`,
    "    at emitErrorNT (node:internal/streams/destroy:170:8)",
    "[clark] tâche 12 interrompue : Error: quota",
    "[clark] tâche 13 interrompue : Error: quota",
    "[clark] interface : http://localhost:4310",
  ].join("\n");
  const errors = repeatedErrors(log);
  assert.deepEqual(
    errors.map((e) => e.count),
    [2, 2],
  );
  assert.ok(errors.every((e) => !e.text.includes("AAEqp")));
  assert.ok(!errors.some((e) => e.text.includes("vieille erreur")), "avant le démarrage : ignorée");
});

test("rapport : tout va bien, puis chaque point à regarder", () => {
  const { store, journal, hub } = setup();
  const backups = join(root, "backups");
  mkdirSync(backups);
  writeFileSync(join(backups, "clark-2026-11-22.db"), "x");
  const now = new Date();
  const base = { root, logFile: join(root, "absent.log"), backupDir: backups, now, git: (a: string[]) => (a[0] === "rev-parse" ? "abcdef1234567" : "main"), freeBytes: () => 50e9 };
  hub.setConnection("claude", { ready: true, account: "abonnement", problem: null });

  const ok = healthReport(hub, base);
  assert.equal(ok.level, "ok", JSON.stringify(ok.problems));
  assert.deepEqual(ok.version.commit, "abcdef1");
  assert.equal(ok.backup.count, 1);

  // Une version détachée (secours), un moteur principal déconnecté, une vieille sauvegarde, trois échecs, peu de place.
  hub.setConnection("claude", { ready: false, account: null, problem: "pas connecté" });
  utimesSync(join(backups, "clark-2026-11-22.db"), new Date(now.getTime() - 50 * 3_600_000), new Date(now.getTime() - 50 * 3_600_000));
  for (let i = 0; i < 3; i++) journal.finish(journal.create(OWNER_CHAT, "chat", `demande ${i}`), "failed", "non", 0);
  const bad = healthReport(hub, { ...base, git: (a: string[]) => (a[0] === "rev-parse" ? "abcdef1234567" : null), freeBytes: () => 1e9 });
  assert.equal(bad.level, "bad");
  const texts = bad.problems.map((p) => p.text).join("\n");
  assert.match(texts, /version détachée \(abcdef1\)/);
  assert.match(texts, /Claude n'est pas connecté/);
  assert.match(texts, /Dernière sauvegarde il y a 50 h/);
  assert.match(texts, /3 tâches en échec/);
  assert.match(texts, /Peu de place sur le disque : 1 Go/);
  assert.equal(bad.failures.length, 3);

  // « Vu » sur un échec : il ne compte plus, et l'avertissement tombe sous le seuil.
  const firstFailed = bad.failures[0].id;
  assert.equal(journal.markFailureSeen(firstFailed), true);
  assert.equal(journal.markFailureSeen(firstFailed), false, "déjà vu");
  const seen = healthReport(hub, { ...base, git: (a: string[]) => (a[0] === "rev-parse" ? "abcdef1234567" : null), freeBytes: () => 1e9 });
  assert.equal(seen.failures.length, 2);
  assert.ok(!seen.failures.some((f) => f.id === firstFailed));
  assert.doesNotMatch(seen.problems.map((p) => p.text).join("\n"), /tâches en échec/);
});

test("échecs en série : un moteur dont les tâches échouent toutes pareil part en alerte ; une réussite ou un arrêt voulu, non", () => {
  const { store, journal, hub } = setup();
  const backups = join(root, "backups-serie");
  mkdirSync(backups);
  writeFileSync(join(backups, "clark-2026-11-22.db"), "x");
  const base = { root, logFile: join(root, "absent.log"), backupDir: backups, now: new Date(), git: (a: string[]) => (a[0] === "rev-parse" ? "abcdef1234567" : "main"), freeBytes: () => 50e9 };
  hub.setConnection("claude", { ready: true, account: "abonnement", problem: null });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  const end = (engine: string, label: string, status: "done" | "failed", result: string) => {
    const id = journal.create(OWNER_CHAT, label, "travail de fond");
    journal.setEngine(id, engine);
    journal.finish(id, status, result, 0);
  };
  const AGENTS = "Codex n'a pas pu ouvrir de conversation : error creating thread: failed to load AGENTS.md instructions";
  const serie = () => healthReport(hub, base).problems.filter((p) => p.id.startsWith("echecs-suite"));

  // Deux échecs identiques : pas encore une série. Les réussites de l'autre moteur, entre-temps, ne la masquent pas.
  end("codex", "heartbeat", "failed", AGENTS);
  end("claude", "chat", "done", "ok");
  end("codex", "idees", "failed", AGENTS);
  assert.deepEqual(serie(), []);

  // Le troisième : une panne. Elle part en alerte, avec sa cause ; le moteur est pourtant « connecté ».
  end("codex", "brief", "failed", AGENTS);
  const [p] = serie();
  assert.equal(p.id, "echecs-suite:codex");
  assert.equal(p.alert, "normal");
  assert.match(p.text, /Codex : les 3 dernières tâches ont échoué de la même façon — Codex n'a pas pu ouvrir de conversation/);
  assert.ok(!healthReport(hub, base).problems.some((x) => x.id === "moteur:codex"));

  // Un arrêt voulu ne coupe pas la série et ne compte pas dedans ; il ne compte pas non plus comme un échec.
  end("codex", "chat", "failed", "Arrêté à ta demande avant la fin.");
  assert.match(serie()[0].text, /les 3 dernières/);
  assert.ok(userStopped("Je me suis arrêté sur une erreur (arrêté par Camille). Aucune écriture n'était en cours."));
  assert.ok(!userStopped(AGENTS));
  assert.equal(healthReport(hub, base).failures.length, 3);

  // Une réussite : la série est finie, l'alerte tombera d'elle-même.
  end("codex", "heartbeat", "done", "rien de neuf");
  assert.deepEqual(serie(), []);

  // Des échecs différents (quota, puis réseau, puis sommeil) ne font pas une série ; un secret dans la cause est masqué.
  const at = "2026-11-27 10:00:00";
  const rows = [
    { id: 3, engine: "claude", status: "failed", result: "limite de 5 heures atteinte", updated_at: at },
    { id: 2, engine: "claude", status: "failed", result: "réseau injoignable", updated_at: at },
    { id: 1, engine: "claude", status: "failed", result: "le Mac s'est endormi", updated_at: at },
  ];
  assert.deepEqual(failureStreaks(rows, 0), []);
  const same = [3, 2, 1].map((id) => ({ id, engine: "codex", status: "failed", result: `refusé avec ${TOKEN} après ${id} s`, updated_at: at }));
  const [s] = failureStreaks(same, 0);
  assert.equal(s.count, 3, "les nombres qui varient n'empêchent pas de reconnaître la même cause");
  assert.ok(!s.cause.includes(TOKEN));
  // Une série ancienne (plus rien depuis 24 h) n'est plus signalée.
  assert.deepEqual(failureStreaks(same, Date.parse("2026-11-28T12:00:00Z")), []);
});

test("outils coupés : un moteur dont tous les appels aux outils de Clark échouent part en alerte, même si ses tâches réussissent", () => {
  const { store, journal, hub } = setup();
  const backups = join(root, "backups-outils");
  mkdirSync(backups);
  writeFileSync(join(backups, "clark-2026-11-22.db"), "x");
  const base = { root, logFile: join(root, "absent.log"), backupDir: backups, now: new Date(), git: (a: string[]) => (a[0] === "rev-parse" ? "abcdef1234567" : "main"), freeBytes: () => 50e9 };
  hub.setConnection("claude", { ready: true, account: "abonnement", problem: null });
  hub.setConnection("codex", { ready: true, account: "ChatGPT", problem: null });
  let n = 0;
  // Un tour de veille « réussi » : la tâche finit bien, seul l'appel d'outil dit ce qui s'est passé.
  const call = (engine: string, tool: string, status: "done" | "error" | "denied", output = "ok") => {
    const id = journal.create(OWNER_CHAT, "heartbeat", "tour de veille");
    journal.setEngine(id, engine);
    const use = `appel-${++n}`;
    journal.announceStep({ taskId: id, toolUseId: use, tool, input: {}, tier: "auto" });
    if (status === "denied") journal.recordStep({ taskId: id, toolUseId: use, tool, input: {}, tier: "auto", status: "denied" });
    else journal.completeStep(use, output, status === "error");
    journal.finish(id, "done", "Rien à signaler.", 0);
  };
  const REJET = 'erreur : {"message":"user rejected MCP tool call"}';
  const outils = () => healthReport(hub, base).problems.filter((p) => p.id.startsWith("outils:"));

  // Cinq erreurs de suite : pas encore. Les réussites de l'autre moteur ne les masquent pas ; un refus de
  // lecture seule et un outil hors de Clark ne comptent ni pour ni contre.
  for (const tool of ["recall", "mail_search", "calendar_events", "messages_recent", "vault_search"]) call("codex", `mcp__memory__${tool}`, "error", REJET);
  call("claude", "mcp__memory__recall", "done");
  call("codex", "mcp__memory__propose_memory", "denied");
  call("codex", "WebSearch", "done");
  assert.deepEqual(outils(), []);

  // La sixième : Codex tourne à l'aveugle. Aucune tâche n'a échoué, l'alerte part quand même.
  call("codex", "mcp__memory__recall", "error", REJET);
  const [p] = outils();
  assert.equal(p.id, "outils:codex");
  assert.equal(p.alert, "normal");
  assert.match(p.text, /^Codex : ses 6 derniers appels aux outils de Clark \(mémoire, mails, agenda\) ont tous échoué — erreur : \{"message":"user rejected MCP tool call"\}/);
  assert.equal(healthReport(hub, base).failures.length, 0);
  assert.deepEqual(healthReport(hub, base).problems.filter((x) => x.id.startsWith("echecs")), []);

  // Un appel réussi : les outils répondent de nouveau, l'alerte tombera d'elle-même.
  call("codex", "mcp__memory__recall", "done");
  assert.deepEqual(outils(), []);

  // Une vieille panne (plus de 24 h sans nouvel appel) ne reste pas affichée ; des erreurs éparses non plus.
  const at = (h: number) => new Date(Date.now() - h * 3600_000).toISOString().slice(0, 19).replace("T", " ");
  const row = (id: number, status: string, hoursAgo: number) => ({ id, engine: "codex", status, output: REJET, updated_at: at(hoursAgo) });
  const since = Date.now() - 24 * 3600_000;
  assert.equal(toolOutages([1, 2, 3, 4, 5, 6].map((i) => row(i, "error", 30)), since).length, 0);
  assert.equal(toolOutages([1, 2, 3, 4, 5, 6].map((i) => row(i, "error", 2)), since)[0].count, 6);
  assert.equal(toolOutages([1, 2, 3, 4, 5, 6, 7].map((i) => row(i, i === 4 ? "done" : "error", 2)), since).length, 0);
  // Six refus de lecture seule revenus en erreur (moteur Claude) : pas une panne.
  assert.equal(toolOutages([1, 2, 3, 4, 5, 6].map((i) => ({ ...row(i, "error", 2), output: "Refusé : cet agent est en lecture seule." })), since).length, 0);
});
