import { openPreviewFor, previewExpected, previewPublicUrl } from "./preview.ts";
import type { EngineName } from "../config.ts";
import { projectRule } from "./wrong-project.ts";
import { addThread } from "./thread.ts";
import type { Hub } from "../core/hub.ts";
import { OWNER_CHAT } from "../core/hub.ts";
import type { Access } from "../policy/permissions.ts";
import { ENGINE_NAME, otherEngine } from "./binome.ts";
import { devChat, type DevTask } from "./store.ts";

/**
 * Binôme en relais : Claude et Codex sont co-auteurs d'une même tâche, dans une seule copie du projet.
 *
 * 1. Plan à deux : chacun propose son plan sans voir l'autre (lecture seule), puis le premier écrit un
 *    plan commun à partir des deux, que le second valide ou conteste. Un choix de produit encore ouvert
 *    devient une question à l'utilisateur, avant d'écrire du code.
 * 2. Code en relais : un seul agent écrit à la fois. Le premier fait sa partie ; le second reprend la
 *    copie telle quelle, fait la sienne et améliore directement ce qui doit l'être chez l'autre.
 *    Chaque tour a son point de reprise (Tours) et laisse une entrée dans le carnet.
 * 3. Fin : le premier vérifie le travail intégré (diff et tests). À corriger : un dernier relais, et
 *    c'est tout. L'utilisateur reçoit un seul diff, les tests et le carnet (qui a fait quoi).
 *
 * Le carnet vit dans la tâche, pas dans la copie : il ne se retrouve pas dans le diff à accepter.
 */

export type DuoPhase = "plan" | "plan2" | "merge" | "validate" | "question" | "code" | "code2" | "verify" | "fix" | "done";
export type DuoEntry = { engine: EngineName; phase: DuoPhase; round: number; text: string; at: string };
export type Duo = {
  phase: DuoPhase;
  first: EngineName;
  plans: Partial<Record<EngineName, string>>;
  plan: string | null;
  question: string | null;
  answer: string | null;
  notebook: DuoEntry[];
  sessions: Partial<Record<EngineName, string>>;
};

export const DUO_PHASE_LABEL: Record<DuoPhase, string> = {
  plan: "chacun prépare son plan",
  plan2: "chacun prépare son plan",
  merge: "plan commun",
  validate: "validation du plan commun",
  question: "une question pour toi",
  code: "premier relais de code",
  code2: "second relais de code",
  verify: "vérification du travail intégré",
  fix: "dernier relais de correction",
  done: "terminé",
};

/** Qui joue à cette étape : le premier, ou l'autre. */
const PLAYER: Record<DuoPhase, "first" | "second"> = { plan: "first", plan2: "second", merge: "first", validate: "second", question: "first", code: "first", code2: "second", verify: "first", fix: "first", done: "first" };
/** Les étapes de réflexion lisent seulement ; celles de code écrivent dans la copie. */
const READ_ONLY = new Set<DuoPhase>(["plan", "plan2", "merge", "validate", "verify"]);

export const engineOf = (d: Duo, phase: DuoPhase): EngineName => (PLAYER[phase] === "first" ? d.first : otherEngine(d.first));

export function readDuo(t: Pick<DevTask, "duo">): Duo | null {
  if (!t.duo) return null;
  try {
    return JSON.parse(t.duo) as Duo;
  } catch {
    return null;
  }
}

