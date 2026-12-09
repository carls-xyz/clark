import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

/**
 * Le dossier où l'utilisateur range ses projets : le réglage « Dossier des projets » (CLARK_PROJECTS_DIR),
 * sinon ~/Developer s'il existe, sinon le dossier personnel. Point de départ du terminal et des commandes.
 */
export function projectsDir(): string {
  const set = expandHome(process.env.CLARK_PROJECTS_DIR?.trim() ?? "");
  if (set && isDir(set)) return set;
  const dev = join(homedir(), "Developer");
  return isDir(dev) ? dev : homedir();
}

export const expandHome = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

/** Vide, ou un chemin absolu (~ accepté) : la valeur que le réglage accepte. */
export const validProjectsDir = (v: string) => v === "" || isAbsolute(expandHome(v));

function isDir(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}
