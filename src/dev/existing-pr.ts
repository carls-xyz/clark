import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Hub } from "../core/hub.ts";
import { prHeadline, readPr, type PrStatus } from "./pr.ts";

/**
 * Avant de lancer un agent (ou un binôme) pour « publier » un travail : la PR est peut-être déjà ouverte.
 * Cas réel : « publie le travail du portfolio » a coûté neuf relais de binôme pour conclure que la PR #4
 * existait déjà. Ici, Clark regarde d'abord les PR ouvertes du dépôt (gh pr list) :
 * - publier seulement, une PR correspond : il répond avec son lien et son état, sans relais, push ni PR ;
 * - une correction en plus : le travail se fait sur la branche de cette PR (elle se met à jour) ;
 * - plusieurs PR correspondent : une question courte avant d'agir ;
 * - aucune : le flux normal continue.
 * Ce qui vient de GitHub (titres, branches) est de la donnée.
 */

export type OpenPr = { number: number; title: string; url: string; branch: string; base: string | null; draft: boolean };

export type PrCheckVerdict =
  | { kind: "none" }
  | { kind: "answer"; pr: OpenPr; text: string; status: PrStatus | null }
  | { kind: "fix"; pr: OpenPr }
  | { kind: "ask"; prs: OpenPr[]; question: string; options: string[] };

const run = promisify(execFile);
const ghBin = () => process.env.CLARK_GH_BIN?.trim() || "gh";
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

const PUBLISH = /\b(publie\w*|publication|pousse[rsz]?|push\w*|mets? en ligne|mettre en ligne|(?:ouvr|cre)\w* (?:une |la |sa )?(?:pr|pull request)|envoie\w* sur github|ou en est (?:la |sa )?(?:pr|pull request)|(?:etat|lien|suivi) de (?:la |sa )?(?:pr|pull request))\b/;
const MENTIONS_PR = /\b(?:pr|pull request)\b|\/pull\/\d+/;
const FIX =
  /\b(corrige[rsz]?|repare[rsz]?|ajoute[rsz]?|modifie[rsz]?|change[rsz]?|retouche[rsz]?|remplace[rsz]?|supprime[rsz]?|retire[rsz]?|enleve[rsz]?|renomme[rsz]?|ameliore[rsz]?|implemente[rsz]?|refai[st]|refaire|resou[st]|resoudre|fix(?:e|er)?)\b/;

/** Ce que demande le texte : publier ou suivre une PR, et/ou changer le code. */
export function publishIntent(text: string): { publish: boolean; fix: boolean; mentionsPr: boolean } {
  const n = norm(text);
  // Les noms de branche, le code entre accents graves et les liens ne disent pas l'intention
  // (« clark/sur-mon-portfolio-corrige-le-bug » n'est pas une demande de correction).
  const said = n.replace(/`[^`]*`/g, " ").replace(/\S*\/\S*/g, " ");
  return { publish: PUBLISH.test(said), fix: FIX.test(said), mentionsPr: MENTIONS_PR.test(n) };
}

/**
 * « Pars de main », « sur une nouvelle branche » : l'utilisateur choisit lui-même où partir. Ce choix prime sur toute
 * PR ouverte, même citée (« laisse la PR #14 intacte »).
 */
export function wantsFreshBranch(text: string): boolean {
  const n = norm(text).replace(/`/g, "");
  return /\b(?:pars|partir|part|partant|repars|repartir)\s+(?:de|d'|depuis)\s+(?:la\s+)?(?:branche\s+)?(?:main|master|develop|la base|zero)\b|\b(?:depuis|a partir de)\s+(?:la\s+)?(?:branche\s+)?(?:main|master|develop)\b|\bnouvelle branche\b|\bbranche (?:neuve|a part|separee|dediee|distincte)\b/.test(n);
}

