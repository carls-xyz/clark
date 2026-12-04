import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPastedImage, savePastedImage } from "../src/core/pasted-images.ts";
import { attachmentContext } from "../src/core/attachments.ts";

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082", "hex");

test("image collée : enregistrée dans workspace/images, relue par son nom, jointe comme image", () => {
  const ws = mkdtempSync(join(tmpdir(), "clark-img-"));
  try {
    const r = savePastedImage(ws, `data:image/png;base64,${PNG.toString("base64")}`, new Date(2026, 11, 4, 9, 5, 7));
    assert.ok("path" in r);
    assert.match(r.name, /^colle-20261204-090507-[0-9a-f]{6}\.png$/);
    assert.ok(r.path.startsWith(join(ws, "images")));
    assert.deepEqual(readPastedImage(ws, r.name)?.bytes, PNG);
    assert.equal(readPastedImage(ws, r.name)?.type, "image/png");
    const ctx = attachmentContext([r.path]);
    assert.ok("prompt" in ctx);
    assert.match(ctx.prompt, /### Image : .*colle-.*\.png .*Read/);
    assert.match(ctx.display, /Image jointe : /);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("image collée : refuse ce qui n'est pas une image, les faux contenus et les noms étrangers", () => {
  const ws = mkdtempSync(join(tmpdir(), "clark-img-"));
  try {
    assert.ok("error" in savePastedImage(ws, "data:text/html;base64,PGgxPg=="));
    assert.ok("error" in savePastedImage(ws, `data:image/png;base64,${Buffer.from("pas une image").toString("base64")}`), "le type annoncé doit correspondre au contenu");
    assert.ok("error" in savePastedImage(ws, `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`), "SVG refusé (il peut porter du script)");
    assert.ok("error" in savePastedImage(ws, 42));
    assert.equal(readPastedImage(ws, "../../.env"), null);
    assert.equal(readPastedImage(ws, "colle-20261204-090507-abcdef.png"), null, "absente");
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});
