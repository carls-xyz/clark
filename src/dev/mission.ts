import type { Hub } from "../core/hub.ts";
import type { DevTask } from "./store.ts";
import { prHeadline, type PrStatus } from "./pr.ts";
import { previewChecksOf } from "./preview-check.ts";
import { hasChecks } from "./checks.ts";
import { previewBlocker, previewExpected, readPreview } from "./preview.ts";
import { prHold } from "./pr-hold.ts";
import { LEGACY_OWNER } from "../core/owner.ts";

/**
 * Une mission de code vue de l'extérieur : où elle en est, ce qui est réellement vérifié, et si l'utilisateur
 * doit intervenir. Tout part des résultats enregistrés (diff, tests lancés par Clark, état de la PR lu sur
 * GitHub, contrôles de l'aperçu faits dans le navigateur), jamais de ce que l'agent affirme.
 *
 * Aussi : avant de lancer un agent, retrouver la tâche qui porte déjà cette mission, et choisir entre une
 * lecture directe (statut, suivi), un agent (correction circonscrite) et le binôme (travail plus large,
 * quand les deux moteurs sont là).
 */

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Ce qu'attend l'agent bloqué, sans la formule « accord de l'utilisateur pour ». */
export const blockedNeed = (s: string) => s.replace(new RegExp(`^\\s*(?:l'|un |ton |son )?accord de (?:l'utilisateur|${LEGACY_OWNER})\\s*(?:pour|:)\\s*`, "i"), "").trim() || s.trim();

// ── Intention : demander où en est une mission, ou la faire changer ──

