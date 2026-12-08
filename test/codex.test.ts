import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import type { Transport } from "../src/engines/codex-app-server.ts";
import { createCodexEngine, memoryStatus, permissionProfilesToml, stepOf, unwrapShell } from "../src/engines/codex.ts";
import { paths } from "../src/config.ts";
import { Store } from "../src/memory/store.ts";
import { planRecovery, TaskJournal } from "../src/tasks/journal.ts";

const config: Config = {
  telegram: null,
  hasApiKey: false,
  engine: "codex",
  codexModel: null,
  engineAuto: false,
  heartbeatMinutes: 0,
  roleEngines: {},
  webPort: 0,
  model: "claude-opus-5-5",
  maxUsdPerTask: 1,
  maxUsdPerDay: 5,
  briefHour: null,
};

/**
 * Faux Codex App Server : répond aux requêtes de Clark selon un scénario, enregistre
 * tout ce que Clark envoie. `script` reçoit chaque message et peut répondre ou notifier.
 */
function fakeCodex(script: (msg: any, io: { reply: (r: unknown) => void; send: (m: unknown) => void; exit: (why: string) => void }) => void) {
  const sent: any[] = [];
  let toClark: (line: string) => void = () => {};
  let onExit: (why: string) => void = () => {};
  const transport: Transport = {
    write(line) {
      const msg = JSON.parse(line);
      sent.push(msg);
      queueMicrotask(() =>
        script(msg, {
          reply: (result) => toClark(JSON.stringify({ id: msg.id, result })),
          send: (m) => toClark(JSON.stringify(m)),
          exit: (why) => onExit(why),
        }),
      );
    },
    onLine: (fn) => (toClark = fn),
    onExit: (fn) => (onExit = fn),
    close: () => {},
  };
  return { transport, sent };
}

function setup(transport: Transport) {
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const engine = createCodexEngine({ transport: () => transport });
  const hub = createHub({ config, store, journal, conversation }, { execute: engine.execute });
  return { store, journal, conversation, hub, engine };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(check(), "condition jamais atteinte");
};

const T = "thread-1";
const cmdItem = (status: string) => ({
  type: "commandExecution",
  id: "exec-1",
  command: "/bin/zsh -lc 'touch relances.md'",
  cwd: "/ws",
  status,
  commandActions: [{ type: "unknown", command: "touch relances.md" }],
  aggregatedOutput: status === "completed" ? "" : null,
  exitCode: status === "completed" ? 0 : null,
});

/** Le parcours de la recette : message, demande d'accord, réponse. */
function happyPath(msg: any, io: any) {
  switch (msg.method) {
    case "initialize":
      return io.reply({ userAgent: "fake" });
    case "account/read":
      return io.reply({ account: { type: "chatgpt", email: null, planType: "plus" }, requiresOpenaiAuth: true });
    case "thread/start":
    case "thread/resume":
      return io.reply({ thread: { id: T } });
    case "turn/start":
      io.reply({ turn: { id: "turn-1", status: "inProgress" } });
      io.send({ method: "item/started", params: { threadId: T, turnId: "turn-1", item: cmdItem("inProgress") } });
      io.send({
        id: 0,
        method: "item/commandExecution/requestApproval",
        params: { threadId: T, turnId: "turn-1", itemId: "exec-1", command: "/bin/zsh -lc 'touch relances.md'", cwd: "/ws", reason: null },
      });
      return;
  }
  if (msg.id === 0 && msg.result) {
    const accepted = msg.result.decision === "accept";
    io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: cmdItem(accepted ? "completed" : "declined") } });
    io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: accepted ? "Fichier créé." : "Je n'ai rien fait.", phase: "final_answer" } } });
    io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
  }
}

