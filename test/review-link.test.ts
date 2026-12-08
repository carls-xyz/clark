/**
 * Reprise des relectures (src/dev/review-link.ts) : une PR rattachée à la main, vérifiée sur un GitHub simulé.
 *
 * Scénario principal, par le vrai chemin d'acceptation (agent simulé, dépôt git local, sans réseau) :
 *  - la tâche est acceptée : son commit A devient la preuve de revue ;
 *  - la PR est rattachée par son URL, vérifiée : tête A, pas d'écart, heure de vérification notée ;
 *  - la tête passe à B : l'écart est signalé, A et son lien restent, B est indiquée, l'heure suit ;
 *  - la vérification suivante échoue (dépôt privé inaccessible) : l'échec est noté, l'état B et son heure restent ;
 *  - la PR est remplacée : aucune vérification de la précédente n'est montrée.
 * Aussi : une ancienne tâche sans preuve (« Commit relu inconnu »), une PR remplacée pendant une lecture,
 * l'URL validée, et la lecture par gh qui n'appelle que `gh pr view` (aucune écriture sur GitHub).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Config } from "../src/config.ts";
import type { executeTask, RunOptions } from "../src/core/agent.ts";
import { Conversation } from "../src/core/conversation.ts";
import { createHub } from "../src/core/hub.ts";
import { acceptDevTask, addProject, startDevTask } from "../src/dev/runner.ts";
import { linkReviewPr, parsePrUrl, readPrHead, recordReviewProof, reviewLinkView, verifyReviewPr, type LinkedPr, type PrHeadReading, type PrReader } from "../src/dev/review-link.ts";
import { Store } from "../src/memory/store.ts";
import { TaskJournal } from "../src/tasks/journal.ts";

const root = mkdtempSync(join(tmpdir(), "clark-review-link-"));
process.env.CLARK_DEV_DIR = join(root, "worktrees");
after(() => rmSync(root, { recursive: true, force: true }));

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const config = { telegram: null, hasApiKey: true, engine: "claude", codexModel: null, engineAuto: false, heartbeatMinutes: 0, roleEngines: {}, webPort: 0, model: "m", maxUsdPerTask: 1, maxUsdPerDay: 5, briefHour: null } as Config;
const until = async (check: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.ok(check(), "condition jamais atteinte");
};

const PR_URL = "https://github.com/demo/site-demo/pull/42";
const OTHER_URL = "https://github.com/demo/site-demo/pull/43";
const B = "b".repeat(40);

/** GitHub simulé : l'état de chaque PR, ou une panne ; chaque lecture est notée. */
function fakeGithub() {
  const prs = new Map<number, PrHeadReading>();
  const reads: LinkedPr[] = [];
  let failure: string | null = null;
  let gate: Promise<void> | null = null;
  const read: PrReader = async (pr) => {
    reads.push(pr);
    if (gate) await gate;
    if (failure) {
      const err = new Error("Command failed: gh pr view") as Error & { stderr?: string };
      err.stderr = failure;
      throw err;
    }
    const st = prs.get(pr.number);
    if (!st) throw new Error(`GraphQL: Could not resolve to a PullRequest with the number of ${pr.number}.`);
    return { ...st };
  };
  return {
    read,
    reads,
    set: (n: number, st: Omit<PrHeadReading, "number">) => prs.set(n, { ...st, number: n }),
    fail: (msg: string | null) => (failure = msg),
    hold: () => {
      let release!: () => void;
      gate = new Promise((r) => (release = r));
      return () => {
        gate = null;
        release();
      };
    },
  };
}

/** Une horloge qu'on avance à la main : les heures de vérification sont exactes. */
function clock(start: string) {
  let t = new Date(start).getTime();
  return { now: () => new Date(t), at: (iso: string) => (t = new Date(iso).getTime()) };
}

/** Une tâche faite par un agent simulé, puis acceptée par le chemin réel : son commit est la preuve de revue. */
async function acceptedTask() {
  const dir = join(root, `site-${Math.random().toString(36).slice(2, 7)}`);
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q", "-b", "main");
  sh(dir, "config", "user.email", "test@example.com");
  sh(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "style.css"), ".muted {\n  color: #9a9a9a;\n}\n");
  sh(dir, "add", ".");
  sh(dir, "commit", "-q", "-m", "départ");
  const store = new Store(":memory:");
  const journal = new TaskJournal(store.db);
  const conversation = new Conversation(store.db);
  const execute = (async (deps: any, taskId: number, opts: RunOptions) => {
    writeFileSync(join(opts.cwd!, "style.css"), ".muted {\n  color: #595959;\n}\n");
    deps.journal.finish(taskId, "done", "Fait.\nBILAN : réussi", 0);
    return { text: "Fait.\nBILAN : réussi", costUsd: 0, status: "done" };
  }) as unknown as typeof executeTask;
  const hub = createHub({ config, store, journal, conversation }, { execute, executors: { claude: execute } });
  const p = (await addProject(hub, { name: "site", path: dir })) as any;
  const t = startDevTask(hub, { projectId: p.id, instruction: "Fonce la couleur du texte secondaire" }) as any;
  await until(() => store.dev.get(t.id)!.status === "review");
  assert.equal(await acceptDevTask(hub, t.id), "done");
  return { store, hub, id: t.id as number, project: p, dir };
}

