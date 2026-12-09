import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { clarkWriteRefusal, listNotes, notePath } from "./vault.ts";

/**
 * Le bloc tenu par Clark dans une fiche projet du coffre (ex. « Clark/Projets/Portfolio.md ») :
 *
 *     <!-- clark:portfolio:debut -->
 *     … ce que Clark tient à jour …
 *     <!-- clark:portfolio:fin -->
 *
 * Autour, les notes de l'utilisateur : Clark n'y touche jamais. La mise à jour remplace uniquement les
 * octets entre la fin de la ligne du marqueur de début et le début de la ligne du marqueur de fin.
 *
 * Garanties :
 * - Hors du bloc, le fichier est recopié octet pour octet (on travaille sur les octets, pas sur un
 *   texte décodé puis réencodé) : fins de ligne, espaces, fin de fichier, BOM éventuel, tout reste.
 *   Le nouveau contenu du bloc prend la fin de ligne du marqueur de début (\n ou \r\n).
 * - Marqueurs absents, en double, dans le mauvais ordre, ou pas seuls sur leur ligne : refus, rien
 *   n'est écrit.
 * - Bloc déjà à jour : le fichier n'est pas réécrit (sa date de modification ne bouge pas).
 * - Empreinte : on écrit seulement si la note est encore celle que Clark a lue (empreinte du contenu
 *   donnée par la lecture). Sinon, conflit : rien n'est écrit, il faut relire avant de réessayer.
 * - Écriture atomique : fichier temporaire dans le même dossier, fsync, puis renommage. Obsidian
 *   (ou une synchro) ne voit jamais une note à moitié écrite.
 *
 * Limite qui reste : il n'existe pas de verrou commun avec Obsidian. Si Obsidian enregistre la note
 * entre la dernière vérification et le renommage, le renommage remplace sa version et cette
 * modification-là est perdue. La fenêtre est réduite au minimum :
 * - tout le travail lent (calcul du bloc, écriture et fsync du fichier temporaire) est fait AVANT la
 *   dernière vérification ;
 * - la dernière vérification (date, taille et inode par lstat, puis relecture et empreinte du
 *   contenu) est faite juste avant renameSync, sans rien d'autre entre les deux ;
 * - il ne reste donc que le temps d'un lstat + une lecture d'une petite note + un rename, quelques
 *   dixièmes de milliseconde ; Obsidian, lui, n'enregistre qu'après une pause de frappe.
 * Fermer ce dernier trou demanderait un verrou qu'Obsidian respecte, ce qui n'existe pas.
 */

export const BLOCK_MARKER = /<!--\s*clark:([\p{L}\w-]+):(debut|fin)\s*-->/gu;

/** L'empreinte d'une note : sha256 de ses octets, 16 caractères (assez pour détecter un changement). */
export const fingerprintOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

type Located = {
  /** Nom du bloc (« portfolio » dans clark:portfolio). */
  name: string;
  /** Octets : début du contenu (après la fin de ligne du marqueur de début), fin du contenu (début de la ligne du marqueur de fin). */
  start: number;
  end: number;
  eol: "\n" | "\r\n";
};

/**
 * Trouve le bloc dans les octets de la note. Les marqueurs sont en ASCII : décodée en latin1, la note
 * garde un caractère par octet, donc les positions trouvées sont des positions d'octets exactes.
 */