test("codex : un message du web, une demande d'accord qui remonte, la réponse qui arrive", async () => {
  const { transport, sent } = fakeCodex(happyPath);
  const { hub, journal, conversation } = setup(transport);

  void hub.enqueue(OWNER_CHAT, "Crée relances.md", "chat", "web");
  await until(() => hub.approvals().length === 1);

  const [approval] = hub.approvals();
  assert.match(approval.summary, /^Commande shell :\ntouch relances.md\nDossier : \/ws$/); // hors de son dossier : le dossier est affiché
  assert.equal(journal.steps(1)[0].status, "awaiting_approval");

  assert.ok(hub.resolveApproval(approval.id, true));
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fichier créé."));

  assert.equal(sent.find((m) => m.id === 0)?.result.decision, "accept");
  assert.equal(journal.get(1)!.status, "done");
  assert.equal(journal.get(1)!.session_id, `codex:${T}`);
  assert.deepEqual(journal.steps(1).map((s) => [s.tool, s.effect, s.status]), [["Bash", "write", "done"]]);

  // Clark impose son cadre : pas de réseau, écriture limitée à ses dossiers, validation des commandes.
  const turn = sent.find((m) => m.method === "turn/start");
  assert.equal(turn.params.approvalPolicy, "untrusted");
  assert.equal(turn.params.permissions, "clark", "profil du bac à sable : dossier personnel fermé, dossier de Clark en écriture");
  assert.equal(turn.params.sandboxPolicy, undefined);
  assert.equal(sent.find((m) => m.method === "thread/start").params.permissions, "clark");
  assert.equal(sent.find((m) => m.method === "initialize").params.capabilities.experimentalApi, true, "nécessaire pour le profil par tour");
});

test("codex : un refus est transmis, rien n'est exécuté", async () => {
  const { transport, sent } = fakeCodex(happyPath);
  const { hub, journal, conversation } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Crée relances.md", "chat", "web");
  await until(() => hub.approvals().length === 1);
  hub.resolveApproval(hub.approvals()[0].id, false);
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Je n'ai rien fait."));
  assert.equal(sent.find((m) => m.id === 0)?.result.decision, "decline");
  assert.equal(journal.steps(1)[0].status, "denied");
});

test("codex : sans connexion ChatGPT, la tâche échoue avec la commande de connexion", async () => {
  const { transport } = fakeCodex((msg, io) => {
    if (msg.method === "initialize") io.reply({});
    if (msg.method === "account/read") io.reply({ account: null, requiresOpenaiAuth: true });
  });
  const { hub, conversation } = setup(transport);
  await hub.enqueue(OWNER_CHAT, "Salut", "chat", "web");
  const last = conversation.recent(OWNER_CHAT).at(-1)!;
  assert.match(last.text, /pas connecté à ChatGPT/);
  assert.match(last.text, /CODEX_HOME=.* codex login/);
});

test("codex : arrêt de Codex pendant une écriture → vérification, pas de reprise automatique", async () => {
  const { transport } = fakeCodex((msg, io) => {
    if (msg.method === "initialize") io.reply({});
    if (msg.method === "account/read") io.reply({ account: { type: "chatgpt", planType: "plus" } });
    if (msg.method === "thread/start") io.reply({ thread: { id: T } });
    if (msg.method === "turn/start") {
      io.reply({ turn: { id: "turn-1" } });
      io.send({ method: "item/started", params: { threadId: T, item: { type: "fileChange", id: "patch-1", changes: [{ path: "/ws/relances.md", kind: { type: "add" } }], status: "inProgress" } } });
      setTimeout(() => io.exit("codex app-server s'est arrêté (SIGKILL)"), 10);
    }
  });
  const { hub, journal } = setup(transport);
  await hub.enqueue(OWNER_CHAT, "Écris relances.md", "chat", "web");
  assert.equal(journal.get(1)!.status, "needs_check");
  assert.equal(journal.steps(1)[0].tool, "Edit");
});

