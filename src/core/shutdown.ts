/**
 * L'arrêt de Clark, étape par étape, chacune bornée. Une étape qui ne rend pas la main (une connexion
 * restée ouverte, un navigateur qui ne se ferme pas) bloquait tout : « arrêt… » puis plus rien, et un
 * redémarrage demandé depuis la page laissait Clark muet (launchd, lui, finit par tuer le processus).
 * Désormais : l'étape lente est nommée dans le journal, on passe à la suivante, et la sortie est garantie.
 */
export type ShutdownStep = [label: string, run: () => unknown];

export async function runShutdown(
  steps: ShutdownStep[],
  opts: { stepMs?: number; totalMs?: number; exit: (code: number) => void; code: number; log?: (line: string) => void },
): Promise<void> {
  const log = opts.log ?? ((line: string) => console.warn(line));
  const stepMs = opts.stepMs ?? 5_000;
  // Filet de sécurité : quoi qu'il arrive, le processus sort.
  const total = setTimeout(() => {
    log(`[clark] arrêt : toujours pas fini après ${Math.round((opts.totalMs ?? 15_000) / 1000)} s, sortie forcée`);
    opts.exit(opts.code);
  }, opts.totalMs ?? 15_000);
  total.unref?.();
  for (const [label, run] of steps) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), stepMs);
      timer.unref?.();
    });
    try {
      const r = await Promise.race([Promise.resolve().then(run).then(() => "ok" as const), slow]);
      if (r === "slow") log(`[clark] arrêt : « ${label} » ne répond pas en ${Math.round(stepMs / 1000)} s, je passe à la suite`);
    } catch (err) {
      log(`[clark] arrêt : « ${label} » a échoué : ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      clearTimeout(timer);
    }
  }
  clearTimeout(total);
  opts.exit(opts.code);
}