const STATUS =
  /(?:^|\b)(ou en (?:est|sont|es)|ou ca en est|(?:quel est )?(?:l'|le )?(?:etat|statut|avancement)|ca avance|ca donne quoi|c'est (?:fini|termine|pret|bon)\s*\?|t'en es ou|tu en es ou|(?:fais|fait)(?:-moi)? le point|point sur|bilan|resume(?:-moi)?|suivi)(?=$|[^a-z0-9])/;
const CHANGE =
  /\b(corrige[rsz]?|repare[rsz]?|ajoute[rsz]?|modifie[rsz]?|change[rsz]?|retouche[rsz]?|remplace[rsz]?|supprime[rsz]?|retire[rsz]?|enleve[rsz]?|renomme[rsz]?|ameliore[rsz]?|implemente[rsz]?|refai[st]|refaire|resou[st]|resoudre|fix(?:e|er)?|cree[rsz]?|ecri[st]|ecrire|developpe[rsz]?|construi[st]|integre[rsz]?|migre[rsz]?|optimise[rsz]?)\b/;

/** Une demande de statut ou de suivi, sans changement demandé : une lecture suffit, pas d'agent. */
export function isStatusRequest(text: string): boolean {
  const n = norm(text).replace(/`[^`]*`/g, " ").replace(/\S*\/\S*/g, " ");
  return STATUS.test(n) && !CHANGE.test(n);
}

/** Les numéros de tâche cités (« la tâche #28 », « tâche dev 12 »). */
export function citedTasks(text: string): number[] {
  return [...text.matchAll(/\bt[aâ]che\s*(?:dev\s*)?(?:n°\s*)?#?\s*(\d+)/gi)].map((m) => Number(m[1]));
}

// ── Retrouver la tâche qui porte déjà la mission ──

const VAGUE = new Set(
  "tache taches dev code projet depot travail mission fais faire peux pourrais merci stp svp dans pour avec sans mon mes ton tes son ses les des une sur que qui quoi est sont fait cette celle celui tout tous toute toutes bien aussi encore apres avant puis alors nous vous moi toi rien page pages fichier fichiers ".split(
    " ",
  ),
);
const words = (s: string) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !VAGUE.has(w)));

/** Les tâches encore vivantes d'un projet (ni acceptées, ni jetées), la plus récente d'abord. */
export function liveTasks(hub: Hub, projectId: number): DevTask[] {
  return hub.deps.store.db.prepare("SELECT * FROM dev_tasks WHERE project_id = ? AND status NOT IN ('accepted', 'discarded') ORDER BY id DESC LIMIT 60").all(projectId) as DevTask[];
}

/**
 * Les tâches vivantes qui peuvent porter cette mission : celles citées (#28), sinon celles dont la consigne
 * partage l'essentiel des mots de la demande (au moins trois). Plusieurs à égalité : toutes, pour que Clark
 * demande laquelle reprendre au lieu de prendre la première.
 */
export function missionCandidates(hub: Hub, projectId: number, text: string, opts: { project?: string; min?: number } = {}): DevTask[] {
  // Au moins trois mots en commun pour reprendre une tâche ; une simple lecture (statut) se contente de deux.
  const min = opts.min ?? 3;
  const live = liveTasks(hub, projectId);
  const cited = citedTasks(text);
  if (cited.length) {
    const hits = cited.map((id) => live.find((t) => t.id === id) ?? hub.deps.store.dev.get(id)).filter((t): t is DevTask => Boolean(t));
    return [...new Map(hits.map((t) => [t.id, t])).values()];
  }
  const asked = words(text);
  for (const w of words(opts.project ?? "")) asked.delete(w);
  if (asked.size < min) return [];
  const scored: { t: DevTask; score: number }[] = [];
  for (const t of live) {
    const have = words(`${t.title} ${t.instruction}`);
    const score = [...asked].filter((w) => have.has(w)).length;
    // Assez de mots en commun, rapportés à la demande ou à la consigne de la tâche (une demande plus détaillée
    // que la consigne d'origine reste la même mission).
    const close = score >= Math.ceil(asked.size * (2 / 3)) || (have.size > 0 && score >= Math.ceil(Math.min(have.size, 8) * 0.75));
    if (score >= min && close) scored.push({ t, score });
  }
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.t);
}

/** La seule tâche qui porte la mission, ou null (aucune, ou plusieurs à égalité : à demander). */
export function findMissionTask(hub: Hub, projectId: number, text: string, opts: { project?: string } = {}): DevTask | null {
  const c = missionCandidates(hub, projectId, text, opts);
  return c.length === 1 ? c[0] : null;
}

/** Une ligne par tâche : numéro, titre, verdict — pour demander laquelle, ou faire le tour. */
export const missionLine = (hub: Hub, t: DevTask) => `#${t.id} « ${t.title} » (${missionState(hub, t).verdict})`;

/**
 * La réponse à une demande de statut, sans agent : la tâche visée ; plusieurs possibles, le point de chacune
 * et la question de laquelle ; aucune reconnue, le tour des tâches en cours du projet (jamais une au hasard).
 * null : aucune tâche vivante sur ce projet.
 */
export function statusReply(hub: Hub, projectId: number, text: string, opts: { project?: string } = {}): { text: string; ids: number[] } | null {
  const c = missionCandidates(hub, projectId, text, { ...opts, min: 2 });
  if (c.length === 1) return { text: missionReport(hub, c[0]), ids: [c[0].id] };
  if (c.length > 1) return { text: `Plusieurs tâches peuvent correspondre :\n${c.map((t) => `- ${missionLine(hub, t)} : ${missionState(hub, t).headline}`).join("\n")}\nDis-moi laquelle (son numéro) si tu veux le détail.`, ids: c.map((t) => t.id) };
  const live = liveTasks(hub, projectId);
  if (!live.length) return null;
  if (live.length === 1) return { text: missionReport(hub, live[0]), ids: [live[0].id] };
  const shown = live.slice(0, 5);
  return { text: `Je ne sais pas de quelle tâche tu parles. Celles en cours sur ${opts.project ?? "ce projet"} :\n${shown.map((t) => `- ${missionLine(hub, t)}`).join("\n")}\nDis-moi laquelle (son numéro).`, ids: shown.map((t) => t.id) };
}

// ── Lecture directe, agent ou binôme ──

export type MissionRoute = "lecture" | "agent" | "binome";

/**
 * Le bon outil pour la demande : une lecture pour le statut ou le suivi ; un agent pour une correction
 * circonscrite ; le binôme pour un travail plus large, seulement si Claude et Codex sont connectés.
 * Dit explicitement (« en binôme », « un seul agent ») : c'est respecté.
 */
export function missionRoute(text: string, opts: { bothEngines: boolean }): MissionRoute {
  const n = norm(text);
  if (isStatusRequest(text)) return "lecture";
  if (/\b(un seul agent|seul agent|sans binome|pas de binome)\b/.test(n)) return "agent";
  if (/\b(en binome|a deux moteurs|les deux moteurs|claude et codex|codex et claude)\b/.test(n)) return opts.bothEngines ? "binome" : "agent";
  if (!opts.bothEngines) return "agent";
  // L'ampleur se dit (refonte, nouvelle fonctionnalité, migration…) ; la longueur seule ne suffit pas : une
  // consigne détaillée ou une liste de petites corrections reste un travail pour un agent.
  const broad = /\b(refonte|refondre|nouvelle fonctionnalite|nouveau module|architecture|de zero|from scratch|plusieurs pages|tout le site|toute l'appli|migration)\b/.test(n);
  if (broad) return "binome";
  const wordCount = n.split(/\s+/).filter(Boolean).length;
  const parts = text.split("\n").filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l));
  const partWords = parts.map((l) => l.trim().split(/\s+/).length - 1);
  const substantial = parts.length >= 5 && partWords.reduce((a, b) => a + b, 0) / parts.length >= 12;
  return wordCount >= 150 && substantial ? "binome" : "agent";
}

// ── L'état de la mission, depuis les résultats enregistrés ──

export type MissionVerdict = "en cours" | "terminé" | "bloqué" | "à vérifier" | "arrêté" | "accepté" | "jeté";

export type MissionState = {
  verdict: MissionVerdict;
  /** Une ligne : ce qui a changé et où en est la vérification. */
  headline: string;
  /** Vérifié par Clark : fichiers, tests, PR, contrôles de l'aperçu. */
  done: string[];
  /** Pas encore vérifié, ou vérifié en échec. */
  todo: string[];
  /** Bloqué : la cause, ce qui débloque, et ce qui restait à faire. */
  blocked: { cause: string; need: string; remaining: string[] } | null;
  /** L'action attendue de l'utilisateur, ou null si rien ne l'attend. */
  expected: string | null;
  /** Prêt à relire : livré, contrôles de la version proposée, décision et action principale (null sinon). */
  review: MissionReview | null;
};

/** Un contrôle de la version proposée : tests, CI, aperçu local, aperçu en ligne vérifié par Clark. */
export type ReviewCheck = { key: "tests" | "ci" | "apercu" | "en-ligne"; label: string; state: "ok" | "bad" | "wait" | "todo"; text: string; url: string | null };
/** Un lien de la carte : vers la fiche (« #dev/12/diff ») ou vers l'extérieur (la PR, l'aperçu). */
export type ReviewLink = { label: string; href: string; external: boolean };
export type MissionReview = {
  /** Ce qui a été livré, en une ou deux phrases. */
  delivered: string;
  /** La version proposée : « tour 3 », ou le commit de la PR. */
  version: string;
  /** Les contrôles de CETTE version. */
  checks: ReviewCheck[];
  /** Les contrôles d'une version précédente : ils ne comptent pas pour celle-ci. */
  stale: string[];
  /** Ce qui reste à vérifier sur cette version. */
  left: string[];
  /** Ce qui attend la décision de l'utilisateur. */
  decision: string;
  /** L'action principale ; « preview » : lancer l'aperçu de cette version (pas encore démarré). */
  primary: ReviewLink & { action?: "preview" };
  /** Les autres liens : diff, PR, tests, Carnet, journal. */
  links: ReviewLink[];
  /** « Laisse-la ouverte pour ma relecture » : la phrase retenue, ou null. */
  hold: string | null;
};

type Tests = { ok?: boolean; running?: boolean; timedOut?: boolean; code?: number | null; at?: string | number; round?: number | null };
type BlockCtx = { cause: string; need: string; remaining: string[]; checkpoint: string | null; at: string; repeats: number };

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const parse = <T>(s: string | null | undefined): T | null => {
  if (!s) return null;
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
};

/** Ce qui restait à faire selon l'agent : les lignes « reste à… », « à faire », « TODO » de son compte rendu. */
export function remainingOf(text: string | null | undefined): string[] {
  const out: string[] = [];
  let inList = false;
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line) {
      inList = false;
      continue;
    }
    if (/^#*\s*(?:(?:il\s+)?(?:reste|restant)\b.*:|(?:reste à faire|à faire|a faire|todo|prochaines? étapes?)\s*:?)\s*$/i.test(line) && line.length < 60) {
      inList = true;
      continue;
    }
    const item = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "");
    if (inList && item !== line) out.push(item);
    else if (/^(?:[-*•]\s+)?(?:reste à|il reste à|à faire\s*:|todo\s*:)/i.test(line)) out.push(item.replace(/^(?:il )?reste à\s*/i, "").replace(/^(?:à faire|todo)\s*:\s*/i, ""));
  }
  return [...new Set(out.map((x) => x.replace(/\s+/g, " ").slice(0, 200)))].slice(0, 8);
}