test("codex : au redémarrage, la reprise rouvre le même fil Codex", async () => {
  const { transport, sent } = fakeCodex(happyPath);
  const { hub, journal, store } = setup(transport);
  // Une tâche coupée après des lectures, sur un fil Codex.
  const id = journal.create(OWNER_CHAT, "chat", "Fais le point");
  journal.setStatus(id, "running");
  journal.setSession(id, `codex:${T}`);
  store.setSession(OWNER_CHAT, `codex:${T}`);
  journal.announceStep({ taskId: id, toolUseId: "r1", tool: "Read", input: { file_path: "/ws/a.md" }, tier: "workspace" });
  journal.completeStep("r1", "…", false);
  assert.equal(planRecovery(journal.get(id)!, journal.steps(id)).action, "resume");

  await hub.recover();
  await until(() => sent.some((m) => m.method === "turn/start"));
  const resume = sent.find((m) => m.method === "thread/resume");
  assert.equal(resume?.params.threadId, T);
  assert.ok(!sent.some((m) => m.method === "thread/start"), "pas de nouveau fil");
});

test("codex : une session du moteur Claude n'est jamais reprise par Codex en récupération", async () => {
  const { transport } = fakeCodex(happyPath);
  const { hub, journal } = setup(transport);
  const id = journal.create(OWNER_CHAT, "chat", "x");
  journal.setStatus(id, "running");
  journal.setSession(id, "session-claude");
  journal.announceStep({ taskId: id, toolUseId: "r1", tool: "Read", input: {}, tier: "auto" });
  journal.completeStep("r1", "…", false);
  await hub.recover();
  await until(() => journal.get(id)!.status === "failed");
  assert.match(journal.get(id)!.result!, /moteur Claude/);
});

test("étapes Codex : une commande de lecture reste une lecture, le shell une écriture", () => {
  assert.equal(unwrapShell("/bin/zsh -lc 'echo '\\''hi'\\'''"), "echo 'hi'");
  const read = stepOf({ type: "commandExecution", command: "/bin/zsh -lc 'cat a.md'", commandActions: [{ type: "read", path: "/ws/a.md", name: "a.md", command: "cat a.md" }] });
  assert.equal(read?.tool, "Read");
  const write = stepOf({ type: "commandExecution", command: "/bin/zsh -lc 'rm a.md'", commandActions: [{ type: "unknown", command: "rm a.md" }] });
  assert.equal(write?.tool, "Bash");
  assert.equal(stepOf({ type: "mcpToolCall", server: "memory", tool: "recall", arguments: { query: "x" } })?.tool, "mcp__memory__recall");
  assert.equal(stepOf({ type: "agentMessage", text: "x" }), null);
});

