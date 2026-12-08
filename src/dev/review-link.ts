import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DevStore, DevTask } from "./store.ts";
import { once } from "./in-flight.ts";

/**
 * Reprendre une relecture : la fiche d'une tâche dev dit quel commit a été relu, et s'il est encore la tête
 * de la PR sur GitHub. Lecture seule côté GitHub : rien n'est écrit, poussé, commenté ni fusionné ici.
 *
 * - La preuve de revue (review_proof) est notée au moment où la tâche est acceptée, avec le SHA du commit
 *   accepté : jamais déduite de la tête actuelle de la PR. Une tâche d'avant cette colonne n'en a pas :
 *   « Commit relu inconnu ».
 * - La PR rattachée (review_link) l'est à la main, par son URL GitHub validée. Elle est à part de pr_url :
 *   une PR rattachée n'entre ni dans le suivi automatique, ni dans la fusion ou les réparations automatiques.
 * - « Vérifier sur GitHub » lit l'état et la tête (gh pr view). Un échec garde le dernier état réussi et sa
 *   date ; une PR remplacée repart sans aucune vérification de la précédente.
 * Ce qui vient de GitHub est de la donnée.
 */

export type LinkedPr = { url: string; owner: string; repo: string; number: number };
/** Qui a accepté la version relue : l'utilisateur dans Dev, le pilote automatique, ou l'arbitre du binôme. */
export type ReviewBy = "toi" | "pilote" | "arbitre";
export type ReviewProof = { sha: string; at: string; by: ReviewBy; round: number | null };
export type PrSnapshot = { state: "OPEN" | "CLOSED" | "MERGED"; draft: boolean; head: string; checkedAt: string };
export type ReviewLink = {
  pr: LinkedPr;
  linkedAt: string;
  /** La dernière vérification réussie, pour cette PR seulement. */
  last: PrSnapshot | null;
  /** Un échec après (ou sans) vérification réussie ; effacé par la suivante qui réussit. */
  failure: { error: string; at: string } | null;
};
/** Ce que GitHub dit de la PR : lu par gh, ou par un GitHub simulé dans les tests. */
export type PrHeadReading = { state: string; draft: boolean; head: string; number: number };
export type PrReader = (pr: LinkedPr, cwd: string) => Promise<PrHeadReading>;

const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Une URL de PR GitHub : https://github.com/<propriétaire>/<dépôt>/pull/<numéro>, éventuellement suivie
 * d'un onglet (/files, /commits), d'une ancre ou de paramètres. Rien d'autre (autre hôte, http, identifiants).
 */
export function parsePrUrl(input: string): LinkedPr | null {
  const raw = String(input ?? "").trim();
  if (!raw || raw.length > 500) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "github.com" || u.port || u.username || u.password) return null;
  const m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d{1,9})(?:\/(?:files|commits|checks)?)?\/?$/);
  if (!m) return null;
  const [, owner, repo, n] = m;
  const number = Number(n);
  if (!NAME.test(owner) || !NAME.test(repo) || repo.endsWith(".git") || !Number.isSafeInteger(number) || number < 1) return null;
  return { url: `https://github.com/${owner}/${repo}/pull/${number}`, owner, repo, number };
}

export const commitUrl = (pr: LinkedPr, sha: string) => `https://github.com/${pr.owner}/${pr.repo}/commit/${sha}`;

const run = promisify(execFile);
const ghBin = () => process.env.CLARK_GH_BIN?.trim() || "gh";

