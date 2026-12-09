import type { Hub } from "../core/hub.ts";

/**
 * Titres des tâches de code : à la création, le titre est le début de la consigne (« Pars de `main` sur une
 * nouvelle branche… »). Clark le remplace par un titre court qui dit ce que la tâche change. Un titre
 * renommé par l'utilisateur (title_auto = 2) n'est jamais réécrit.
 */

export const TITLE_MAX = 60;

export function titlePrompt(instruction: string, project: string): string {
  return `Voici la consigne d'une tâche de code sur le projet « ${project} ».

${instruction.slice(0, 2500)}

Donne-lui un titre court en français : 3 à 7 mots, ${TITLE_MAX} caractères au plus, qui dit ce que la tâche change dans le projet (pas comment travailler : ni branche, ni PR, ni « pars de main »). Sans guillemets, sans point final, sans « Tâche ». Première lettre en majuscule, le reste en minuscules sauf les noms propres.

Réponds uniquement par ce JSON : {"title":"…"}`;
}

/** Le titre rendu par le modèle, nettoyé ; null s'il est vide ou inutilisable. */
export function cleanTitle(raw: string): string | null {
  let t = raw;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m && raw.trim().startsWith("{")) return null; // JSON coupé : rien d'utilisable
  if (m) {
    try {
      const v = JSON.parse(m[0]) as { title?: unknown };
      t = typeof v.title === "string" ? v.title : "";
    } catch {
      return null;
    }
  }
  t = t.split("\n")[0].replace(/^["'«»“”\s]+|["'«»“”\s.]+$/g, "").replace(/\s+/g, " ").trim();
  if (t.length < 3) return null;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t;
}

/** Un titre « PR #14 : … » garde son préfixe : il dit sur quelle PR la tâche travaille. */
const PR_PREFIX = /^(PR #\d+)\s*:\s*/;

/** Titre fourni à la création : bon tel quel (plan d'un groupe), ou provisoire (début de consigne, « PR #n : »). */
export const titleIsFinal = (title: string | undefined) => Boolean(title?.trim()) && !PR_PREFIX.test(title!.trim());

const busy = new Set<number>();

/** Écrit le titre court d'une tâche, si son titre est encore provisoire. false : rien changé. */
export async function retitle(hub: Hub, id: number): Promise<boolean> {
  const { store } = hub.deps;
  const judge = hub.titler;
  const t = store.dev.get(id);
  if (!judge || !t || t.title_auto !== 0 || busy.has(id)) return false;
  busy.add(id);
  try {
    const project = store.dev.project(t.project_id)?.name ?? "?";
    const title = cleanTitle(await judge(titlePrompt(t.instruction, project)));
    const now = store.dev.get(id);
    // Renommée entre-temps par l'utilisateur : son titre gagne.
    if (!title || !now || now.title_auto !== 0) return false;
    const prefix = now.title.match(PR_PREFIX)?.[1];
    store.dev.update(id, { title: prefix ? `${prefix} : ${title}` : title, title_auto: 1 });
    return true;
  } catch (err) {
    console.warn(`[clark] titre de la tâche dev #${id} impossible :`, err instanceof Error ? err.message : err);
    return false;
  } finally {
    busy.delete(id);
  }
}

/** Au démarrage : les tâches au titre encore provisoire reçoivent le leur, une à la fois, sans presser le Mac. */
export async function retitleBacklog(hub: Hub, opts: { limit?: number; pauseMs?: number } = {}): Promise<number> {
  if (!hub.titler) return 0;
  let n = 0;
  for (const t of hub.deps.store.dev.untitled(opts.limit ?? 40)) {
    if (await retitle(hub, t.id)) n++;
    if (opts.pauseMs) await new Promise((r) => setTimeout(r, opts.pauseMs).unref?.());
  }
  return n;
}

/** Renommer à la main : le titre de l'utilisateur, qui ne sera plus réécrit. */
export function renameDevTask(hub: Hub, id: number, title: string): { error: string } | "done" | "missing" {
  const t = hub.deps.store.dev.get(id);
  if (!t) return "missing";
  const clean = title.replace(/\s+/g, " ").trim();
  if (clean.length < 2) return { error: "Écris un titre" };
  if (clean.length > 120) return { error: "Titre trop long (120 caractères au plus)" };
  hub.deps.store.dev.update(id, { title: clean, title_auto: 2 });
  return "done";
}

/** Épingler, ou ranger une tâche finie (acceptée ou jetée) : la vue Code s'organise, rien d'autre ne change. */
export function organizeDevTask(hub: Hub, id: number, what: { pinned?: boolean; archived?: boolean }): { error: string } | "done" | "missing" {
  const t = hub.deps.store.dev.get(id);
  if (!t) return "missing";
  if (what.archived === true && t.status !== "accepted" && t.status !== "discarded") return { error: "Seule une tâche acceptée ou jetée se range." };
  hub.deps.store.dev.update(id, {
    ...(what.pinned !== undefined ? { pinned: what.pinned ? 1 : 0 } : {}),
    // Ranger retire l'épingle : une tâche rangée ne reste pas en haut d'une liste où elle n'est plus.
    ...(what.archived !== undefined ? { archived: what.archived ? 1 : 0, ...(what.archived ? { pinned: 0 } : {}) } : {}),
  });
  return "done";
}
