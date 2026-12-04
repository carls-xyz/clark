import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Images collées dans le champ de message : enregistrées dans le dossier de travail de Clark
 * (workspace/images), puis jointes au message par leur chemin comme un fichier choisi dans le Finder.
 * L'agent les regarde avec Read ; l'interface les montre en vignette dans la bulle.
 */

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_DIR = "images";
const TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  "image/png": { ext: "png", magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/gif": { ext: "gif", magic: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
  "image/webp": { ext: "webp", magic: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP" },
};
const CONTENT_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
export const IMAGE_NAME = /^colle-\d{8}-\d{6}-[0-9a-f]{6}\.(png|jpg|gif|webp)$/;

/** Enregistre une image reçue en data: URL ; rend son chemin absolu, ou une erreur lisible. */
export function savePastedImage(workspace: string, dataUrl: unknown, now = new Date()): { path: string; name: string } | { error: string } {
  if (typeof dataUrl !== "string") return { error: "Image manquante." };
  const m = dataUrl.match(/^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return { error: "Ce n'est pas une image." };
  const type = TYPES[m[1]];
  if (!type) return { error: "Format non pris en charge (PNG, JPEG, GIF ou WebP)." };
  const bytes = Buffer.from(m[2], "base64");
  if (!bytes.length) return { error: "Image vide." };
  if (bytes.length > MAX_IMAGE_BYTES) return { error: "Image trop lourde (10 Mo au plus)." };
  if (!type.magic(bytes)) return { error: "Le contenu ne correspond pas à une image." };
  const dir = join(workspace, IMAGE_DIR);
  mkdirSync(dir, { recursive: true });
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const name = `colle-${stamp}-${randomBytes(3).toString("hex")}.${type.ext}`;
  const path = join(dir, name);
  writeFileSync(path, bytes, { mode: 0o600 });
  return { path, name };
}

/** Une image collée, à servir à l'interface ; null si le nom n'est pas l'un des nôtres ou si elle n'existe plus. */
export function readPastedImage(workspace: string, name: string): { bytes: Buffer; type: string } | null {
  if (!IMAGE_NAME.test(name)) return null;
  const path = join(workspace, IMAGE_DIR, name);
  if (!existsSync(path)) return null;
  return { bytes: readFileSync(path), type: CONTENT_TYPE[name.split(".").pop()!] };
}
