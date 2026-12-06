import type { Project } from "./store.ts";

/**
 * Les vérifications d'un projet, lancées par Clark hors du bac à sable, dans l'ordre : tests, types, build.
 * Chacune est facultative ; le résultat de l'ensemble vit dans dev_tasks.tests (ok = toutes passent),
 * avec le détail par commande dans « steps ».
 */
export type CheckStep = { label: string; command: string };
export type StepResult = CheckStep & { ok: boolean; code: number | null; timedOut: boolean; ms: number; output: string };

export function checkSteps(p: Pick<Project, "test_command" | "typecheck_command" | "build_command"> | null | undefined): CheckStep[] {
  if (!p) return [];
  const out: CheckStep[] = [];
  if (p.test_command?.trim()) out.push({ label: "Tests", command: p.test_command.trim() });
  if (p.typecheck_command?.trim()) out.push({ label: "Types", command: p.typecheck_command.trim() });
  if (p.build_command?.trim()) out.push({ label: "Build", command: p.build_command.trim() });
  return out;
}

export const hasChecks = (p: Parameters<typeof checkSteps>[0]) => checkSteps(p).length > 0;

/** Les commandes, pour une phrase : « npm test, puis npx tsc --noEmit ». */
export const checksLabel = (p: Parameters<typeof checkSteps>[0]) =>
  checkSteps(p)
    .map((s) => s.command)
    .join(", puis ");