export function locateBlock(bytes: Buffer, wanted?: string): Located | { error: string } {
  const text = bytes.toString("latin1");
  const marks = [...text.matchAll(BLOCK_MARKER)].map((m) => ({ name: m[1], kind: m[2] as "debut" | "fin", at: m.index!, len: m[0].length }));
  const names = [...new Set(marks.map((m) => m.name))];
  if (!marks.length) return { error: "Refusé : pas de marqueurs « <!-- clark:NOM:debut --> » et « <!-- clark:NOM:fin --> » dans la note. Rien n'est écrit : demande à l'utilisateur où placer le bloc." };
  const name = wanted?.trim() || (names.length === 1 ? names[0] : null);
  if (!name) return { error: `Refusé : plusieurs blocs dans la note (${names.map((n) => `clark:${n}`).join(", ")}). Précise lequel (block). Rien n'est écrit.` };
  const mine = marks.filter((m) => m.name === name);
  const starts = mine.filter((m) => m.kind === "debut");
  const ends = mine.filter((m) => m.kind === "fin");
  if (!starts.length || !ends.length)
    return { error: `Refusé : marqueur ${!starts.length ? "de début" : "de fin"} absent pour le bloc clark:${name} (il faut « <!-- clark:${name}:debut --> » puis « <!-- clark:${name}:fin --> »). Rien n'est écrit.` };
  if (starts.length > 1 || ends.length > 1)
    return { error: `Refusé : marqueurs du bloc clark:${name} en double (${starts.length} début, ${ends.length} fin). Je ne sais pas quel bloc remplacer. Rien n'est écrit : demande à l'utilisateur de garder une seule paire.` };
  const [s, e] = [starts[0], ends[0]];
  if (e.at < s.at) return { error: `Refusé : marqueurs du bloc clark:${name} dans le mauvais ordre (la fin est avant le début). Rien n'est écrit.` };

  // Chaque marqueur seul sur sa ligne (espaces tolérés) : le bloc se remplace alors ligne à ligne,
  // sans jamais couper une ligne de l'utilisateur.
  const lineStart = (i: number) => text.lastIndexOf("\n", i - 1) + 1;
  const lineEnd = (i: number) => {
    const n = text.indexOf("\n", i);
    return n === -1 ? text.length : n;
  };
  for (const m of [s, e]) {
    const before = text.slice(lineStart(m.at), m.at);
    const after = text.slice(m.at + m.len, lineEnd(m.at)).replace(/\r$/, "");
    if (before.trim() || after.trim()) return { error: `Refusé : le marqueur clark:${name}:${m.kind} doit être seul sur sa ligne. Rien n'est écrit.` };
  }
  const startLineEnd = lineEnd(s.at);
  if (startLineEnd >= text.length) return { error: `Refusé : le marqueur de début du bloc clark:${name} est sur la dernière ligne, sans fin de ligne. Rien n'est écrit.` };
  const eol = text[startLineEnd - 1] === "\r" ? "\r\n" : "\n";
  return { name, start: startLineEnd + 1, end: lineStart(e.at), eol };
}

/** Le nouveau contenu du bloc, en octets : fins de ligne de la note, une fin de ligne finale (le marqueur de fin reste sur sa ligne). */
function blockBytes(content: string, eol: "\n" | "\r\n"): Buffer {
  const lines = content.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return Buffer.from(lines ? `${lines.split("\n").join(eol)}${eol}` : "", "utf8");
}

/**
 * La note visée : chemin exact, sinon par son nom comme Obsidian (même règle que vault_read). Pour
 * écrire, un nom porté par plusieurs notes est refusé plutôt que deviné.
 */
function resolveNote(root: string, rel: string): { full: string | null } | { error: string } {
  const full = notePath(root, rel);
  if (full && existsSync(full)) return { full };
  const byName = listNotes(root).filter((p) => basename(p, ".md").toLowerCase() === basename(rel, ".md").toLowerCase());
  if (byName.length > 1) return { error: `Refusé : plusieurs notes s'appellent « ${basename(rel, ".md")} » (${byName.join(", ")}). Donne le chemin complet. Rien n'est écrit.` };
  return { full: byName.length ? join(root, byName[0]) : full };
}

export type BlockRead = { path: string; name: string; content: string; fingerprint: string };

/** Lit le bloc d'une fiche et l'empreinte de la note entière, à redonner pour écrire. */
export function readProjectBlock(root: string, rel: string, block?: string): BlockRead | { error: string } {
  const found = resolveNote(root, rel);
  if ("error" in found) return found;
  const full = found.full;
  if (!full || !existsSync(full)) return { error: `Note introuvable : ${rel}` };
  const bytes = readFileSync(full);
  const at = locateBlock(bytes, block);
  if ("error" in at) return at;
  return { path: relative(root, full), name: at.name, content: bytes.subarray(at.start, at.end).toString("utf8"), fingerprint: fingerprintOf(bytes) };
}

export type BlockUpdate =
  | { status: "updated" | "unchanged" | "would-update"; path: string; name: string; fingerprint: string; message: string }
  | { status: "conflict" | "refused"; path?: string; fingerprint?: string; message: string };

const sameFile = (a: Stats, b: Stats) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/**
 * Remplace le contenu du bloc d'une fiche projet, et seulement lui.
 *
 * expected : l'empreinte rendue par la lecture (readProjectBlock ou vault_read). Si la note a changé
 * depuis, rien n'est écrit (status « conflict ») : relire, reporter, réessayer avec la nouvelle.
 *
 * hooks.beforeFinalCheck : pour les tests seulement, simule une écriture d'Obsidian pendant que
 * Clark prépare la sienne.
 */