export const newDuo = (first: EngineName = "claude"): Duo => ({ phase: "plan", first, plans: {}, plan: null, question: null, answer: null, notebook: [], sessions: {} });

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Une section « TITRE : … » d'une réponse, jusqu'à la prochaine section en majuscules (ou la fin). */
export function section(text: string, title: string): string | null {
  const re = new RegExp(`^\\s*${title}\\s*:?\\s*(.*)$`, "im");
  const m = text.match(re);
  if (!m || m.index === undefined) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^\s*(PLAN COMMUN|PART CLAUDE|PART CODEX|DÉSACCORDS|QUESTION POUR L'UTILISATEUR|CARNET|VERDICT|BILAN)\b/im);
  const body = `${m[1]}\n${next >= 0 ? rest.slice(0, next) : rest}`.trim();
  return body || null;
}

/** « aucune », « aucun », « - », « non » : pas de contenu. */
const none = (s: string | null) => !s || /^(aucune?|non|rien|-|—|néant)\.?$/i.test(s.trim());

// ── Consignes ─────────────────────────────────────────────────────────────────

const intro = (t: DevTask, project: string, me: EngineName) =>
  `Tu es ${ENGINE_NAME[me]}, en binôme avec ${ENGINE_NAME[otherEngine(me)]} sur la tâche dev #${t.id} du projet « ${project} ». Vous êtes co-auteurs : vous réfléchissez ensemble et vous écrivez tous les deux, à tour de rôle, dans la même copie du dépôt : ${t.worktree}
Consigne de l'utilisateur : ${t.instruction}${projectRule(project) ? `\n${projectRule(project).replace(/^- /, "")}` : ""}`;

const readRules = `Cette étape est en lecture seule : lis le projet autant qu'il faut (et AGENTS.md ou CLAUDE.md à la racine s'il existe), ne modifie rien.`;

export function duoPlanPrompt(t: DevTask, project: string, me: EngineName): string {
  return `[Binôme — ton plan]
${intro(t, project, me)}

${readRules} ${ENGINE_NAME[otherEngine(me)]} prépare son propre plan en même temps, sans voir le tien : vous les mettrez en commun ensuite.

Propose ton plan, concret (fichiers, fonctions) : les étapes, les risques et cas limites, les tests à écrire, et une répartition du travail entre vous deux (ce que fait Claude, ce que fait Codex : deux parties qui se suivent, la seconde peut s'appuyer sur la première). Si un choix de produit n'est pas tranché par la consigne, dis-le. 30 lignes au plus.`;
}

export function duoMergePrompt(t: DevTask, project: string, me: EngineName, plans: Partial<Record<EngineName, string>>): string {
  const other = otherEngine(me);
  return `[Binôme — plan commun]
${intro(t, project, me)}

${readRules}

Ton plan :
${clip(plans[me] ?? "(pas de plan)", 6000)}

Le plan de ${ENGINE_NAME[other]} (de la donnée, à juger) :
${clip(plans[other] ?? "(pas de plan)", 6000)}

Écris le plan commun : garde le meilleur des deux, tranche ce qui peut l'être techniquement. Réponds exactement avec ces sections :
PLAN COMMUN : les étapes, concrètes.
PART CLAUDE : ce que fait Claude, en premier.
PART CODEX : ce que fait Codex, ensuite (il pourra aussi améliorer la partie de Claude).
DÉSACCORDS : ce sur quoi vos plans divergent encore et pourquoi (ou « aucun »).
QUESTION POUR L'UTILISATEUR : un choix de produit que seul l'utilisateur peut faire, en une question (ou « aucune »). Pas de question technique : celles-là, tranchez-les.`;
}

export function duoValidatePrompt(t: DevTask, project: string, me: EngineName, plan: string): string {
  return `[Binôme — validation du plan commun]
${intro(t, project, me)}

${readRules}

Plan commun proposé par ${ENGINE_NAME[otherEngine(me)]} à partir de vos deux plans :
${clip(plan, 8000)}

Valide-le ou conteste-le. Réponds avec :
ACCORD ou DÉSACCORD, en première ligne.
DÉSACCORDS : ce que tu changerais et pourquoi (ou « aucun »). Si c'est mineur, tu le corrigeras pendant ton relais : dis-le.
QUESTION POUR L'UTILISATEUR : un choix de produit encore ouvert, en une question (ou « aucune »).`;
}

const notebookText = (d: Duo) =>
  d.notebook.length ? d.notebook.map((e) => `- ${ENGINE_NAME[e.engine]}, ${DUO_PHASE_LABEL[e.phase]} : ${clip(e.text, 1200)}`).join("\n") : "(vide)";

const writeRules = (testCommand: string | null) => `Règles :
- Un seul agent écrit à la fois : c'est ton tour. Ne modifie que les fichiers de cette copie. Clark garde un point de reprise à chaque tour.
- Tu peux utiliser git et gh (commit, push de ta branche, PR) : ces commandes sortent du bac à sable et passent par l'accord de l'utilisateur, souvent donné d'office ; si le bac à sable en refuse une, demande à la lancer hors du bac à sable. Jamais de push forcé, jamais de push sur la branche principale : la fusion passe par la PR.
- Tes commandes tournent dans un bac à sable, sans réseau : pas d'installation de dépendances.
- Vérifie ton travail : lance les tests${testCommand ? ` (« ${testCommand} »)` : " du projet s'il y en a"} et la vérification de types s'il y en a une.
- Démarrer un serveur, ouvrir le Terminal ou un navigateur, regarder le rendu : impossible depuis le bac à sable, et jamais un blocage. Fais le reste, et note dans le carnet ce qui reste à vérifier à la main (l'utilisateur a un aperçu dans Clark).
- Si seule la suite complète est inaccessible à cause du bac à sable, indique dans le carnet ce que tu as vérifié et ce qui reste à lancer. Clark exécute la commande de test configurée après les relais. Si ton travail est terminé, conclus « BILAN : réussi » ; un test réellement en échec doit rester signalé.
- Termine par une section « CARNET : » en quelques lignes : ce que tu as changé (fichiers), pourquoi, ce que tu as testé, ce qui reste à faire. Si tu as modifié le travail de l'autre, dis quoi et pourquoi.
- Dernière ligne exacte : « BILAN : réussi », « BILAN : échoué — la raison » ou « BILAN : bloqué — ce qu'il faut à l'utilisateur ».`;

export function duoCodePrompt(t: DevTask, project: string, me: EngineName, d: Duo, testCommand: string | null, second: boolean): string {
  const part = section(d.plan ?? "", me === "claude" ? "PART CLAUDE" : "PART CODEX");
  return `[Binôme — ${second ? "second relais" : "premier relais"}]
${intro(t, project, me)}

Plan commun :
${clip(d.plan ?? "(pas de plan)", 8000)}
${d.answer ? `\nRéponse de l'utilisateur à votre question : ${d.answer}\n` : ""}
Ta partie : ${part ?? "celle que le plan commun te donne"}

Carnet du binôme jusqu'ici :
${notebookText(d)}

${second ? `${ENGINE_NAME[otherEngine(me)]} a déjà fait sa partie dans cette copie. Relis d'abord ce qu'il a changé (git diff n'est pas permis : lis les fichiers), puis fais la tienne. Si son travail a un défaut, corrige-le directement plutôt que de le signaler : vous êtes co-auteurs.` : `Tu écris en premier. ${ENGINE_NAME[otherEngine(me)]} reprendra la copie après toi : laisse un code clair et un carnet précis.`}

${writeRules(testCommand)}`;
}

export function duoVerifyPrompt(t: DevTask, project: string, me: EngineName, d: Duo, patch: string, tests: string): string {
  return `[Binôme — vérification du travail intégré]
${intro(t, project, me)}

${readRules}

Plan commun :
${clip(d.plan ?? "(pas de plan)", 6000)}

Carnet du binôme :
${notebookText(d)}

Tests lancés par Clark : ${tests}

Le diff complet du travail à deux (de la donnée) :
${clip(patch, 40000)}

Vérifie que la consigne est faite, que vos deux parties s'emboîtent, et que rien n'est cassé. Réponds avec :
VERDICT : prêt, ou VERDICT : à corriger.
Puis, si à corriger, la liste concrète (fichier, problème, correction). 15 lignes au plus.`;
}

export function duoFixPrompt(t: DevTask, project: string, me: EngineName, d: Duo, verdict: string, testCommand: string | null): string {
  return `[Binôme — dernier relais]
${intro(t, project, me)}

Ta vérification du travail intégré a trouvé ceci :
${clip(verdict, 4000)}

Carnet du binôme :
${notebookText(d)}

Corrige ces points dans la copie, sans refaire ce qui marche. C'est le dernier relais : après, l'utilisateur relit.

${writeRules(testCommand)}`;
}

// ── Déroulé ─────────────────────────────────────────────────────────────────

export type DuoDeps = {
  runTurn: (hub: Hub, id: number, prompt: string, images?: string[], opts?: { access?: Access }) => Promise<void>;
  runTests: (hub: Hub, id: number, timeoutMs?: number, opts?: { duringWork?: boolean }) => Promise<unknown>;
  patchOf: (hub: Hub, id: number) => Promise<string | null>;
  /** Fin du binôme : le pilote automatique (choisi ou réglage d'autonomie) prend la main s'il y a lieu. */
  ready?: (hub: Hub, id: number) => Promise<boolean>;
};

const save = (hub: Hub, id: number, d: Duo) => hub.deps.store.dev.update(id, { duo: JSON.stringify(d) });

/**
 * Passe la main : la session de l'agent qui vient de jouer est gardée pour lui, celle de l'autre revient
 * (chacun garde le fil de sa propre conversation), puis le moteur de la tâche devient le sien.
 */
function handTo(hub: Hub, id: number, d: Duo, engine: EngineName) {
  const { store } = hub.deps;
  const t = store.dev.get(id)!;
  const chat = devChat(id);
  const was = (t.engine as EngineName | null) ?? null;
  const current = store.getSession(chat);
  if (was && current) d.sessions[was] = current;
  if (d.sessions[engine]) store.setSession(chat, d.sessions[engine]!);
  else store.clearSession(chat);
  store.dev.update(id, { engine, model: null, effort: null });
}

/** Lance l'étape du binôme : le bon agent, la bonne consigne, en lecture seule ou non. */
async function play(hub: Hub, id: number, d: Duo, phase: DuoPhase, deps: DuoDeps, extra: { patch?: string; tests?: string; verdict?: string } = {}) {
  const { store } = hub.deps;
  const t = store.dev.get(id)!;
  const p = store.dev.project(t.project_id)!;
  const me = engineOf(d, phase);
  d.phase = phase;
  handTo(hub, id, d, me);
  save(hub, id, d);
  const fresh = store.dev.get(id)!;
  const prompt =
    phase === "plan" || phase === "plan2"
      ? duoPlanPrompt(fresh, p.name, me)
      : phase === "merge"
        ? duoMergePrompt(fresh, p.name, me, d.plans)
        : phase === "validate"
          ? duoValidatePrompt(fresh, p.name, me, d.plan ?? "")
          : phase === "verify"
            ? duoVerifyPrompt(fresh, p.name, me, d, extra.patch ?? "", extra.tests ?? "pas lancés")
            : phase === "fix"
              ? duoFixPrompt(fresh, p.name, me, d, extra.verdict ?? "", p.test_command)
              : duoCodePrompt(fresh, p.name, me, d, p.test_command, phase === "code2");
  await deps.runTurn(hub, id, prompt, [], READ_ONLY.has(phase) ? { access: "read" } : {});
}

export function startDuo(hub: Hub, id: number, deps: DuoDeps) {
  const t = hub.deps.store.dev.get(id)!;
  const d = readDuo(t) ?? newDuo();
  return play(hub, id, d, "plan", deps);
}

const testsLine = (t: DevTask): string => {
  if (!t.tests) return "pas de commande de test pour ce projet";
  try {
    const r = JSON.parse(t.tests) as { ok?: boolean; output?: string; timedOut?: boolean };
    return r.ok ? "réussis" : `en échec${r.timedOut ? " (délai dépassé)" : ""} :\n${clip((r.output ?? "").slice(-2000), 2000)}`;
  } catch {
    return "illisibles";
  }
};

/** Après chaque tour d'un binôme : on note, puis on enchaîne l'étape suivante (ou on rend la main). */
export async function duoAfterTurn(hub: Hub, id: number, result: string, deps: DuoDeps): Promise<void> {
  const { store } = hub.deps;
  const t = store.dev.get(id)!;
  const d = readDuo(t);
  if (!d) return;
  const me = engineOf(d, d.phase);
  const note = (text: string) => d.notebook.push({ engine: me, phase: d.phase, round: t.rounds, text: text.trim(), at: new Date().toISOString() });
  switch (d.phase) {
    case "plan":
      d.plans[me] = result;
      return play(hub, id, d, "plan2", deps);
    case "plan2":
      d.plans[me] = result;
      return play(hub, id, d, "merge", deps);
    case "merge": {
      d.plan = section(result, "PLAN COMMUN") ? result.replace(/^[\s\S]*?(?=^\s*PLAN COMMUN)/im, "").trim() : result.trim();
      const q = section(result, "QUESTION POUR L'UTILISATEUR");
      d.question = none(q) ? null : q;
      note(`Plan commun écrit à partir des deux plans.${none(section(result, "DÉSACCORDS")) ? "" : ` Désaccords : ${section(result, "DÉSACCORDS")}`}`);
      return play(hub, id, d, "validate", deps);
    }
    case "validate": {
      const disagree = /^DÉSACCORD/i.test((result.trim().split("\n")[0] ?? "").replace(/^[*#\s]+/, ""));
      const objections = section(result, "DÉSACCORDS");
      note(disagree ? `Conteste le plan commun : ${objections ?? clip(result, 400)}` : `Valide le plan commun${none(objections) ? "." : `, avec des remarques : ${objections}`}`);
      const q = section(result, "QUESTION POUR L'UTILISATEUR");
      if (!none(q)) d.question = d.question ? `${d.question}\n${q}` : q;
      // Un vrai désaccord reste dans le plan : celui qui code ensuite le voit, et peut trancher dans son relais.
      if (disagree && objections) d.plan = `${d.plan}\n\nDÉSACCORDS (à trancher pendant les relais) : ${objections}`;
      if (d.question) {
        d.phase = "question";
        save(hub, id, d);
        store.dev.update(id, { status: "failed", blocked_on: `Question du binôme : ${d.question}`, error: "Le binôme attend ta réponse avant d'écrire du code." });
        await hub.post(OWNER_CHAT, `Binôme, tâche dev #${id} : avant de coder, une question pour toi — ${clip(d.question, 300)} Réponds dans la fiche (champ Retouche), ou « Autoriser et reprendre » pour les laisser choisir.`, "system", "dev");
        return;
      }
      return play(hub, id, d, "code", deps);
    }
    case "code":
      note(section(result, "CARNET") ?? clip(result, 800));
      return play(hub, id, d, "code2", deps);
    case "code2": {
      note(section(result, "CARNET") ?? clip(result, 800));
      await deps.runTests(hub, id, undefined, { duringWork: true });
      const patch = (await deps.patchOf(hub, id)) ?? "(diff indisponible)";
      return play(hub, id, d, "verify", deps, { patch, tests: testsLine(store.dev.get(id)!) });
    }
    case "verify": {
      const ready = /VERDICT\s*:\s*prêt/i.test(result);
      note(ready ? "Vérification du travail intégré : prêt." : `Vérification du travail intégré : à corriger. ${clip(result, 600)}`);
      if (!ready) return play(hub, id, d, "fix", deps, { verdict: result });
      return finish(hub, id, d, deps, false);
    }
    case "fix":
      note(section(result, "CARNET") ?? clip(result, 800));
      return finish(hub, id, d, deps, true);
    default:
      return;
  }
}

