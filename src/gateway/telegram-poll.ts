import { GrammyError, type Bot } from "grammy";

/** Ce qui empêche Clark d'écouter Telegram en ce moment, pour la page Santé (null : tout va bien, ou pas réglé). */
let problem: string | null = null;
export const telegramProblem = () => problem;

const FIRST_WAIT_MS = 5_000;
const MAX_WAIT_MS = 5 * 60_000;

/**
 * Écoute Telegram tant que Clark tourne. Telegram est un canal parmi d'autres : une erreur (réseau, autre
 * programme qui écoute le même bot) se réessaie, de plus en plus lentement ; elle n'arrête jamais Clark.
 * Jeton refusé : réessayer ne sert à rien, c'est dit, et l'interface web continue sans Telegram.
 */
export async function listenTelegram(bot: Pick<Bot, "start">, opts: { stopping: () => boolean; wait?: (ms: number) => Promise<unknown> }): Promise<void> {
  const wait = opts.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms).unref()));
  let delay = FIRST_WAIT_MS;
  while (!opts.stopping()) {
    try {
      // Les messages envoyés sur Telegram pendant que Clark était éteint sont traités, pas jetés.
      await bot.start({
        drop_pending_updates: false,
        onStart: () => {
          problem = null;
          delay = FIRST_WAIT_MS;
        },
      });
      return; // arrêt demandé
    } catch (err) {
      if (opts.stopping()) return;
      const code = err instanceof GrammyError ? err.error_code : null;
      if (code === 401 || code === 404) {
        problem = "Telegram refuse le jeton du bot : remets le bon (TELEGRAM_BOT_TOKEN dans .env), puis redémarre Clark";
        console.error(`[clark] ${problem}.`);
        return;
      }
      problem = code === 409 ? "Un autre programme écoute le même bot Telegram : tes messages n'arrivent plus à Clark" : "Telegram ne répond pas : je réessaie";
      console.warn(`[clark] ${problem} (nouvel essai dans ${Math.round(delay / 1000)} s) :`, err instanceof Error ? err.message : err);
      await wait(delay);
      delay = Math.min(delay * 2, MAX_WAIT_MS);
    }
  }
}
