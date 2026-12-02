import type { EngineName } from "../config.ts";
import type { ModelChoice } from "../engines/choices.ts";
import type { Hub } from "./hub.ts";

/**
 * Le modèle d'un agent délégué, choisi pour sa mission : Clark donne un niveau (rapide, standard,
 * approfondi) en déléguant, et ce niveau devient un modèle et un effort que le moteur de l'agent
 * propose vraiment. Quand une fenêtre du quota passe 80 %, on descend d'un niveau.
 * Le choix de l'utilisateur dans le menu des modèles reste celui de Clark quand il répond.
 */

export type Tier = "rapide" | "standard" | "approfondi";
export const TIERS: Tier[] = ["rapide", "standard", "approfondi"];
export const QUOTA_LOWER_AT = 80;

const has = (m: ModelChoice, word: string) => `${m.id} ${m.name}`.toLowerCase().includes(word);

/** Le modèle du moteur qui correspond au niveau ; null : celui des réglages (rien de mieux trouvé). */
export function modelForTier(engine: EngineName, models: ModelChoice[], tier: Tier): ModelChoice | null {
  if (!models.length) return null;
  const words: Record<EngineName, Record<Tier, string[]>> = {
    claude: { rapide: ["haiku"], standard: ["sonnet"], approfondi: ["opus"] },
    codex: { rapide: ["mini"], standard: [], approfondi: ["max"] },
  };
  for (const w of words[engine]?.[tier] ?? []) {
    const m = models.find((x) => has(x, w));
    if (m) return m;
  }
  // Codex standard (ou rien trouvé) : le modèle par défaut du moteur, sinon un qui n'est ni « mini » ni « max ».
  if (tier === "standard") return models.find((m) => m.isDefault) ?? models.find((m) => !has(m, "mini") && !has(m, "max") && !has(m, "haiku") && !has(m, "opus")) ?? null;
  return null;
}

/** L'effort du niveau, parmi ceux que le modèle propose ; null : le défaut du modèle. */
export function effortForTier(model: ModelChoice | null, tier: Tier): string | null {
  const efforts = model?.efforts ?? [];
  if (!efforts.length) return null;
  const wanted: Record<Tier, string[]> = { rapide: ["low", "minimal"], standard: ["medium"], approfondi: ["high", "xhigh"] };
  return wanted[tier].find((e) => efforts.includes(e)) ?? null;
}

export const lowerTier = (t: Tier): Tier => (t === "approfondi" ? "standard" : "rapide");

export type TierChoice = { tier: Tier; asked: Tier; model: string | null; modelName: string | null; effort: string | null; lowered: boolean };

/** Le choix complet pour un agent : niveau demandé, éventuellement baissé par le quota, puis modèle et effort. */
export function chooseForTier(hub: Pick<Hub, "catalog" | "quotaOf">, engine: EngineName, asked: Tier): TierChoice {
  const quota = hub.quotaOf(engine);
  const busy = Boolean(quota?.reached) || (quota?.windows ?? []).some((w) => w.usedPercent >= QUOTA_LOWER_AT);
  const tier = busy && asked !== "rapide" ? lowerTier(asked) : asked;
  const model = modelForTier(engine, hub.catalog(engine)?.catalog?.models ?? [], tier);
  return { tier, asked, model: model?.id ?? null, modelName: model?.name ?? null, effort: effortForTier(model, tier), lowered: tier !== asked };
}

export const isTier = (x: unknown): x is Tier => typeof x === "string" && (TIERS as string[]).includes(x);