/** Fin du binôme : un seul diff à relire, avec les tests et les contributions de chacun. */
async function finish(hub: Hub, id: number, d: Duo, deps: DuoDeps, retest: boolean) {
  const { store } = hub.deps;
  // Les vérifications d'abord : « terminé » ne s'affiche qu'une fois la fiche à jour, en même temps que « à relire ».
  // Elles doivent porter sur cette version : le tour de vérification qui suit les relais compte pour un tour,
  // et des tests du tour d'avant ne valent pas pour le pilote automatique.
  const before = store.dev.get(id)!;
  let ran: { round?: number | null } | null = null;
  try {
    ran = before.tests ? (JSON.parse(before.tests) as { round?: number | null }) : null;
  } catch {}
  if (retest || ran?.round !== before.rounds) await deps.runTests(hub, id, undefined, { duringWork: true });
  // Puis l'aperçu, comme pour une tâche seule : le lien part avec la note, et l'acceptation le trouve prêt.
  const proj = store.dev.project(before.project_id);
  let changed = false;
  try {
    changed = Boolean((JSON.parse(before.diff_stat ?? "null") as { files?: unknown[] } | null)?.files?.length);
  } catch {}
  let look = "";
  if (changed && proj && previewExpected(proj)) {
    const r = await openPreviewFor(id);
    look = "error" in r ? ` Aperçu en échec : ${clip(r.error, 200)}` : (() => {
      const far = previewPublicUrl(r.url);
      return far ? ` Aperçu : ${far}` : " Aperçu prêt dans Dev.";
    })();
  }
  d.phase = "done";
  store.dev.update(id, { status: "review", duo: JSON.stringify(d) });
  const t = store.dev.get(id)!;
  addThread(hub, id, { who: "clark", kind: "synthese", text: duoSynthesis(t, d) });
  const p = store.dev.project(t.project_id)!;
  const by = (e: EngineName) => d.notebook.filter((n) => n.engine === e && (n.phase === "code" || n.phase === "code2" || n.phase === "fix")).length;
  await hub.post(
    OWNER_CHAT,
    `Binôme, tâche dev #${id} prête à relire (${p.name}) : « ${clip(t.title, 100)} ». Plan commun, puis ${by("claude")} relais de Claude et ${by("codex")} de Codex ; tests ${testsLine(t).startsWith("réussis") ? "réussis" : testsLine(t).startsWith("pas de") ? "non configurés" : "en échec"}. Le carnet dit qui a fait quoi.${look}`,
    "system",
    "dev",
  );
  await deps.ready?.(hub, id);
}

