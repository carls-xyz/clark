import type { Hub } from "../core/hub.ts";
import type { DevTask } from "./store.ts";

/**
 * « Laisse la PR ouverte pour ma relecture » : la consigne de l'utilisateur prime sur la fusion automatique
 * (projet en fusion auto, ou autonomie « Tâches de code » sur « tout »). Elle est retenue sur la tâche ou
 * le groupe qui porte la PR (colonne pr_hold), donc relue après un redémarrage, et vaut pour toutes les
 * versions de la PR : retouche, réparation de CI, CI de nouveau verte. Seul l'utilisateur fusionne alors, de
 * son clic. Clark peut encore réparer la PR (une CI rouge, un conflit) : il ne la fusionne pas.
 *
 * pr_hold : null → rien de retenu, mais la consigne d'origine est relue (une tâche d'avant la colonne,
 * ou dont la consigne le disait déjà) ; « off » → l'utilisateur a rendu la main à Clark ; sinon, la phrase
 * de l'utilisateur qui l'a demandé.
 */

export type PrRef = { kind: "task" | "group"; id: number };

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ");

// « laisse-la ouverte », « laisse la PR (#17) ouverte », « garde cette PR ouverte », « ne la fusionne pas »,
// « sans la merger », « pour ma relecture », « je la fusionnerai moi-même », « c'est moi qui merge ».
const HOLD = [
  /\b(?:laisse|garde)[- ](?:la|les)\s+ouvertes?\b/,
  /\b(?:laisse|garde)\s+(?:(?:la|ta|sa|cette|une|chaque|les)\s+)?(?:nouvelle\s+)?(?:pr|pull request)s?\s+(?:#\d+\s+)?ouvertes?\b/,
  /\bne\s+(?:la\s+|le\s+|les\s+)?(?:fusionne|merge)\w*\s+pas\b/,
  /\bpas\s+de\s+(?:fusion|merge)\s+auto/,
  /\bsans\s+(?:la\s+|le\s+|les\s+)?(?:fusionner|merger)\b/,
  /\bpour\s+(?:ma|que je fasse ma|que je la)\s+relecture\b/,
  /\bque\s+je\s+(?:la\s+)?(?:relise|relis)\b/,
  /\bje\s+(?:la\s+|le\s+|les\s+)?(?:fusionne|merge)\w*\s+moi[- ]meme\b/,
  /\bc'est\s+moi\s+qui\s+(?:la\s+)?(?:fusionne|merge)/,
];

/** La consigne (ou le message) demande que la PR reste ouverte pour la relecture de l'utilisateur. */
export function wantsPrOpen(text: string | null | undefined): boolean {
  if (!text) return false;
  const n = fold(text);
  return HOLD.some((r) => r.test(n));
}

/** La phrase qui le demande, courte : pour la montrer telle quelle (« tu as demandé : … »). */
export function holdQuote(text: string): string {
  const sentences = text.split(/(?<=[.!?\n])\s+/);
  const hit = sentences.find((s) => wantsPrOpen(s)) ?? text;
  const clean = hit.replace(/\s+/g, " ").trim();
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

function row(hub: Hub, ref: PrRef): { pr_hold: string | null; instruction: string } | null {
  const { store } = hub.deps;
  const item = ref.kind === "task" ? store.dev.get(ref.id) : store.dev.group(ref.id);
  return item ? { pr_hold: item.pr_hold ?? null, instruction: item.instruction } : null;
}

/** La consigne retenue pour cette PR (la phrase de l'utilisateur), ou null si Clark peut la fusionner seul. */
export function prHold(hub: Hub, ref: PrRef): string | null {
  const r = row(hub, ref);
  if (!r || r.pr_hold === "off") return null;
  if (r.pr_hold) return r.pr_hold;
  return wantsPrOpen(r.instruction) ? holdQuote(r.instruction) : null;
}

/** Retient la consigne (la phrase de l'utilisateur), ou la lève (null : Clark peut de nouveau fusionner seul). */
export function setPrHold(hub: Hub, ref: PrRef, reason: string | null) {
  const { store } = hub.deps;
  const value = reason ? reason : "off";
  if (ref.kind === "task") store.dev.update(ref.id, { pr_hold: value });
  else store.dev.updateGroup(ref.id, { pr_hold: value });
}

/** Les porteurs possibles de la PR d'une tâche : elle-même, la PR qu'elle suit (pr_of), son groupe. */
export function prOwners(t: Pick<DevTask, "id" | "pr_of" | "group_id">): PrRef[] {
  const out: PrRef[] = [{ kind: "task", id: t.id }];
  const m = t.pr_of?.match(/^(task|group):(\d+)$/);
  if (m) out.push({ kind: m[1] as PrRef["kind"], id: Number(m[2]) });
  if (t.group_id) out.push({ kind: "group", id: t.group_id });
  return out;
}

/**
 * Un texte de l'utilisateur pour cette tâche (consigne, message du fil, retouche) : s'il demande de laisser la PR
 * ouverte, c'est retenu sur la tâche et sur ce qui porte sa PR. true : retenu.
 */
export function notePrHold(hub: Hub, t: Pick<DevTask, "id" | "pr_of" | "group_id">, text: string): boolean {
  if (!wantsPrOpen(text)) return false;
  const quote = holdQuote(text);
  for (const ref of prOwners(t)) setPrHold(hub, ref, quote);
  return true;
}