test("profils de permissions : dossier personnel fermé, seuls les dossiers de Clark ouverts", () => {
  const toml = permissionProfilesToml("/Users/test");
  assert.match(toml, /^default_permissions = "clark-read"/, "par défaut, le profil le plus strict");
  for (const profile of ["clark", "clark-read"]) {
    const block = toml.split(`[permissions.${profile}.filesystem]`)[1].split("[permissions.")[0];
    assert.match(block, /"\/Users\/test" = "deny"/, `${profile} : dossier personnel fermé`);
    const mode = profile === "clark" ? "write" : "read";
    assert.ok(block.includes(`${JSON.stringify(paths.workspace)} = "${mode}"`), `${profile} : dossier de travail en ${mode}`);
    assert.ok(block.includes(`${JSON.stringify(paths.coreMemory)} = "${mode}"`), `${profile} : mémoire cœur en ${mode}`);
  }
  assert.match(toml, /\[permissions\.clark\]\n[^[]*extends = ":workspace"/);
  assert.match(toml, /\[permissions\.clark-read\]\n[^[]*extends = ":read-only"/);
});

test("codex : le modèle et la puissance choisis dans l'interface partent avec le tour", async () => {
  const { transport, sent } = fakeCodex(happyPath);
  const { hub, store } = setup(transport);
  store.choices.set("codex", { model: "modele-a", effort: "high" });
  void hub.enqueue(OWNER_CHAT, "Crée relances.md", "chat", "web");
  await until(() => sent.some((m) => m.method === "turn/start"));
  const turn = sent.find((m) => m.method === "turn/start");
  assert.equal(turn.params.model, "modele-a");
  assert.equal(turn.params.effort, "high");
  assert.equal(sent.find((m) => m.method === "thread/start").params.model, "modele-a");
});

test("codex : sans choix, rien n'est imposé (défaut de Codex)", async () => {
  const { transport, sent } = fakeCodex(happyPath);
  const { hub } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Crée relances.md", "chat", "web");
  await until(() => sent.some((m) => m.method === "turn/start"));
  const turn = sent.find((m) => m.method === "turn/start");
  assert.equal(turn.params.model, undefined);
  assert.equal(turn.params.effort, undefined);
});

/** Codex appelle un outil d'un serveur MCP ajouté : il demande l'accord, Clark le transmet à l'utilisateur. */
function mcpApprovalPath(msg: any, io: any) {
  switch (msg.method) {
    case "initialize":
      return io.reply({});
    case "account/read":
      return io.reply({ account: { type: "chatgpt", planType: "plus" } });
    case "thread/start":
    case "thread/resume":
      return io.reply({ thread: { id: T } });
    case "turn/start":
      io.reply({ turn: { id: "turn-1" } });
      io.send({ method: "item/started", params: { threadId: T, item: { type: "mcpToolCall", id: "call-1", server: "notion", tool: "create_page", arguments: { title: "Relances" }, status: "inProgress" } } });
      io.send({
        id: 7,
        method: "item/tool/requestUserInput",
        params: {
          threadId: T,
          turnId: "turn-1",
          itemId: "call-1",
          isBlocking: true,
          questions: [
            {
              id: "mcp_tool_call_approval_call-1",
              header: "Approve app tool call?",
              question: "Allow notion to run create_page?",
              isOther: false,
              isSecret: false,
              options: [
                { label: "Allow", description: "Run the tool and continue." },
                { label: "Allow for this session", description: "" },
                { label: "Allow and don't ask me again", description: "" },
                { label: "Cancel", description: "Cancel this tool call." },
              ],
            },
          ],
        },
      });
      return;
  }
  if (msg.id === 7 && msg.result) {
    io.send({ method: "item/completed", params: { threadId: T, item: { type: "mcpToolCall", id: "call-1", server: "notion", tool: "create_page", status: "completed" } } });
    io.send({ method: "item/completed", params: { threadId: T, item: { type: "agentMessage", id: "m1", text: "Fini.", phase: "final_answer" } } });
    io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
  }
}

test("codex : outil MCP ajouté → ton accord, réponse « Allow » seulement pour cet appel", async () => {
  const { transport, sent } = fakeCodex(mcpApprovalPath);
  const { hub, store, conversation } = setup(transport);
  store.mcp.add({ name: "notion", transport: "stdio", command: "npx", args: ["-y", "x"], envVars: ["NOTION_TOKEN"] });
  void hub.enqueue(OWNER_CHAT, "Crée la page Relances dans Notion", "chat", "web");
  await until(() => hub.approvals().length === 1);
  assert.match(hub.approvals()[0].summary, /^Outil « create_page » du serveur MCP notion :/);
  hub.resolveApproval(hub.approvals()[0].id, true);
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  assert.deepEqual(sent.find((m) => m.id === 7).result, { answers: { "mcp_tool_call_approval_call-1": { answers: ["Allow"] } } });
  const cfg = sent.find((m) => m.method === "thread/start").params.config;
  assert.equal(cfg["mcp_servers.notion.command"], "npx");
  assert.deepEqual(cfg["mcp_servers.notion.env_vars"], ["NOTION_TOKEN"]);
  assert.equal(cfg["mcp_servers.notion.default_tools_approval_mode"], "prompt");
});

test("codex : ton refus → « Cancel »", async () => {
  const { transport, sent } = fakeCodex(mcpApprovalPath);
  const { hub, conversation } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Crée la page", "chat", "web");
  await until(() => hub.approvals().length === 1);
  hub.resolveApproval(hub.approvals()[0].id, false);
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  assert.deepEqual(sent.find((m) => m.id === 7).result.answers["mcp_tool_call_approval_call-1"], { answers: ["Cancel"] });
});

test("codex en lecture seule (relecteur) : une commande de pure lecture passe, toute autre est refusée", async () => {
  const run = async (command: string, actions: any[]) => {
    const item = (status: string) => ({ type: "commandExecution", id: "exec-1", command, cwd: "/ws", status, commandActions: actions, aggregatedOutput: status === "completed" ? "x" : null, exitCode: status === "completed" ? 0 : null });
    const { transport, sent } = fakeCodex((msg: any, io: any) => {
      if (msg.method === "turn/start") {
        io.reply({ turn: { id: "turn-1", status: "inProgress" } });
        io.send({ method: "item/started", params: { threadId: T, turnId: "turn-1", item: item("inProgress") } });
        io.send({ id: 0, method: "item/commandExecution/requestApproval", params: { threadId: T, turnId: "turn-1", itemId: "exec-1", command, cwd: "/ws", reason: null } });
        return;
      }
      if (msg.id === 0 && msg.result) {
        io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: item(msg.result.decision === "accept" ? "completed" : "declined") } });
        io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Relu.", phase: "final_answer" } } });
        io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
        return;
      }
      return happyPath(msg, io);
    });
    const { hub, journal } = setup(transport);
    await hub.enqueue(OWNER_CHAT, "Relis ce diff", "chat", "web", { access: "read" });
    assert.equal(hub.approvals().length, 0, "rien n'est demandé à l'utilisateur");
    const turn = sent.find((m) => m.method === "turn/start");
    assert.equal(turn.params.permissions, "clark-read", "bac à sable en lecture seule");
    return { decision: sent.find((m) => m.id === 0)?.result.decision, steps: journal.steps(1) };
  };

  const read = await run("/bin/zsh -lc \"rg -n 'approve' src/browser/service.ts\"", [{ type: "search", query: "approve", path: "src/browser/service.ts", command: "rg -n approve src/browser/service.ts" }]);
  assert.equal(read.decision, "accept");
  assert.deepEqual(read.steps.map((s) => [s.tool, s.status]), [["Grep", "done"]]);

  const write = await run("/bin/zsh -lc 'touch a.txt'", [{ type: "unknown", command: "touch a.txt" }]);
  assert.equal(write.decision, "decline");
  assert.equal(write.steps[0].status, "denied");

  const mixed = await run("/bin/zsh -lc 'cat a.txt; rm a.txt'", [{ type: "read", path: "a.txt", command: "cat a.txt" }, { type: "unknown", command: "rm a.txt" }]);
  assert.equal(mixed.decision, "decline", "une lecture suivie d'autre chose : refusé");
});