/** Sans réponse : l'utilisateur les laisse choisir (« Laisse-les choisir »). */
export const LET_THEM_CHOOSE = "Pas de préférence : choisissez ce qui sert le mieux la consigne, et notez votre choix dans le carnet.";

/** La synthèse du binôme pour le fil : ce qui a changé, ce qui a été testé, ce qui reste à décider. */
export function duoSynthesis(t: Pick<DevTask, "diff_stat" | "tests">, d: Duo): string {
  let changed = "rien dans la copie";
  try {
    const s = JSON.parse(t.diff_stat ?? "null") as { files: { path: string }[]; added: number; removed: number } | null;
    if (s?.files.length) changed = `${s.files.length} fichier${s.files.length > 1 ? "s" : ""} (+${s.added} −${s.removed}) : ${s.files.slice(0, 6).map((f) => f.path).join(", ")}${s.files.length > 6 ? "…" : ""}`;
  } catch {}
  const tests = testsLine(t as DevTask);
  const open = [section(d.plan ?? "", "DÉSACCORDS"), ...d.notebook.filter((e) => /^Conteste|à corriger/.test(e.text)).map((e) => e.text)].filter((x) => !none(x));
  const relays = (e: EngineName) => d.notebook.filter((n) => n.engine === e && (n.phase === "code" || n.phase === "code2" || n.phase === "fix")).length;
  return [
    `Le binôme a fini : ${relays("claude")} relais de Claude, ${relays("codex")} de Codex.`,
    `Ce qui a changé : ${changed}.`,
    `Testé : ${tests.split("\n")[0]}.`,
    `À décider : ${open.length ? open.map((x) => clip(x!, 300)).join(" ; ") : "rien de signalé par le binôme"}.`,
    "Le carnet dit qui a fait quoi. Pose une question si un choix t'étonne, ou demande une modification.",
  ].join("\n\n");
}

