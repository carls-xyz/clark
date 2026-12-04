import assert from "node:assert/strict";
import { test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub, OWNER_CHAT } from "../src/core/hub.ts";
import { Store } from "../src/memory/store.ts";
import { selfApproves } from "../src/policy/permissions.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as unknown as Config;

test("accords : demande, sauf envois et suppressions, ou tout seul ; le navigateur engageant demande toujours", () => {
  const cmd = (c: string) => `Commande shell :\n${c}`;
  assert.equal(selfApproves(undefined, "Bash", cmd("npm test")), false, "par défaut, il demande");
  assert.equal(selfApproves("demande", "Bash", cmd("npm test")), false);
  assert.equal(selfApproves("sauf", "Bash", cmd("npm test && npx tsc")), true);
  assert.equal(selfApproves("sauf", "Write", "Write sur /Users/x/notes.md"), true);
  for (const c of ["rm -rf build", "git push origin main", "sudo launchctl kickstart", "curl -X POST https://x", "gh pr merge 12"]) assert.equal(selfApproves("sauf", "Bash", cmd(c)), false, c);
  assert.equal(selfApproves("sauf", "send_imessage", "iMessage à Julie"), false);
  assert.equal(selfApproves("tout", "Bash", cmd("npm run build && git add -A && git commit -m x && git push -u origin ma-branche")), true);
  assert.equal(selfApproves("tout", "Bash", cmd("git rm vieux.md && trash brouillon.txt")), true, "git rm et la corbeille se rattrapent");
  for (const c of ["rm -rf build", "npm test && rm data/clark.db", "rmdir vieux", "find . -name '*.log' -delete", "git clean -fd", "git branch -D essai", "git stash drop", "git push origin --delete essai", "git push origin :essai", "gh repo delete carls-xyz/x", "gh api repos/x/y -X DELETE", "curl -X DELETE https://api.x/1"])
    assert.equal(selfApproves("tout", "Bash", cmd(c)), false, `suppression définitive, toujours demandée : ${c}`);
  assert.equal(selfApproves("tout", "mcp__mail__delete_message", "Supprimer le mail"), false);
  assert.equal(selfApproves("tout", "send_imessage", "iMessage à Julie"), true);
  assert.equal(selfApproves("tout", "browser", "Navigateur · boutique — cliquer « Payer »"), false, "jamais seul : payer, publier, valider un formulaire");
});

test("accords « tout seul » : l'agent continue sans bouton, et c'est noté sur l'étape et dans le fil", async () => {
  process.env.CLARK_AUTO_ACCORDS = "tout";
  try {
    const store = new Store(":memory:");
    const journal = new TaskJournal(store.db);
    const conversation = new Conversation(store.db);
    let answer: boolean | null = null;
    const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
      deps.journal.recordStep({ taskId, toolUseId: "s1", tool: "Bash", input: { command: "npm run build" }, tier: "ask", status: "awaiting_approval" });
      answer = await opts.approve({ tool: "Bash", summary: "Commande shell :\nnpm run build" });
      deps.journal.finish(taskId, "done", "Fait.", 0);
      return { text: "Fait.", costUsd: 0, status: "done" };
    }) as unknown as typeof executeTask;
    const hub = createHub({ config, store, journal, conversation }, { execute });
    await hub.enqueue(OWNER_CHAT, "Lance le build", "chat", "web");
    assert.equal(answer, true);
    assert.equal(hub.approvals().length, 0, "rien n'attend de clic");
    assert.equal((store.db.prepare("SELECT approved_by FROM steps WHERE tool_use_id = 's1'").get() as { approved_by: string }).approved_by, "clark");
    assert.ok(conversation.recent(OWNER_CHAT).some((m) => /^Autorisé seul : npm run build/.test(m.text)));
  } finally {
    delete process.env.CLARK_AUTO_ACCORDS;
  }
});
