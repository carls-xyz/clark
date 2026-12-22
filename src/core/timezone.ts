/**
 * Le fuseau horaire de l'utilisateur : le réglage « Fuseau horaire » (CLARK_TZ), sinon celui du système.
 * Lu à chaque usage : changer le réglage s'applique tout de suite (heures des routines, dates affichées,
 * agenda, navigateur).
 */

const FALLBACK = "Europe/Paris";

const checked = new Map<string, boolean>();

/** Vrai si le nom est un fuseau IANA connu (« Europe/Paris », « America/New_York »). */
export function validTimeZone(tz: string): boolean {
  if (!tz) return false;
  // Construire un DateTimeFormat coûte cher, et la réponse ne change pas pour un nom donné : retenue.
  let ok = checked.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    if (checked.size < 100) checked.set(tz, ok);
  }
  return ok;
}

let system = { at: -Infinity, tz: FALLBACK };

/** Le fuseau du système (celui du Mac), tel que Node le voit ; relu au plus une fois par seconde. */
export function systemTimeZone(): string {
  const now = performance.now();
  if (now - system.at > 1000) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    system = { at: now, tz: tz && validTimeZone(tz) ? tz : FALLBACK };
  }
  return system.tz;
}

export function userTimeZone(): string {
  const set = process.env.CLARK_TZ?.trim() ?? "";
  return validTimeZone(set) ? set : systemTimeZone();
}

/** « heure de Paris », « heure de New York » : pour les consignes et les messages. */
export function tzLabel(tz = userTimeZone()): string {
  if (tz === "UTC" || tz === "Etc/UTC") return "heure UTC";
  const city = tz.split("/").at(-1)!.replace(/_/g, " ");
  return `heure de ${city}`;
}