/**
 * Codex ≥ 0.167 demande l'accord pour un outil MCP par `mcpServer/elicitation/request` (forme relevée
 * sur un vrai tour). Le faux serveur enchaîne les appels : accepté → l'outil répond ; refusé → échec
 * « user rejected MCP tool call », comme le vrai.
 */
function mcpElicitationPath(calls: { server: string; tool: string; args: Record<string, unknown>; meta?: Record<string, unknown> | null; unannounced?: boolean }[], opts: { together?: boolean } = {}) {
  const start = (io: any, n: number) => {
    const c = calls[n];
    if (!c.unannounced) io.send({ method: "item/started", params: { threadId: T, turnId: "turn-1", item: { type: "mcpToolCall", id: `call-${n}`, server: c.server, tool: c.tool, arguments: c.args, status: "inProgress" } } });
  };
  let answers = 0;
  const ask = (io: any, n: number) => {
    const c = calls[n];
    const meta = c.meta === undefined ? { codex_approval_kind: "mcp_tool_call", persist: ["session", "always"], tool_name: c.tool, tool_description: "…", tool_params: c.args } : c.meta;
    if (!opts.together) start(io, n);
    io.send({
      id: 100 + n,
      method: "mcpServer/elicitation/request",
      params: { threadId: T, turnId: "turn-1", serverName: c.server, mode: "form", _meta: meta, message: `Allow the ${c.server} MCP server to run tool "${c.tool}"?`, requestedSchema: { type: "object", properties: {} } },
    });
  };
  return (msg: any, io: any) => {
    if (msg.method === "turn/start") {
      io.reply({ turn: { id: "turn-1", status: "inProgress" } });
      if (!opts.together) return ask(io, 0);
      // Appels lancés ensemble : tous annoncés, puis toutes les demandes d'accord.
      calls.forEach((_, n) => start(io, n));
      calls.forEach((_, n) => ask(io, n));
      return;
    }
    if (typeof msg.id === "number" && msg.id >= 100 && msg.result) {
      const n = msg.id - 100;
      const c = calls[n];
      const ok = msg.result.action === "accept";
      io.send({
        method: "item/completed",
        params: { threadId: T, turnId: "turn-1", item: { type: "mcpToolCall", id: `call-${n}`, server: c.server, tool: c.tool, arguments: c.args, status: ok ? "completed" : "failed", result: ok ? { content: [{ type: "text", text: "ok" }] } : null, error: ok ? null : { message: "user rejected MCP tool call" } } },
      });
      answers++;
      if (!opts.together && n + 1 < calls.length) return ask(io, n + 1);
      if (answers < calls.length) return;
      io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Fini.", phase: "final_answer" } } });
      io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
      return;
    }
    return happyPath(msg, io);
  };
}
const answerOf = (sent: any[], n: number) => sent.find((m) => m.id === 100 + n && m.result)?.result;
const stepsOf = (store: Store) => (store.db.prepare("SELECT tool, status, tier FROM steps ORDER BY id").all() as { tool: string; status: string; tier: string }[]).map((r) => ({ ...r }));
const ACCEPT = { action: "accept", content: {}, _meta: null };
const DECLINE = { action: "decline", content: null, _meta: null };