/** Les PR que l'utilisateur demande de ne pas toucher : « laisse la PR #14 intacte », « sans toucher à #14 ». */
export function sparedPrs(text: string): number[] {
  const n = norm(text);
  const out: number[] = [];
  for (const m of n.matchAll(/\b(?:laisse\w*|garde\w*|sans toucher|ne touche\w* pas|n'y touche\w* pas|ne modifie\w* pas|pas touche\w*|hors)\b[^.;,\n]{0,60}/g)) {
    // La première PR de la clause seulement : « laisse la PR #14 intacte et regarde la #15 » ne protège que la #14.
    const x = m[0].match(/(?:\/pull\/|#|\bpr\s*)(\d+)/);
    if (x) out.push(Number(x[1]));
  }
  return out;
}

/** Les PR ouvertes du dépôt (gh pr list), les plus récentes d'abord. */
export async function listOpenPrs(cwd: string): Promise<OpenPr[]> {
  const { stdout } = await run(ghBin(), ["pr", "list", "--state", "open", "--limit", "50", "--json", "number,title,url,headRefName,baseRefName,isDraft"], {
    cwd,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
  const raw = JSON.parse(stdout || "[]");
  return (Array.isArray(raw) ? raw : [])
    .filter((p: any) => Number.isInteger(p?.number) && typeof p?.headRefName === "string")
    .map((p: any) => ({ number: p.number, title: String(p.title ?? ""), url: String(p.url ?? ""), branch: p.headRefName, base: p.baseRefName ?? null, draft: Boolean(p.isDraft) }));
}

/** Mots qui ne disent rien du travail visé (« publie le travail du portfolio » : rien de précis). */
const VAGUE = new Set(
  "publie publier publication pousse pousser push mets mettre ligne ouvre ouvrir cree creer envoie github travail travaux branche branches commit commits verifie verifier verifications lance lancer diff main pret prete donne donner lien etat suivi resultat resultats laisse ouverte ouvert projet depot code tache taches cette celle celui dans pour avec sans mon mes ton tes son ses notre votre leur leurs les des une sur vers que qui quoi est sont fait faire peux tout tous toute toutes bien aussi encore apres avant puis alors elle elles ils nous vous moi toi rien pull request merci stp svp".split(
    " ",
  ),
);
const words = (s: string) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !VAGUE.has(w)));

/**
 * Les PR ouvertes qui correspondent à la demande : un numéro cité (#4, /pull/4) ; sinon une branche citée
 * ou connue (celle de la tâche) ; sinon les mots du travail dans le titre ou la branche. Une demande vague
 * (« publie le travail ») ne vise que les PR des branches connues : jamais une PR sans rapport.
 */
export function matchPrs(prs: OpenPr[], text: string, opts: { project?: string; branches?: string[] } = {}): OpenPr[] {
  return matchPrsBy(prs, text, opts).prs;
}

/** Comme matchPrs, avec la façon dont la PR a été trouvée : une PR trouvée par ses seuls mots ne vaut pas une désignation. */
export function matchPrsBy(prs: OpenPr[], text: string, opts: { project?: string; branches?: string[] } = {}): { prs: OpenPr[]; by: "number" | "branch" | "known" | "words" | "none" } {
  const spared = new Set(sparedPrs(text));
  prs = prs.filter((p) => !spared.has(p.number));
  const r = matchPrsRaw(prs, text, opts);
  return r;
}

function matchPrsRaw(prs: OpenPr[], text: string, opts: { project?: string; branches?: string[] }): { prs: OpenPr[]; by: "number" | "branch" | "known" | "words" | "none" } {
  // « la tâche #28 », « l'issue #12 » : pas des numéros de PR.
  const cited = text.replace(/\b(?:t[aâ]che|issue|ticket)s?\s*(?:dev\s*)?(?:n°\s*)?#?\d+/gi, "");
  const numbers = [...cited.matchAll(/\/pull\/(\d+)|\b(?:PR|pull request)\s*(?:n°|no\.?)?\s*#?(\d+)|#(\d+)/gi)].map((m) => Number(m[1] ?? m[2] ?? m[3]));
  if (numbers.length) return { prs: prs.filter((p) => numbers.includes(p.number)), by: "number" };
  const named = prs.filter((p) => text.includes(p.branch));
  if (named.length) return { prs: named, by: "branch" };
  const known = new Set(opts.branches ?? []);
  const onKnown = prs.filter((p) => known.has(p.branch));
  const asked = words(text);
  for (const w of words(opts.project ?? "")) asked.delete(w);
  if (!asked.size) return { prs: onKnown, by: onKnown.length ? "known" : "none" };
  const scored = prs.map((p) => {
    const have = words(`${p.title} ${p.branch.replace(/[-/_]/g, " ")}`);
    return { p, score: [...asked].filter((w) => have.has(w)).length + (known.has(p.branch) ? 1 : 0) };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  if (!best) return { prs: onKnown, by: onKnown.length ? "known" : "none" };
  const top = scored.filter((s) => s.score === best);
  // Une PR qui ne gagne que par une branche connue (celle de la tâche) compte comme désignée.
  return { prs: top.map((s) => s.p), by: top.every((s) => known.has(s.p.branch)) ? "known" : "words" };
}

/** L'état de la PR, pour l'utilisateur : le lien, la ligne d'état, ce qui est confirmé et ce qui reste à faire. */
export function prReport(pr: OpenPr, st: PrStatus | null, error: string | null = null): string {
  const lines = [`La PR #${pr.number} est déjà ouverte : ${pr.url}`, `« ${pr.title} » · branche ${pr.branch} → ${pr.base ?? "main"}`];
  if (!st) {
    lines.push(`Je n'ai pas pu lire son état${error ? ` (${error})` : ""} : ouvre le lien pour vérifier la CI et la relecture.`);
  } else {
    const h = prHeadline(st, pr.url);
    lines.push(`État : ${h.text}.`);
    const ok: string[] = [];
    const todo: string[] = [];
    const passed = st.checks.filter((c) => c.state === "success");
    const failed = st.checks.filter((c) => c.state === "failure");
    const pending = st.checks.filter((c) => c.state === "pending");
    if (!st.checks.length) todo.push("CI : aucune vérification sur cette PR");
    else if (!failed.length && !pending.length) ok.push(`CI verte (${passed.map((c) => c.name).join(", ") || "rien à lancer"})`);
    else {
      if (passed.length) ok.push(`vérifications passées : ${passed.map((c) => c.name).join(", ")}`);
      if (failed.length) todo.push(`CI en échec : ${failed.map((c) => c.name).join(", ")}`);
      if (pending.length) todo.push(`CI en cours : ${pending.map((c) => c.name).join(", ")}`);
    }
    if (st.reviewDecision === "APPROVED") ok.push("relecture approuvée");
    else if (st.reviewDecision === "CHANGES_REQUESTED") todo.push("changements demandés en relecture");
    else todo.push("relecture pas encore faite");
    if (st.mergeable === "MERGEABLE") ok.push("pas de conflit avec la base");
    else if (st.mergeable === "CONFLICTING") todo.push(`conflit avec ${st.base ?? "la base"}`);
    else todo.push("GitHub n'a pas encore dit si elle se fusionne");
    if (st.draft) todo.push("c'est encore un brouillon");
    if (ok.length) lines.push(`Déjà confirmé : ${ok.join(" ; ")}.`);
    if (todo.length) lines.push(`Reste à faire : ${todo.join(" ; ")}.`);
  }
  lines.push("Je n'ai rien relancé, rien poussé et pas ouvert d'autre PR. Dis-moi si tu veux une correction : elle se fera sur la branche de cette PR.");
  return lines.join("\n");
}

/**
 * La vérification, avant de lancer un agent : null si la demande ne parle ni de publier ni d'une PR, si gh
 * est illisible ou si aucune PR ouverte ne correspond (le flux normal continue).
 */
export async function checkExistingPr(hub: Hub, input: { projectId: number; text: string; branches?: string[] }): Promise<PrCheckVerdict> {
  const intent = publishIntent(input.text);
  if (!intent.publish && !intent.mentionsPr) return { kind: "none" };
  // « Pars de main sur une nouvelle branche » : son choix, même si une PR ouverte ressemble à la demande.
  if (wantsFreshBranch(input.text)) return { kind: "none" };
  const p = hub.deps.store.dev.project(input.projectId);
  if (!p) return { kind: "none" };
  let prs: OpenPr[];
  try {
    prs = await listOpenPrs(p.path);
  } catch {
    return { kind: "none" };
  }
  const found = matchPrsBy(prs, input.text, { project: p.name, branches: input.branches });
  const hits = found.prs;
  if (!hits.length) return { kind: "none" };
  // Travailler sur la branche d'une PR exige qu'elle soit désignée (numéro, lien, branche, celle de la tâche) :
  // une PR ouverte du même dépôt dont le titre ressemble ne suffit pas.
  if (intent.fix && found.by === "words") return { kind: "none" };
  if (hits.length > 1) {
    const list = hits.slice(0, 4);
    return {
      kind: "ask",
      prs: list,
      question: `Plusieurs PR ouvertes peuvent correspondre sur ${p.name} : ${list.map((x) => `#${x.number} « ${x.title} » (${x.branch})`).join(", ")}. Laquelle ?`,
      options: list.map((x) => `PR #${x.number}`),
    };
  }
  const pr = hits[0];
  // Une correction en plus de la publication : le travail continue sur la branche de la PR.
  if (intent.fix) return { kind: "fix", pr };
  try {
    const st = await readPr(p.path, pr.url, null);
    return { kind: "answer", pr, status: st, text: prReport(pr, st) };
  } catch (err) {
    const msg = err instanceof Error ? (err as { stderr?: string }).stderr?.trim() || err.message : String(err);
    return { kind: "answer", pr, status: null, text: prReport(pr, null, msg.split("\n")[0].slice(0, 160)) };
  }
}
