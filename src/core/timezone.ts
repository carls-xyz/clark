/**
 * Le fuseau horaire de l'utilisateur : le réglage « Fuseau horaire » (CLARK_TZ), sinon celui du système.
 * Lu à chaque usage : changer le réglage s'applique tout de suite (heures des routines, dates affichées,
 * agenda, navigateur).
 */

const FALLBACK = "Europe/Paris";

/** Vrai si le nom est un fuseau IANA connu (« Europe/Paris », « America/New_York »). */
export function validTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Le fuseau du système (celui du Mac), tel que Node le voit. */
export function systemTimeZone(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz && validTimeZone(tz) ? tz : FALLBACK;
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