test("URL de PR validée : github.com en https, propriétaire, dépôt, numéro ; le reste est refusé", () => {
  assert.deepEqual(parsePrUrl(" https://github.com/demo/site-demo/pull/42 "), { url: PR_URL, owner: "demo", repo: "site-demo", number: 42 });
  assert.equal(parsePrUrl("https://github.com/demo/site-demo/pull/42/files")?.url, PR_URL);
  assert.equal(parsePrUrl("https://github.com/demo/site-demo/pull/42#issuecomment-1")?.url, PR_URL);
  assert.equal(parsePrUrl("https://github.com/demo/site-demo/pull/42?w=1")?.number, 42);
  for (const bad of [
    "",
    "http://github.com/demo/site-demo/pull/42",
    "https://gitlab.com/demo/site-demo/pull/42",
    "https://github.com.evil.example/demo/site-demo/pull/42",
    "https://user:pass@github.com/demo/site-demo/pull/42",
    "https://github.com/demo/site-demo/issues/42",
    "https://github.com/demo/site-demo/pull/0",
    "https://github.com/demo/site-demo/pull/abc",
    "https://github.com/demo/site-demo/pull/42/merge",
    "https://github.com/demo/site-demo.git/pull/42",
    "https://github.com/demo/site%20demo/pull/42",
    "github.com/demo/site-demo/pull/42",
    "javascript:alert(1)",
  ])
    assert.equal(parsePrUrl(bad), null, bad);
});

