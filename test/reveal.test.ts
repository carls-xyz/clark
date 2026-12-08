import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reveal, revealTarget } from "../src/gateway/reveal.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "reveal-")));
const ws = join(base, "workspace");
const copy = join(ws, "dev", "portfolio-abc");
mkdirSync(copy, { recursive: true });
writeFileSync(join(copy, "page.tsx"), "x");
mkdirSync(join(ws, "Outil.app"));
const outside = join(base, "ailleurs");
mkdirSync(outside);
symlinkSync(outside, join(ws, "raccourci"));

test("ouvrir un chemin : un dossier de Clark s'ouvre, un fichier ou un paquet est seulement montré", () => {
  assert.deepEqual(revealTarget(copy, [ws]), { path: copy, open: "folder" });
  assert.deepEqual(revealTarget(join(copy, "page.tsx"), [ws]), { path: join(copy, "page.tsx"), open: "select" });
  assert.deepEqual(revealTarget(join(ws, "Outil.app"), [ws]), { path: join(ws, "Outil.app"), open: "select" }, "jamais lancé");
});

test("ouvrir un chemin : hors des dossiers permis, relatif ou absent, refusé", () => {
  assert.match((revealTarget(outside, [ws]) as any).error, /que les dossiers de Clark/);
  assert.match((revealTarget(join(ws, "raccourci"), [ws]) as any).error, /que les dossiers de Clark/, "un lien vers l'extérieur ne passe pas");
  assert.match((revealTarget(`${ws}-voisin`, [ws]) as any).error, /Introuvable/);
  assert.match((revealTarget("workspace/dev", [ws]) as any).error, /absolu/);
  assert.match((revealTarget(42, [ws]) as any).error, /absolu/);
});

test("ouvrir un chemin : open sur le dossier, open -R sur un fichier", () => {
  const calls: string[][] = [];
  const run = ((cmd: string, args: string[]) => (calls.push([cmd, ...args]), { unref() {} })) as any;
  reveal({ path: copy, open: "folder" }, run);
  reveal({ path: join(copy, "page.tsx"), open: "select" }, run);
  assert.deepEqual(calls, [["open", copy], ["open", "-R", join(copy, "page.tsx")]]);
});
