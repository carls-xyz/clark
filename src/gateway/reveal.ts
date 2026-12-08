import { spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, basename, sep } from "node:path";

/**
 * Un chemin cliqué dans un message (« /Users/…/workspace/dev/portfolio-… ») : ouvert dans le Finder sur le
 * Mac, seulement s'il est dans un dossier de Clark (espace de travail, copies des tâches), d'un projet ou du
 * coffre. Un dossier s'ouvre ; un fichier, ou un paquet (« .app »…), est seulement montré, jamais lancé.
 */
export type RevealTarget = { path: string; open: "folder" | "select" };

export function revealTarget(raw: unknown, roots: string[]): RevealTarget | { error: string } {
  const asked = typeof raw === "string" ? raw.trim() : "";
  if (!asked || !isAbsolute(asked) || asked.length > 1000) return { error: "Chemin absolu attendu." };
  if (!existsSync(asked)) return { error: `Introuvable sur le Mac : ${asked}` };
  const real = realpathSync(asked);
  const allowed = roots.flatMap((r) => (r && existsSync(r) ? [realpathSync(r)] : [])).some((r) => real === r || real.startsWith(r + sep));
  if (!allowed) return { error: "Je n'ouvre que les dossiers de Clark, de ses projets et du coffre." };
  const folder = statSync(real).isDirectory() && !/\.[A-Za-z0-9]+$/.test(basename(real));
  return { path: real, open: folder ? "folder" : "select" };
}

export function reveal(t: RevealTarget, run: typeof spawn = spawn): void {
  run("open", t.open === "folder" ? [t.path] : ["-R", t.path], { stdio: "ignore", detached: true }).unref();
}