export function updateProjectBlock(
  root: string,
  rel: string,
  content: string,
  expected: string,
  opts: { block?: string; dryRun?: boolean; hooks?: { beforeFinalCheck?: (file: string) => void } } = {},
): BlockUpdate {
  const found = resolveNote(root, rel);
  if ("error" in found) return { status: "refused", message: found.error };
  const full = found.full;
  const refusal = clarkWriteRefusal(root, full);
  if (refusal !== null || !full) return { status: "refused", message: refusal ?? "Refusé : chemin hors du coffre." };
  const path = relative(root, full);
  if (!existsSync(full)) return { status: "refused", path, message: `Refusé : ${path} n'existe pas. Je mets à jour le bloc d'une fiche existante, je ne la crée pas.` };
  const first = lstatSync(full);
  // Un lien symbolique serait remplacé par un fichier au renommage : on n'y touche pas.
  if (!first.isFile()) return { status: "refused", path, message: `Refusé : ${path} n'est pas un fichier ordinaire (lien symbolique ?). Rien n'est écrit.` };

  const bytes = readFileSync(full);
  const current = fingerprintOf(bytes);
  if (current !== expected.trim())
    return {
      status: "conflict",
      path,
      fingerprint: current,
      message: `Conflit : ${path} a changé depuis ta lecture (empreinte lue ${expected.trim() || "aucune"}, actuelle ${current}). Rien n'est écrit. Relis la note (vault_read), reporte tes changements sur sa nouvelle version, puis réessaie avec la nouvelle empreinte.`,
    };
  const at = locateBlock(bytes, opts.block);
  if ("error" in at) return { status: "refused", path, fingerprint: current, message: at.error };
  if (new RegExp(BLOCK_MARKER.source, "u").test(content)) {
    return { status: "refused", path, fingerprint: current, message: "Refusé : le nouveau contenu contient un marqueur « <!-- clark:…:debut/fin --> ». Donne seulement ce qui va entre les marqueurs." };
  }
  const fresh = blockBytes(content, at.eol);
  if (fresh.equals(bytes.subarray(at.start, at.end)))
    return { status: "unchanged", path, name: at.name, fingerprint: current, message: `Bloc clark:${at.name} déjà à jour dans ${path} : rien n'est réécrit.` };
  // Essai à blanc : tout est vérifié (empreinte, marqueurs, contenu), rien n'est écrit. Sert à demander l'accord
  // de l'utilisateur seulement quand il y a vraiment quelque chose à écrire.
  if (opts.dryRun) return { status: "would-update", path, name: at.name, fingerprint: current, message: `Le bloc clark:${at.name} de ${path} changerait.` };
  const next = Buffer.concat([bytes.subarray(0, at.start), fresh, bytes.subarray(at.end)]);

  // Préparé à l'avance : fichier temporaire caché (Obsidian ignore les fichiers en « . ») dans le même
  // dossier, donc sur le même disque, pour que le renommage soit atomique. Mêmes droits que la note.
  const tmp = join(dirname(full), `.${basename(full)}.clark-${process.pid}-${randomBytes(4).toString("hex")}.tmp`);
  const fd = openSync(tmp, "wx", first.mode & 0o7777);
  try {
    try {
      writeSync(fd, next);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    opts.hooks?.beforeFinalCheck?.(full);
    // Dernière vérification, juste avant le renommage et sans rien entre les deux (voir la limite en tête
    // du fichier) : même fichier (inode, taille, dates), puis même contenu.
    const last = lstatSync(full, { throwIfNoEntry: false });
    if (!last || !sameFile(first, last) || fingerprintOf(readFileSync(full)) !== current) {
      unlinkSync(tmp);
      const now = existsSync(full) ? fingerprintOf(readFileSync(full)) : undefined;
      return {
        status: "conflict",
        path,
        fingerprint: now,
        message: `Conflit : ${path} a été modifiée pendant que j'écrivais (sans doute par Obsidian). Rien n'est écrit. Relis la note (vault_read) avant de réessayer.`,
      };
    }
    renameSync(tmp, full);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw err;
  }
  return { status: "updated", path, name: at.name, fingerprint: fingerprintOf(next), message: `Bloc clark:${at.name} mis à jour dans ${path}. Nouvelle empreinte : ${fingerprintOf(next)}.` };
}