test("codex : un outil de Clark (mémoire, mails) passe sans bouton, pour cet appel seulement", async () => {
  const { transport, sent } = fakeCodex(mcpElicitationPath([{ server: "memory", tool: "recall", args: { query: "relances" } }, { server: "memory", tool: "propose_memory", args: { content: "x" } }]));
  const { hub, store, conversation } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Que sais-tu de mes relances ?", "chat", "web");
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  // Ni « session » ni « always » : `_meta` reste vide, la demande reviendra à chaque appel.
  assert.deepEqual(answerOf(sent, 0), ACCEPT);
  assert.deepEqual(answerOf(sent, 1), ACCEPT);
  assert.equal(hub.approvals().length, 0, "aucun bouton pour les outils de Clark");
  assert.deepEqual(stepsOf(store), [
    { tool: "mcp__memory__recall", status: "done", tier: "auto" },
    { tool: "mcp__memory__propose_memory", status: "done", tier: "auto" },
  ]);
});

test("codex en lecture seule : lire et rendre compte passent, écrire est refusé sans rien te demander", async () => {
  const { transport, sent } = fakeCodex(
    mcpElicitationPath([
      { server: "memory", tool: "mail_search", args: { query: "facture" } },
      { server: "memory", tool: "nothing_new", args: {} },
      { server: "memory", tool: "report_failure", args: { reason: "source introuvable" } },
      { server: "memory", tool: "propose_memory", args: { content: "x" } },
      { server: "memory", tool: "send_mail", args: { to: "a@b.c" } },
    ]),
  );
  const { hub, store, conversation } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Tour de veille", "chat", "web", { access: "read" });
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => answerOf(sent, n).action), ["accept", "accept", "accept", "decline", "decline"]);
  assert.equal(hub.approvals().length, 0);
  // Un refus de Clark reste « refusé » : ce n'est pas une panne de l'outil.
  assert.deepEqual(stepsOf(store).map((s) => s.status), ["done", "done", "done", "denied", "denied"]);
  assert.deepEqual((store.db.prepare("SELECT decision FROM audit WHERE tool = 'mcp__memory__send_mail'").all() as { decision: string }[]).map((r) => r.decision), ["denied-read-only"]);
});