/** Le contexte d'un blocage, gardé avec la tâche pour la reprise (même après un redémarrage). */
export function blockContext(t: DevTask, cause: string, summary: string | null, checkpoint: string | null): BlockCtx {
  const prev = parse<BlockCtx>(t.block_ctx);
  const same = prev && norm(prev.cause).slice(0, 80) === norm(cause).slice(0, 80);
  return { cause, need: blockedNeed(cause), remaining: remainingOf(summary), checkpoint, at: new Date().toISOString(), repeats: same ? prev.repeats + 1 : 0 };
}

export const readBlockContext = (t: Pick<DevTask, "block_ctx">) => parse<BlockCtx>(t.block_ctx);

/** L'état d'une tâche : verdict, ce qui est vérifié, ce qui reste, et ce qu'on attend de l'utilisateur. */
export function missionState(hub: Hub, t: DevTask): MissionState {
  const p = hub.deps.store.dev.project(t.project_id);
  const diff = parse<{ files: unknown[]; added: number; removed: number }>(t.diff_stat);
  const tests = parse<Tests>(t.tests);
  // Une tâche de suivi (pr_of « task:11 » ou « group:3 ») travaille sur la PR d'une autre : son état est lu
  // et gardé sur celle-là, pas sur le suivi.
  const prOwner = t.pr_of?.match(/^(task|group):(\d+)$/);
  const prStatus = prOwner ? (prOwner[1] === "task" ? hub.deps.store.dev.get(Number(prOwner[2]))?.pr_status : hub.deps.store.dev.group(Number(prOwner[2]))?.pr_status) : t.pr_status;
  const pr = t.pr_url ? parse<PrStatus>(prStatus) : null;
  const preview = previewChecksOf(hub.deps.store.db, t.id).at(-1) ?? null;
  const done: string[] = [];
  const todo: string[] = [];

  const files = diff?.files.length ?? 0;
  const changed = files ? `${plural(files, "fichier modifié", "fichiers modifiés")} (+${diff!.added} −${diff!.removed})` : "aucun fichier modifié";
  if (files) done.push(changed);
  else if (t.status === "review") todo.push("aucun fichier modifié (le travail est-il fait ?)");

  const staleTests = Boolean(tests && !tests.running && t.status === "review" && typeof tests.round === "number" && tests.round !== t.rounds);
  if (tests?.running) todo.push("tests en cours");
  else if (staleTests) todo.push(`tests faits sur une version précédente (tour ${tests!.round}) : pas encore relancés sur celle-ci`);
  else if (tests) (tests.ok ? done : todo).push(tests.ok ? "tests réussis" : `tests en échec${tests.timedOut ? " (trop longs, arrêtés)" : tests.code != null ? ` (code ${tests.code})` : ""}`);
  else if (hasChecks(p) && files) todo.push("tests pas encore lancés");
  else if (!hasChecks(p) && files) todo.push("pas de commande de test pour ce projet : rien n'a été testé");

  // L'aperçu local de cette version (src/dev/preview.ts) : sans lui, pas d'acceptation.
  if (p && t.status === "review" && files) {
    const why = previewBlocker(p, t);
    if (why) todo.push(why);
    else if (t.preview) done.push("aperçu démarré sur cette version");
  }

  if (t.pr_url) {
    if (pr) {
      const h = prHeadline(pr, t.pr_url);
      (h.tone === "ok" || h.tone === "done" ? done : todo).push(`PR : ${h.text}`);
    } else todo.push("PR ouverte, état pas encore lu");
  }

  if (preview) {
    const by = (s: string) => preview.checks.filter((c) => c.state === s);
    const passed = by("passed");
    const anomalies = by("anomaly");
    const unverifiable = by("unverifiable");
    const left = by("todo");
    if (passed.length) done.push(`aperçu : ${plural(passed.length, "contrôle passé", "contrôles passés")}`);
    if (anomalies.length) todo.push(`aperçu : ${plural(anomalies.length, "anomalie", "anomalies")} (${anomalies.map((c) => c.label).join(", ")})`);
    if (unverifiable.length) todo.push(`aperçu : invérifiable — ${unverifiable.map((c) => c.label).join(", ")}`);
    if (left.length && preview.status !== "blocked") todo.push(`aperçu : ${plural(left.length, "contrôle restant", "contrôles restants")}`);
  }

  const ctx = readBlockContext(t);
  const previewBlocked = preview?.status === "blocked";
  const blocked =
    t.status === "failed" && t.blocked_on
      ? { cause: t.blocked_on, need: ctx?.need ?? blockedNeed(t.blocked_on), remaining: ctx?.remaining ?? [] }
      : previewBlocked
        ? { cause: preview!.reason ?? "l'aperçu n'est pas accessible", need: preview!.unblock ?? "rends l'aperçu accessible", remaining: preview!.checks.filter((c) => c.state === "todo").map((c) => c.label) }
        : null;

  let verdict: MissionVerdict;
  if (t.status === "accepted") verdict = "accepté";
  else if (t.status === "discarded") verdict = "jeté";
  else if (["waiting", "preparing", "working"].includes(t.status)) verdict = "en cours";
  else if (blocked) verdict = "bloqué";
  else if (t.status === "failed") verdict = "arrêté";
  else verdict = todo.length ? "à vérifier" : "terminé";

  const expected =
    verdict === "en cours"
      ? null
      : verdict === "bloqué"
        ? `${blocked!.need.replace(/[.\s]+$/, "")}${/reprends/i.test(blocked!.need) ? "" : ", puis écris « reprends » dans le fil"}.`
        : verdict === "arrêté"
          ? "Écris « reprends » dans le fil pour qu'il termine, ou jette la tâche."
          : verdict === "à vérifier"
            ? `Regarde d'abord : ${todo[0]}. Ensuite, relis le diff et accepte, ou demande une retouche.`
            : verdict === "terminé"
              ? t.pr_url
                ? "Relis la PR et fusionne-la quand elle te va."
                : "Relis le diff et accepte, ou demande une retouche."
              : null;

  const where =
    verdict === "en cours"
      ? "en cours"
      : verdict === "bloqué"
        ? `bloqué : ${blocked!.cause}`
        : verdict === "à vérifier"
          ? `reste à vérifier : ${todo.join(" ; ")}`
          : verdict === "terminé"
            ? done.length > 1
              ? `vérifié : ${done.slice(1).join(" ; ")}`
              : "rien d'autre à vérifier"
            : verdict;
  const cap = (x: string | null) => (x ? `${x[0].toUpperCase()}${x.slice(1)}` : x);
  const review = verdict === "terminé" || verdict === "à vérifier" || (verdict === "accepté" && pr?.state === "OPEN" && !t.pr_of) ? missionReview(hub, t, pr) : null;
  return { verdict, headline: `${cap(changed)} · ${where}`, done, todo, blocked, expected: cap(expected) ?? review?.decision ?? null, review };
}