test("revue de A, tête passée à B : A et son lien restent, l'écart et B sont signalés, l'heure suit ; puis échec après succès ; puis PR remplacée", async () => {
  const { store, id } = await acceptedTask();
  const gh = fakeGithub();
  const c = clock("2026-12-08T09:00:00Z");
  const A = store.dev.get(id)!.commit!;
  assert.match(A, /^[0-9a-f]{40}$/);

  // La preuve de revue vient de l'acceptation, avant toute PR et toute lecture GitHub.
  const proof = JSON.parse(store.dev.get(id)!.review_proof!);
  assert.equal(proof.sha, A);
  assert.equal(proof.by, "toi");
  assert.equal(reviewLinkView(store.dev.get(id)!), null, "rien à montrer sans PR rattachée");

  assert.deepEqual(linkReviewPr(store.dev, id, "https://github.com/demo/site-demo/pull/42/files", c.now).hasOwnProperty("ok"), true);
  let v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.pr.url, PR_URL);
  assert.equal(v.github, null, "pas encore vérifiée");
  assert.equal(v.reviewed?.sha, A);
  assert.equal(v.gap, false);

  // Première vérification : la tête est A.
  gh.set(42, { state: "OPEN", draft: true, head: A });
  c.at("2026-12-08T09:05:00Z");
  assert.equal((await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now })).ok, true);
  v = reviewLinkView(store.dev.get(id)!)!;
  assert.deepEqual(v.github, { state: "OPEN", draft: true, head: A, headUrl: `https://github.com/demo/site-demo/commit/${A}`, checkedAt: "2026-12-08T09:05:00.000Z" });
  assert.equal(v.gap, false);
  assert.equal(v.failure, null);

  // Quelqu'un pousse B sur la PR : l'écart est signalé, A reste le commit relu, avec son lien.
  gh.set(42, { state: "OPEN", draft: false, head: B });
  c.at("2026-12-08T10:30:00Z");
  assert.equal((await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now })).ok, true);
  v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.gap, true);
  assert.equal(v.reviewed?.sha, A, "le commit relu n'est pas déduit de la tête");
  assert.equal(v.reviewed?.url, `https://github.com/demo/site-demo/commit/${A}`);
  assert.equal(v.github?.head, B);
  assert.equal(v.github?.headUrl, `https://github.com/demo/site-demo/commit/${B}`);
  assert.equal(v.github?.draft, false);
  assert.equal(v.github?.checkedAt, "2026-12-08T10:30:00.000Z");
  assert.equal(JSON.parse(store.dev.get(id)!.review_proof!).sha, A, "la preuve enregistrée n'a pas bougé");

  // Échec après succès : dépôt devenu inaccessible. Le dernier état réussi (B, 10:30) reste visible.
  gh.fail("GraphQL: Could not resolve to a Repository with the name 'demo/site-demo'. (repository)");
  c.at("2026-12-08T11:00:00Z");
  const failed = await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now });
  assert.equal(failed.ok, false);
  v = reviewLinkView(store.dev.get(id)!)!;
  assert.match(v.failure!.error, /Could not resolve to a Repository/);
  assert.equal(v.failure!.at, "2026-12-08T11:00:00.000Z");
  assert.equal(v.github?.head, B, "dernier état réussi gardé");
  assert.equal(v.github?.checkedAt, "2026-12-08T10:30:00.000Z", "avec sa date");
  assert.equal(v.reviewed?.sha, A);
  assert.equal(v.gap, true);

  // De nouveau accessible : l'échec s'efface, la date avance.
  gh.fail(null);
  gh.set(42, { state: "MERGED", draft: false, head: B });
  c.at("2026-12-08T11:10:00Z");
  assert.equal((await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now })).ok, true);
  v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.failure, null);
  assert.equal(v.github?.state, "MERGED");
  assert.equal(v.github?.checkedAt, "2026-12-08T11:10:00.000Z");

  // Rattacher de nouveau la même PR ne remet rien à zéro.
  linkReviewPr(store.dev, id, PR_URL, c.now);
  assert.equal(reviewLinkView(store.dev.get(id)!)!.github?.checkedAt, "2026-12-08T11:10:00.000Z");

  // PR remplacée : rien de la précédente (ni état, ni tête, ni échec, ni écart).
  linkReviewPr(store.dev, id, OTHER_URL, c.now);
  v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.pr.number, 43);
  assert.equal(v.github, null);
  assert.equal(v.failure, null);
  assert.equal(v.gap, false);
  assert.equal(v.reviewed?.sha, A, "la preuve est celle de la tâche, pas de la PR");
  assert.equal(v.reviewed?.url, `https://github.com/demo/site-demo/commit/${A}`);

  assert.ok(gh.reads.every((r) => r.number === 42), "seule la PR rattachée a été lue");
});

test("ancienne tâche sans preuve : « Commit relu inconnu », même quand GitHub donne une tête", async () => {
  const { store, id } = await acceptedTask();
  // Une tâche acceptée avant la colonne : son commit existe, mais aucune preuve de revue n'a été notée.
  store.dev.update(id, { review_proof: null });
  const gh = fakeGithub();
  const c = clock("2026-12-08T14:00:00Z");
  const head = store.dev.get(id)!.commit!;
  linkReviewPr(store.dev, id, PR_URL, c.now);
  gh.set(42, { state: "CLOSED", draft: false, head });
  assert.equal((await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now })).ok, true);
  const v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.reviewed, null, "pas déduit de la tête, même identique au commit de la tâche");
  assert.equal(v.gap, false);
  assert.equal(v.github?.state, "CLOSED");
  assert.equal(v.github?.checkedAt, "2026-12-08T14:00:00.000Z");
  assert.equal(store.dev.get(id)!.review_proof, null, "la vérification n'écrit jamais de preuve");
});

test("PR remplacée pendant une lecture : le résultat de l'ancienne est jeté ; double clic : une seule lecture", async () => {
  const { store, id } = await acceptedTask();
  const gh = fakeGithub();
  const c = clock("2026-12-08T15:00:00Z");
  linkReviewPr(store.dev, id, PR_URL, c.now);
  gh.set(42, { state: "OPEN", draft: false, head: B });
  const release = gh.hold();
  const pending = verifyReviewPr(store.dev, id, { read: gh.read, now: c.now });
  const second = await verifyReviewPr(store.dev, id, { read: gh.read, now: c.now });
  assert.deepEqual(second, { ok: false, link: null, error: "Une vérification est déjà en cours." });
  await until(() => gh.reads.length === 1);
  linkReviewPr(store.dev, id, OTHER_URL, c.now);
  release();
  const r = await pending;
  assert.equal(r.ok, false);
  const v = reviewLinkView(store.dev.get(id)!)!;
  assert.equal(v.pr.number, 43);
  assert.equal(v.github, null, "la tête de la #42 n'apparaît pas sur la #43");
  assert.equal(v.failure, null);
});