/** Réponse de l'utilisateur à la question du binôme (null : il les laisse choisir) : le code commence. */
export function duoAnswer(hub: Hub, id: number, answer: string | null, deps: DuoDeps): boolean {
  const { store } = hub.deps;
  const t = store.dev.get(id);
  const d = t ? readDuo(t) : null;
  if (!t || !d || d.phase !== "question") return false;
  if (!store.dev.transition(id, ["failed"], "working")) return false;
  store.dev.update(id, { blocked_on: null, error: null });
  d.answer = answer?.trim() || LET_THEM_CHOOSE;
  d.notebook.push({ engine: d.first, phase: "question", round: t.rounds, text: answer?.trim() ? `Réponse de l'utilisateur : ${clip(answer.trim(), 600)}` : "L'utilisateur vous laisse choisir.", at: new Date().toISOString() });
  void play(hub, id, d, "code", deps);
  return true;
}

/** Pour l'interface : l'étape en cours, le plan commun, le carnet, la question. */
export function duoView(t: Pick<DevTask, "duo">) {
  const d = readDuo(t);
  if (!d) return null;
  return {
    phase: d.phase,
    label: DUO_PHASE_LABEL[d.phase],
    playing: d.phase === "done" || d.phase === "question" ? null : ENGINE_NAME[engineOf(d, d.phase)],
    plan: d.plan,
    question: d.question,
    answer: d.answer,
    notebook: d.notebook.map((e) => ({ who: ENGINE_NAME[e.engine], step: DUO_PHASE_LABEL[e.phase], round: e.round, text: e.text, at: e.at })),
  };
}