/** Ce que l'agent a livré, en une ou deux phrases de son compte rendu (sans mise en forme ni « BILAN »). */
export function deliveredOf(summary: string | null | undefined, fallback: string): string {
  const text = (summary ?? "")
    .replace(/\n?\s*BILAN\s*:.*$/is, "")
    .split("\n")
    .map((l) => l.replace(/^[#>*\-•\s]+/, "").replace(/[*_`]/g, "").trim())
    .filter((l) => l && !/^(?:fait|termin[ée]|r[ée]sum[ée]|ce que j'ai (?:fait|chang[ée])|changements?)\s*[.:!]?$/i.test(l))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return fallback;
  // Une phrase finit sur « . », « ! » ou « ? » suivi d'un espace et d'une majuscule : pas sur style.css ni 7.1.
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-ZÀ-ÖØ-Þ«"(])/);
  let out = sentences[0].trim();
  if (sentences[1] && out.length + sentences[1].length < 240) out = `${out} ${sentences[1].trim()}`;
  return out.length > 280 ? `${out.slice(0, 279)}…` : out;
}

const sha7 = (s: string | null | undefined) => (s ? s.slice(0, 7) : "?");
const DEPLOY = /vercel|netlify|preview|deploy|pages/i;

/**
 * Le retour sur une tâche prête à relire : ce qui a été livré, les contrôles de la version proposée (et
 * ceux d'une version précédente, qui ne comptent plus), ce qui reste à vérifier, et l'action principale.
 * Version proposée : avant d'accepter, le dernier tour de la copie ; après, le dernier commit de la PR.
 */
export function missionReview(hub: Hub, t: DevTask, pr: PrStatus | null): MissionReview {
  const p = hub.deps.store.dev.project(t.project_id);
  const diff = parse<{ files: unknown[]; added: number; removed: number }>(t.diff_stat);
  const tests = parse<Tests>(t.tests);
  const rec = readPreview(t);
  const accepted = t.status === "accepted";
  const head = pr?.head ?? null;
  const prNumber = pr?.number ?? (Number(t.pr_url?.match(/\/pull\/(\d+)/)?.[1]) || null);
  const checks: ReviewCheck[] = [];
  const stale: string[] = [];
  const add = (c: Omit<ReviewCheck, "url"> & { url?: string | null }) => checks.push({ url: null, ...c });
  // Acceptée : la PR a-t-elle encore le commit de Clark, ou une correction a-t-elle été poussée depuis ?
  const sameAsLocal = accepted ? Boolean(head && t.commit && head === t.commit) : true;
  const version = accepted
    ? `commit ${sha7(head)} de la PR${prNumber ? ` #${prNumber}` : ""}${t.commit && head && head !== t.commit ? ` (une correction a été poussée après ton commit ${sha7(t.commit)})` : ""}`
    : `tour ${t.rounds}${t.rounds > 1 ? ` (après ${t.rounds - 1} tour${t.rounds > 2 ? "s" : ""} précédent${t.rounds > 2 ? "s" : ""})` : ""}`;

  // Tests du projet, lancés par Clark sur une version précise.
  if (!hasChecks(p)) add({ key: "tests", label: "Tests", state: "todo", text: "pas de commande de test pour ce projet : rien n'a été testé" });
  else if (tests?.running) add({ key: "tests", label: "Tests", state: "wait", text: "en cours sur cette version" });
  else if (tests && (typeof tests.round !== "number" || tests.round === t.rounds) && sameAsLocal)
    add({ key: "tests", label: "Tests", state: tests.ok ? "ok" : "bad", text: tests.ok ? "réussis sur cette version" : `en échec${tests.timedOut ? " (trop longs, arrêtés)" : tests.code != null ? ` (code ${tests.code})` : ""}` });
  else {
    if (tests) stale.push(`Tests ${tests.ok ? "réussis" : "en échec"} sur ${accepted && !sameAsLocal ? `ton commit ${sha7(t.commit)}` : `le tour ${tests.round}`}`);
    add({ key: "tests", label: "Tests", state: "todo", text: accepted ? (pr?.checks.length ? "pas relancés par Clark sur ce commit : la CI fait foi" : "pas relancés sur ce commit") : tests ? "pas encore relancés sur cette version" : "pas encore lancés (Accepter les lance d'abord)" });
  }

  // CI de la PR : elle porte sur le dernier commit poussé. Une tâche pas encore acceptée a une version que la
  // PR n'a pas : sa CI est celle de la version d'avant.
  if (pr && t.pr_url) {
    const fail = pr.checks.filter((c) => c.state === "failure");
    const pend = pr.checks.filter((c) => c.state === "pending");
    if (!accepted) {
      if (pr.checks.length) stale.push(`CI de la PR (commit ${sha7(head)}) : porte sur la version déjà poussée`);
    } else if (!pr.checks.length) add({ key: "ci", label: "CI", state: "todo", text: "pas de CI sur ce dépôt" });
    else if (fail.length) add({ key: "ci", label: "CI", state: "bad", text: `en échec : ${fail.map((c) => c.name).join(", ")}`, url: fail[0].url ?? t.pr_url });
    else if (pend.length) add({ key: "ci", label: "CI", state: "wait", text: `en cours (${pend.length})`, url: pend[0].url ?? t.pr_url });
    else add({ key: "ci", label: "CI", state: "ok", text: `verte sur ce commit (${pr.checks.length})`, url: `${t.pr_url}/checks` });
  }

  // Aperçu local (avant d'accepter) : démarré sur ce tour, sinon à démarrer.
  let previewUrl: string | null = null;
  if (p && previewExpected(p)) {
    if (rec?.ready_round === t.rounds && sameAsLocal) {
      if (!accepted) previewUrl = rec.url;
      add({ key: "apercu", label: "Aperçu", state: "ok", text: accepted ? "vu démarrer sur cette version avant d'accepter" : "démarré sur cette version", url: accepted ? null : rec.url });
    } else {
      if (rec?.ready_round) stale.push(`Aperçu démarré au tour ${rec.ready_round}`);
      if (!accepted) add({ key: "apercu", label: "Aperçu", state: rec?.round === t.rounds && rec.status === "failed" ? "bad" : rec?.status === "starting" ? "wait" : "todo", text: rec?.round === t.rounds && rec.status === "failed" ? `n'a pas démarré${rec.error ? ` (${rec.error})` : ""}` : rec?.status === "starting" ? "en démarrage" : "pas encore démarré sur cette version" });
    }
  }

  // Aperçu en ligne vérifié par Clark (src/dev/preview-check.ts) : il porte sur le commit déployé.
  const web = previewChecksOf(hub.deps.store.db, t.id);
  const current = web.filter((c) => (accepted ? (c.head ? c.head === head : c.round === t.rounds && sameAsLocal) : !t.pr_url && c.round === t.rounds));
  for (const c of web.filter((x) => !current.includes(x))) stale.push(`Aperçu en ligne vérifié ${c.head ? `sur le commit ${sha7(c.head)}` : c.round ? `au tour ${c.round}` : "sur une version précédente"} (${c.checks.filter((x) => x.state === "passed").length}/${c.checks.length} contrôles passés)`);
  const last = current.at(-1);
  if (last) {
    const passed = last.checks.filter((c) => c.state === "passed").length;
    const bad = last.checks.filter((c) => c.state === "anomaly" || c.state === "unverifiable");
    add({
      key: "en-ligne",
      label: "Aperçu en ligne",
      state: last.status === "blocked" ? "bad" : last.status === "running" ? "wait" : bad.length ? "bad" : passed === last.checks.length ? "ok" : "todo",
      text: last.status === "blocked" ? `bloqué : ${last.reason ?? "pas accessible"}` : last.status === "running" ? "Clark le vérifie" : `${passed}/${last.checks.length} contrôles passés${bad.length ? ` ; à regarder : ${bad.map((c) => c.label).join(", ")}` : ""}`,
      url: last.url,
    });
    previewUrl ??= last.url;
  }
  // L'aperçu déployé de la PR (Vercel, Netlify…), s'il y en a un parmi ses contrôles.
  const deploy = accepted ? pr?.checks.find((c) => DEPLOY.test(c.name) && c.url) : undefined;
  if (accepted && !last && deploy) add({ key: "en-ligne", label: "Aperçu en ligne", state: deploy.state === "success" ? "todo" : deploy.state === "failure" ? "bad" : "wait", text: deploy.state === "success" ? "déployé, pas encore regardé" : deploy.state === "failure" ? "le déploiement a échoué" : "déploiement en cours", url: deploy.url });
  previewUrl ??= deploy?.url ?? null;

  const left = checks.filter((c) => c.state !== "ok").map((c) => `${c.label.toLowerCase()} : ${c.text}`);
  const hold = t.pr_url && !t.pr_of ? prHold(hub, { kind: "task", id: t.id }) : null;
  const files = diff?.files.length ?? 0;
  const delivered = deliveredOf(t.summary, files ? `${plural(files, "fichier modifié", "fichiers modifiés")} (+${diff!.added} −${diff!.removed}).` : "Aucun fichier modifié.");

  // Liens : le diff (fiche avant d'accepter, PR après), la PR, les tests, le Carnet, le journal.
  const diffLink: ReviewLink = accepted && t.pr_url ? { label: "Relire le diff", href: `${t.pr_url}/files`, external: true } : { label: "Relire le diff", href: `#dev/${t.id}/diff`, external: false };
  const testsLink: ReviewLink = { label: "Voir les tests", href: `#dev/${t.id}/tests`, external: false };
  const links: ReviewLink[] = [diffLink];
  if (t.pr_url) links.push({ label: prNumber ? `PR #${prNumber}` : "PR", href: t.pr_url, external: true });
  if (tests && !accepted) links.push(testsLink);
  if (t.duo) links.push({ label: "Carnet", href: `#dev/${t.id}/carnet`, external: false });
  links.push({ label: "Journal", href: `#dev/${t.id}/journal`, external: false });

  // L'action principale : ce qui débloque d'abord, sinon ce qui reste à voir, sinon la décision.
  const by = (k: ReviewCheck["key"]) => checks.find((c) => c.key === k);
  const testsC = by("tests");
  const ciC = by("ci");
  const apercuC = by("apercu");
  const webC = by("en-ligne");
  let primary: MissionReview["primary"];
  let decision: string;
  if (!accepted) {
    if (testsC?.state === "bad") {
      primary = testsLink;
      decision = "Les tests échouent sur cette version : regarde-les, puis demande une retouche.";
    } else if (apercuC && apercuC.state !== "ok") {
      primary = previewUrl ? { label: "Voir l'aperçu", href: previewUrl, external: true } : { label: "Voir l'aperçu", href: `#dev/${t.id}`, external: false, action: "preview" };
      decision = `Regarde l'aperçu de cette version (${apercuC.text}), puis relis le diff et accepte, ou demande une retouche.`;
    } else if (apercuC && previewUrl) {
      primary = { label: "Voir l'aperçu", href: previewUrl, external: true };
      decision = "Regarde l'aperçu et relis le diff, puis accepte cette version ou demande une retouche.";
    } else {
      primary = diffLink;
      decision = `Relis le diff, puis accepte cette version${t.pr_of || (t.pr_url && t.existing_branch) ? " (elle partira sur la PR)" : ""} ou demande une retouche.`;
    }
    if (!links.includes(diffLink)) links.unshift(diffLink);
  } else {
    const merge = hold ? "Tu as demandé de la laisser ouverte : c'est toi qui la fusionnes." : "";
    if (ciC?.state === "bad") {
      primary = { label: "Voir la CI", href: ciC.url ?? t.pr_url!, external: true };
      decision = `La CI échoue sur ce commit${autoRepairNote(hub, t)}. ${merge}`.trim();
    } else if (webC && webC.state !== "ok" && previewUrl) {
      primary = { label: "Voir l'aperçu", href: previewUrl, external: true };
      decision = `Regarde l'aperçu en ligne de ce commit, puis relis le diff de la PR. ${merge || "Fusionne-la quand elle te va."}`.trim();
    } else {
      primary = diffLink;
      decision = `Relis le diff de la PR${ciC?.state === "wait" ? " (la CI tourne encore)" : ""}, puis fusionne-la quand elle te va${hold ? " : Clark ne la fusionnera pas" : ""}.`;
    }
  }
  return { delivered, version, checks, stale, left, decision, primary, links: links.filter((l) => l.href !== primary.href), hold };
}

const autoRepairNote = (hub: Hub, t: DevTask) => (hub.deps.store.dev.followUps(`task:${t.id}`).some((f) => ["waiting", "preparing", "working", "review"].includes(f.status)) ? " : une correction est en cours" : "");

/** Le bilan en texte, pour une lecture directe (statut demandé) ou la fin d'un tour. */
export function missionReport(hub: Hub, t: DevTask): string {
  const s = missionState(hub, t);
  const p = hub.deps.store.dev.project(t.project_id);
  const lines = [`Tâche dev #${t.id} (${p?.name ?? "?"}) : « ${t.title} » — ${s.verdict}.`];
  if (s.done.length) lines.push(`Vérifié : ${s.done.join(" ; ")}.`);
  if (s.blocked) {
    lines.push(`Bloqué : ${s.blocked.cause}.`);
    if (s.blocked.remaining.length) lines.push(`Il restait : ${s.blocked.remaining.join(" ; ")}.`);
  }
  if (s.todo.length) lines.push(`Reste à vérifier : ${s.todo.join(" ; ")}.`);
  if (t.pr_url) lines.push(`PR : ${t.pr_url}`);
  lines.push(s.expected ? `À toi : ${s.expected}` : "Rien ne t'attend : il travaille.");
  return lines.join("\n");
}