/** L'état et la tête de la PR, par `gh pr view` (lecture seule). */
export const readPrHead: PrReader = async (pr, cwd) => {
  const { stdout } = await run(ghBin(), ["pr", "view", pr.url, "--json", "state,isDraft,number,headRefOid"], {
    cwd,
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
  const raw = JSON.parse(stdout || "{}");
  return { state: String(raw.state ?? ""), draft: Boolean(raw.isDraft), head: String(raw.headRefOid ?? ""), number: Number(raw.number) };
};

function parseJson<T>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

export const reviewProofOf = (t: Pick<DevTask, "review_proof">): ReviewProof | null => {
  const p = parseJson<ReviewProof>(t.review_proof);
  return p && typeof p.sha === "string" && SHA.test(p.sha) ? p : null;
};
export const reviewLinkOf = (t: Pick<DevTask, "review_link">): ReviewLink | null => {
  const l = parseJson<ReviewLink>(t.review_link);
  return l?.pr?.url && parsePrUrl(l.pr.url) ? l : null;
};

/**
 * La preuve de revue : le SHA du commit accepté pour cette tâche, au moment de l'acceptation. Un SHA
 * incomplet ou absent (acceptée sans changement) ne remplace pas une preuve plus ancienne.
 */
export function recordReviewProof(store: DevStore, taskId: number, sha: string | null, by: ReviewBy, now: () => Date = () => new Date()) {
  if (!sha || !SHA.test(sha)) return;
  const t = store.get(taskId);
  store.update(taskId, { review_proof: JSON.stringify({ sha, at: now().toISOString(), by, round: t?.rounds ?? null } satisfies ReviewProof) });
}

/**
 * Rattache une PR à la tâche par son URL. La même PR : rien ne change (ses vérifications restent). Une autre :
 * elle remplace la précédente, sans rien garder de ses vérifications.
 */
export function linkReviewPr(store: DevStore, taskId: number, url: string, now: () => Date = () => new Date()): { ok: true; link: ReviewLink } | { error: string } {
  const t = store.get(taskId);
  if (!t) return { error: "Tâche introuvable." };
  const pr = parsePrUrl(url);
  if (!pr) return { error: "URL de PR GitHub attendue : https://github.com/propriétaire/dépôt/pull/numéro." };
  const prev = reviewLinkOf(t);
  if (prev && prev.pr.url.toLowerCase() === pr.url.toLowerCase()) return { ok: true, link: prev };
  const link: ReviewLink = { pr, linkedAt: now().toISOString(), last: null, failure: null };
  store.update(taskId, { review_link: JSON.stringify(link) });
  return { ok: true, link };
}

const errorText = (err: unknown) => {
  const msg = err instanceof Error ? (err as { stderr?: string }).stderr?.trim() || err.message : String(err);
  return short(msg.split("\n").find((l) => l.trim())?.trim() ?? "erreur inconnue", 200);
};

/**
 * « Vérifier sur GitHub » : lit l'état et la tête de la PR rattachée. Réussie, elle devient le dernier état
 * connu ; en échec (dépôt privé inaccessible, réseau, réponse illisible), l'échec est noté à côté et le
 * dernier état réussi reste. Une PR remplacée pendant la lecture : le résultat est jeté.
 */
export function verifyReviewPr(
  store: DevStore,
  taskId: number,
  opts: { read?: PrReader; now?: () => Date } = {},
): Promise<{ ok: true; link: ReviewLink } | { ok: false; link: ReviewLink | null; error: string }> {
  return once(`review-link:${taskId}`, { ok: false as const, link: null, error: "Une vérification est déjà en cours." }, async () => {
    const now = opts.now ?? (() => new Date());
    const t = store.get(taskId);
    if (!t) return { ok: false, link: null, error: "Tâche introuvable." };
    const link = reviewLinkOf(t);
    if (!link) return { ok: false, link: null, error: "Aucune PR rattachée à cette tâche." };
    const cwd = store.project(t.project_id)?.path ?? process.cwd();
    let snap: PrSnapshot | null = null;
    let error: string | null = null;
    try {
      const r = await (opts.read ?? readPrHead)(link.pr, cwd);
      const state = String(r.state).toUpperCase();
      const head = String(r.head).toLowerCase();
      if (r.number !== link.pr.number) error = `GitHub a répondu pour une autre PR (#${Number.isFinite(r.number) ? r.number : "?"})`;
      else if (state !== "OPEN" && state !== "CLOSED" && state !== "MERGED") error = `état GitHub inattendu (${short(state || "vide", 40)})`;
      else if (!SHA.test(head)) error = "tête de la PR illisible";
      else snap = { state, draft: Boolean(r.draft), head, checkedAt: now().toISOString() };
    } catch (err) {
      error = errorText(err);
    }
    // La PR a été remplacée (ou retirée) pendant la lecture : ce résultat ne la concerne plus.
    const current = reviewLinkOf(store.get(taskId) ?? ({ review_link: null } as Pick<DevTask, "review_link">));
    if (!current || current.pr.url !== link.pr.url || current.linkedAt !== link.linkedAt) return { ok: false, link: current, error: "La PR rattachée a changé pendant la vérification." };
    const next: ReviewLink = snap ? { ...current, last: snap, failure: null } : { ...current, failure: { error: error ?? "échec", at: now().toISOString() } };
    store.update(taskId, { review_link: JSON.stringify(next) });
    return snap ? { ok: true, link: next } : { ok: false, link: next, error: next.failure!.error };
  });
}

export type ReviewLinkView = {
  pr: { url: string; number: number; repo: string };
  linkedAt: string;
  /** null : « Commit relu inconnu » (tâche sans preuve de revue). */
  reviewed: { sha: string; url: string; at: string; by: ReviewBy } | null;
  /** Dernière vérification réussie de CETTE PR (null : jamais vérifiée). */
  github: { state: PrSnapshot["state"]; draft: boolean; head: string; headUrl: string; checkedAt: string } | null;
  /** La tête vérifiée diffère du commit relu. */
  gap: boolean;
  failure: { error: string; at: string } | null;
};

/** Ce que la fiche montre : rien sans PR rattachée. */
export function reviewLinkView(t: Pick<DevTask, "review_link" | "review_proof">): ReviewLinkView | null {
  const link = reviewLinkOf(t);
  if (!link) return null;
  const proof = reviewProofOf(t);
  const last = link.last;
  return {
    pr: { url: link.pr.url, number: link.pr.number, repo: `${link.pr.owner}/${link.pr.repo}` },
    linkedAt: link.linkedAt,
    reviewed: proof ? { sha: proof.sha, url: commitUrl(link.pr, proof.sha), at: proof.at, by: proof.by } : null,
    github: last ? { state: last.state, draft: last.draft, head: last.head, headUrl: commitUrl(link.pr, last.head), checkedAt: last.checkedAt } : null,
    gap: Boolean(proof && last && last.head !== proof.sha),
    failure: link.failure,
  };
}