test("réponse GitHub incohérente : notée comme échec, sans toucher au dernier état réussi", async () => {
  const { store, id } = await acceptedTask();
  const A = store.dev.get(id)!.commit!;
  const c = clock("2026-12-08T16:00:00Z");
  linkReviewPr(store.dev, id, PR_URL, c.now);
  const ok: PrReader = async () => ({ state: "OPEN", draft: false, head: A, number: 42 });
  await verifyReviewPr(store.dev, id, { read: ok, now: c.now });
  for (const bad of [
    { state: "OPEN", draft: false, head: A, number: 41 },
    { state: "WEIRD", draft: false, head: A, number: 42 },
    { state: "OPEN", draft: false, head: "abc", number: 42 },
  ]) {
    c.at("2026-12-08T16:30:00Z");
    const r = await verifyReviewPr(store.dev, id, { read: async () => bad, now: c.now });
    assert.equal(r.ok, false);
    const v = reviewLinkView(store.dev.get(id)!)!;
    assert.ok(v.failure);
    assert.equal(v.github?.checkedAt, "2026-12-08T16:00:00.000Z");
    assert.equal(v.github?.head, A);
  }
});

test("preuve de revue : seulement un SHA complet ; une acceptation sans commit ne l'efface pas ; qui a accepté est noté", () => {
  const store = new Store(":memory:");
  const pid = store.dev.addProject({ name: "p", path: join(root, "p"), baseBranch: "main" });
  const id = store.dev.create({ projectId: pid, title: "t", instruction: "i", engine: null, branch: "b", worktree: join(root, "w") });
  recordReviewProof(store.dev, id, "abc1234", "toi");
  assert.equal(store.dev.get(id)!.review_proof, null);
  const A = "a".repeat(40);
  recordReviewProof(store.dev, id, A, "pilote", () => new Date("2026-12-08T08:00:00Z"));
  recordReviewProof(store.dev, id, null, "toi");
  const p = JSON.parse(store.dev.get(id)!.review_proof!);
  assert.deepEqual({ sha: p.sha, by: p.by, at: p.at }, { sha: A, by: "pilote", at: "2026-12-08T08:00:00.000Z" });
  assert.deepEqual(linkReviewPr(store.dev, id, "https://example.com/pull/1"), { error: "URL de PR GitHub attendue : https://github.com/propriétaire/dépôt/pull/numéro." });
  assert.equal(store.dev.get(id)!.review_link, null);
});

test("lecture par gh : seulement `gh pr view` avec l'URL validée ; dépôt privé inaccessible : l'erreur de gh remonte", async () => {
  const dir = mkdtempSync(join(root, "gh-"));
  const log = join(dir, "calls.log");
  const bin = join(dir, "gh");
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[2].endsWith("/pull/7")) { process.stderr.write("GraphQL: Could not resolve to a Repository with the name 'prive/depot'. (repository)\\n"); process.exit(1); }
process.stdout.write(JSON.stringify({ state: "MERGED", isDraft: false, number: 42, headRefOid: "${B}" }));
`,
  );
  chmodSync(bin, 0o755);
  const before = process.env.CLARK_GH_BIN;
  process.env.CLARK_GH_BIN = bin;
  try {
    const pr = parsePrUrl(PR_URL)!;
    assert.deepEqual(await readPrHead(pr, dir), { state: "MERGED", draft: false, head: B, number: 42 });

    const store = new Store(":memory:");
    const pid = store.dev.addProject({ name: "prive", path: dir, baseBranch: "main" });
    const id = store.dev.create({ projectId: pid, title: "t", instruction: "i", engine: null, branch: "b", worktree: join(root, "w2") });
    linkReviewPr(store.dev, id, "https://github.com/prive/depot/pull/7");
    const r = await verifyReviewPr(store.dev, id);
    assert.equal(r.ok, false);
    assert.match(reviewLinkView(store.dev.get(id)!)!.failure!.error, /Could not resolve to a Repository with the name 'prive\/depot'/);

    const calls = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
    assert.equal(calls.length, 2);
    for (const c of calls) {
      assert.deepEqual(c.slice(0, 2), ["pr", "view"], "aucune autre commande gh (rien n'écrit sur GitHub)");
      assert.deepEqual(c.slice(3), ["--json", "state,isDraft,number,headRefOid"]);
    }
    assert.deepEqual(calls.map((c) => c[2]), [PR_URL, "https://github.com/prive/depot/pull/7"]);
  } finally {
    if (before === undefined) delete process.env.CLARK_GH_BIN;
    else process.env.CLARK_GH_BIN = before;
  }
});