test("codex : un serveur MCP ajouté demande ton accord par ce canal aussi ; ton refus → décliné", async () => {
  for (const yes of [true, false]) {
    const { transport, sent } = fakeCodex(mcpElicitationPath([{ server: "notion", tool: "create_page", args: { title: "Relances" } }]));
    const { hub, store, conversation } = setup(transport);
    store.mcp.add({ name: "notion", transport: "stdio", command: "npx", args: ["-y", "x"], envVars: ["NOTION_TOKEN"] });
    void hub.enqueue(OWNER_CHAT, "Crée la page Relances dans Notion", "chat", "web");
    await until(() => hub.approvals().length === 1);
    assert.match(hub.approvals()[0].summary, /^Outil « create_page » du serveur MCP notion :/);
    hub.resolveApproval(hub.approvals()[0].id, yes);
    await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
    assert.deepEqual(answerOf(sent, 0), yes ? ACCEPT : DECLINE);
    assert.deepEqual(stepsOf(store), [{ tool: "mcp__notion__create_page", status: yes ? "done" : "denied", tier: "ask" }]);
  }
});

test("codex : un serveur MCP qui réclame une saisie (vraie élicitation) reste refusé, sans bouton", async () => {
  // Sans la marque de Codex, avec une autre marque, sans nom d'outil ; ou bien marquée comme un accord
  // d'outil, mais sans aucun appel de cet outil en cours (rien ne la relie à Codex).
  const cases: { meta?: Record<string, unknown> | null; unannounced?: boolean }[] = [{ meta: null }, { meta: { codex_approval_kind: "autre", tool_name: "recall" } }, { meta: { codex_approval_kind: "mcp_tool_call" } }, { unannounced: true }];
  for (const c of cases) {
    const { transport, sent } = fakeCodex(mcpElicitationPath([{ server: "memory", tool: "recall", args: {}, ...c }]));
    const { hub, conversation } = setup(transport);
    void hub.enqueue(OWNER_CHAT, "Bonjour", "chat", "web");
    await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
    assert.deepEqual(answerOf(sent, 0), DECLINE);
    assert.equal(hub.approvals().length, 0);
  }
});

test("codex : deux appels du même outil en cours ensemble : chaque accord va au bon appel", async () => {
  const { transport, sent } = fakeCodex(
    mcpElicitationPath(
      [
        { server: "notion", tool: "create_page", args: { title: "Relances" } },
        { server: "notion", tool: "create_page", args: { title: "Brouillon" } },
      ],
      { together: true },
    ),
  );
  const { hub, store, conversation } = setup(transport);
  store.mcp.add({ name: "notion", transport: "stdio", command: "npx", args: ["-y", "x"], envVars: ["NOTION_TOKEN"] });
  void hub.enqueue(OWNER_CHAT, "Crée deux pages dans Notion", "chat", "web");
  await until(() => hub.approvals().length === 2);
  // On répond d'abord à la seconde demande, par un refus : c'est bien le second appel qui est refusé.
  const of = (title: string) => hub.approvals().find((a) => a.summary.includes(title))!;
  hub.resolveApproval(of("Brouillon").id, false);
  hub.resolveApproval(of("Relances").id, true);
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  assert.deepEqual([answerOf(sent, 0).action, answerOf(sent, 1).action], ["accept", "decline"]);
  const steps = (store.db.prepare("SELECT tool_use_id AS id, status FROM steps ORDER BY id").all() as { id: string; status: string }[]).map((r) => ({ ...r }));
  assert.deepEqual(steps, [
    { id: "call-0", status: "done" },
    { id: "call-1", status: "denied" },
  ]);
});

