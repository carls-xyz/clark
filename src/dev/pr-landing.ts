import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hub } from "../core/hub.ts";
import { OWNER_CHAT } from "../core/hub.ts";
import { branchExists, freshBase, git, removeWorktree } from "./git.ts";
import { openPullRequest, prDraft } from "./groups.ts";
import type { DevTask } from "./store.ts";

const run = promisify(execFile);
const ghBin = () => process.env.CLARK_GH_BIN?.trim() || "gh";

/**
 * Accepter une tâche de suivi pousse son commit sur la branche de la PR qu'elle suit. Si cette PR a été
 * fusionnée (ou fermée) pendant le travail, le commit partait sur une branche que plus rien ne fusionne :
 * le changement était perdu sans que personne le voie (portfolio, tâche #42, poussée 28 s après la fusion
 * de la PR #14). Juste avant d'envoyer, Clark relit donc l'état de la PR ; plus ouverte, le commit est repris
 * sur une branche neuve depuis la base à jour, avec sa propre PR.
 */

export type PrState = { state: "OPEN" | "MERGED" | "CLOSED"; number: number | null; base: string | null };

/** L'état de la PR, lu juste avant d'envoyer. null : GitHub injoignable, on ne sait pas. */
export async function prStateNow(cwd: string, url: string): Promise<PrState | null> {
  try {
    const { stdout } = await run(ghBin(), ["pr", "view", url, "--json", "state,number,baseRefName"], { cwd, timeout: 30_000, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" } });
    const raw = JSON.parse(stdout);
    if (!["OPEN", "MERGED", "CLOSED"].includes(raw.state)) return null;
    return { state: raw.state, number: typeof raw.number === "number" ? raw.number : null, base: typeof raw.baseRefName === "string" ? raw.baseRefName : null };
  } catch {
    return null;
  }
}

/** La PR que suit la tâche : la sienne, ou celle de la tâche ou du groupe qu'elle suit (pr_of). */
export function followedPrUrl(hub: Hub, t: Pick<DevTask, "pr_url" | "pr_of">): string | null {
  if (t.pr_url) return t.pr_url;
  const m = t.pr_of?.match(/^(task|group):(\d+)$/);
  if (!m) return null;
  return (m[1] === "task" ? hub.deps.store.dev.get(Number(m[2]))?.pr_url : hub.deps.store.dev.group(Number(m[2]))?.pr_url) ?? null;
}

/**
 * La PR suivie n'est plus ouverte : les commits de la tâche (de base_commit à sha) sont repris sur une branche
 * neuve depuis la base à jour, envoyée avec sa propre PR. Un conflit : rien n'est envoyé, et l'utilisateur le sait.
 */
export async function landAfterMerge(hub: Hub, id: number, t: DevTask, repo: string, projectName: string, sha: string, pr: PrState, defaultBase: string): Promise<{ ok: true; branch: string; url: string | null } | { error: string }> {
  const { store } = hub.deps;
  const what = `la PR${pr.number ? ` #${pr.number}` : ""} a été ${pr.state === "MERGED" ? "fusionnée" : "fermée"} pendant le travail`;
  const base = pr.base ?? defaultBase;
  let branch = `${t.branch}-suite`;
  for (let i = 2; await branchExists(repo, branch); i++) branch = `${t.branch}-suite-${i}`;
  // La base vient d'avancer (la fusion) : relue pour de bon, sans le cache de 30 s de freshBase.
  let start = base;
  try {
    await git(repo, ["fetch", "--quiet", "--no-tags", "origin", base], { timeoutMs: 30_000 });
    start = `origin/${base}`;
  } catch {
    start = (await freshBase(repo, base)).ref;
  }
  const dir = mkdtempSync(join(tmpdir(), "clark-suite-"));
  const range = t.base_commit && t.base_commit !== sha ? `${t.base_commit}..${sha}` : sha;
  try {
    await git(repo, ["worktree", "add", "-b", branch, dir, start]);
    await git(dir, ["-c", "core.hooksPath=/dev/null", "cherry-pick", "--allow-empty", range]);
  } catch (err) {
    await git(dir, ["cherry-pick", "--abort"]).catch(() => {});
    await removeWorktree(repo, dir, branch, true).catch(() => {});
    const error = `Rien n'est envoyé : ${what}, et reprendre le commit ${sha.slice(0, 7)} sur ${base} à jour bute sur un conflit (${err instanceof Error ? err.message.split("\n")[0] : String(err)}). Le commit reste sur la branche locale ${t.branch} de ${projectName} : relance la tâche pour le refaire depuis ${base}.`;
    store.dev.update(id, { error });
    await hub.post(OWNER_CHAT, error, "system", "pr");
    return { error };
  }
  const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
  await removeWorktree(repo, dir, branch, false).catch(() => {});
  // La tâche ne suit plus l'ancienne PR : sa branche neuve et son commit repris, prêts pour leur propre PR.
  store.dev.update(id, { branch, commit: head, pr_url: null, pr_of: null, existing_branch: 0, error: null });
  const draft = prDraft(hub, "task", id);
  const opened = draft ? await openPullRequest(hub, "task", id, { title: draft.title, body: draft.body }) : ({ error: "brouillon de PR introuvable" } as const);
  const url = store.dev.get(id)?.pr_url ?? null;
  if (opened === "done" && url) {
    await hub.post(OWNER_CHAT, `Tâche dev #${id} (${projectName}) : ${what}, son commit n'y serait jamais entré. Je l'ai repris sur la branche ${branch}, depuis ${base} à jour : nouvelle PR ${url}.`, "system", "pr");
    return { ok: true, branch, url };
  }
  const why = typeof opened === "object" && "error" in opened ? opened.error : String(opened);
  const error = `${what[0].toUpperCase()}${what.slice(1)} : commit repris sur la branche ${branch} (${head.slice(0, 7)}), mais la nouvelle PR n'a pas pu s'ouvrir : ${why}. Ouvre-la depuis la fiche de la tâche, dans Dev.`;
  store.dev.update(id, { error });
  await hub.post(OWNER_CHAT, error, "system", "pr");
  return { error };
}