test("codex : une seconde demande d'accord pour un appel déjà traité est refusée", async () => {
  // Un seul appel annoncé, deux demandes identiques : la seconde ne correspond à aucun appel en attente.
  const call = { server: "memory", tool: "recall", args: { query: "relances" } };
  const { transport, sent } = fakeCodex(mcpElicitationPath([call, { ...call, unannounced: true }], { together: true }));
  const { hub, conversation } = setup(transport);
  void hub.enqueue(OWNER_CHAT, "Que sais-tu de mes relances ?", "chat", "web");
  await until(() => conversation.recent(OWNER_CHAT).some((m) => m.text === "Fini."));
  assert.deepEqual([answerOf(sent, 0), answerOf(sent, 1)], [ACCEPT, DECLINE]);
  assert.equal(hub.approvals().length, 0);
});

test("codex : un fil repris sans le serveur de mémoire est abandonné pour un fil neuf", async () => {
  const OLD = "fil-sans-outils";
  const status = (threadId: string) => ({ data: [{ name: "memory", runtimeStatus: threadId === OLD ? "failed" : "connected", tools: threadId === OLD ? {} : { recall: {} }, authStatus: "unsupported", resources: [], resourceTemplates: [] }] });
  const { transport, sent } = fakeCodex((msg, io) => {
    if (msg.method === "mcpServerStatus/list") return io.reply(status(msg.params.threadId));
    if (msg.method === "thread/resume") return io.reply({ thread: { id: OLD } });
    if (msg.method === "turn/start") {
      io.reply({ turn: { id: "turn-1" } });
      io.send({ method: "item/completed", params: { threadId: T, turnId: "turn-1", item: { type: "agentMessage", id: "m1", text: "Fait.", phase: "final_answer" } } });
      io.send({ method: "turn/completed", params: { threadId: T, turn: { id: "turn-1", status: "completed", error: null } } });
      return;
    }
    happyPath(msg, io);
  });
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const engine = createCodexEngine({ transport: () => transport, checkTools: true });
  const hub = createHub({ config, store, journal, conversation }, { execute: engine.execute });
  store.setSession(OWNER_CHAT, `codex:${OLD}`);
  await hub.enqueue(OWNER_CHAT, "Lis la fiche", "chat", "web");
  assert.ok(sent.some((m) => m.method === "thread/resume"), "le fil d'avant est d'abord repris");
  assert.ok(sent.some((m) => m.method === "thread/start"), "puis un fil neuf est ouvert");
  assert.equal(journal.get(1)!.session_id, `codex:${T}`);
  assert.equal(journal.get(1)!.status, "done");
  assert.match(journal.get(1)!.result ?? "", /^\(Mes outils ne répondaient plus/);
});

test("codex : statut des outils — prêt, absent, en démarrage, inconnu", async () => {
  const fake = (replies: any[]) => {
    let i = 0;
    return { request: async () => {
      const r = replies[Math.min(i++, replies.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    } };
  };
  const mem = (runtimeStatus: string | null, tools: object) => ({ data: [{ name: "memory", runtimeStatus, tools }] });
  assert.equal(await memoryStatus(fake([mem("connected", { recall: {} })]), "t"), "ok");
  assert.equal(await memoryStatus(fake([mem("failed", {})]), "t"), "missing");
  assert.equal(await memoryStatus(fake([{ data: [] }]), "t"), "missing");
  assert.equal(await memoryStatus(fake([mem("starting", {}), mem("connected", { recall: {} })]), "t"), "ok");
  assert.equal(await memoryStatus(fake([new Error("méthode inconnue")]), "t"), "unknown");
  assert.equal(await memoryStatus(fake([mem(null, { recall: {} })]), "t"), "ok");
});
