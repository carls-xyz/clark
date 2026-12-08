import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fingerprintOf, readProjectBlock, updateProjectBlock } from "../src/obsidian/project-block.ts";
import { Store } from "../src/memory/store.ts";
import { memoryTools } from "../src/memory/tools.ts";
import { effectOf } from "../src/policy/permissions.ts";
import { stepView } from "../src/tasks/journal.ts";

// Tout se passe dans un coffre temporaire : jamais dans le vrai coffre de Camille.
const NOTE = "Clark/Projets/Portfolio.md";

/** Une fiche sur le modèle de Clark/Projets/Portfolio.md : propriétés, titre, bloc de Clark, notes de Camille. */
const fiche = (eol = "\n", tail = "") =>
  [
    "---",
    "type: suivi-projet",
    "projet: Portfolio",
    "---",
    "",
    "# Portfolio  ",
    "",
    "<!-- clark:portfolio:debut -->",
    "## Point d'avancement",
    "",
    "- **6 décembre** · Ancien point.",
    "<!-- clark:portfolio:fin -->",
    "",
    "## Notes personnelles",
    "\tidée en vrac, avec tabulation et espaces finaux   ",
    "",
    "",
    "Dernière ligne sans fin de ligne, « guillemets » et émoji 🚀",
  ].join(eol) + tail;

function vault(text: string | Buffer = fiche()) {
  const root = mkdtempSync(join(tmpdir(), "clark-bloc-"));
  mkdirSync(join(root, "Clark", "Projets"), { recursive: true });
  writeFileSync(join(root, NOTE), text);
  // Date d'il y a une heure : une réécriture se verrait à coup sûr sur la date de modification.
  const old = new Date(Date.now() - 3600_000);
  utimesSync(join(root, NOTE), old, old);
  return { root, file: join(root, NOTE), done: () => rmSync(root, { recursive: true, force: true }) };
}
const read = (root: string) => {
  const r = readProjectBlock(root, NOTE);
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r;
};
/** Ce qui est hors du bloc, en octets : avant le contenu du bloc, et à partir du marqueur de fin. */
const outside = (bytes: Buffer) => {
  const s = bytes.toString("latin1");
  const a = s.indexOf("\n", s.indexOf("clark:portfolio:debut")) + 1;
  const b = s.lastIndexOf("\n", s.indexOf("<!-- clark:portfolio:fin")) + 1;
  return Buffer.concat([bytes.subarray(0, a), bytes.subarray(b)]);
};
const noTmpLeft = (root: string) => assert.deepEqual(readdirSync(join(root, "Clark", "Projets")), ["Portfolio.md"], "aucun fichier temporaire ne reste");

test("bloc de fiche : la mise à jour remplace seulement le contenu entre les marqueurs", () => {
  const v = vault();
  try {
    const before = readFileSync(v.file);
    const r = read(v.root);
    assert.equal(r.name, "portfolio");
    assert.equal(r.content, "## Point d'avancement\n\n- **6 décembre** · Ancien point.\n");
    const u = updateProjectBlock(v.root, NOTE, "## Point d'avancement\n\n- **8 décembre** · Nouveau point.\n", r.fingerprint);
    assert.equal(u.status, "updated", u.message);
    const after = readFileSync(v.file);
    assert.equal(read(v.root).content, "## Point d'avancement\n\n- **8 décembre** · Nouveau point.\n");
    assert.ok(outside(after).equals(outside(before)), "hors du bloc : mêmes octets");
    assert.equal(u.status === "updated" && u.fingerprint, fingerprintOf(after));
    assert.ok(statSync(v.file).mtimeMs > Date.now() - 60_000, "le fichier a bien été réécrit");
    noTmpLeft(v.root);
  } finally {
    v.done();
  }
});

test("bloc de fiche : répéter la même mise à jour n'écrit rien, la date de modification ne bouge pas", () => {
  const v = vault();
  try {
    const content = "## Point d'avancement\n\n- **8 décembre** · Nouveau point.";
    const first = updateProjectBlock(v.root, NOTE, content, read(v.root).fingerprint);
    assert.equal(first.status, "updated");
    const old = new Date(Date.now() - 3600_000);
    utimesSync(v.file, old, old);
    const stamp = statSync(v.file);
    const bytes = readFileSync(v.file);
    // Même contenu, avec ou sans fin de ligne finale : déjà à jour.
    for (const again of [content, `${content}\n`, `${content}\n\n`]) {
      const r = updateProjectBlock(v.root, NOTE, again, read(v.root).fingerprint);
      assert.equal(r.status, "unchanged", r.message);
      assert.match(r.message, /déjà à jour/);
    }
    const now = statSync(v.file);
    assert.equal(now.mtimeMs, stamp.mtimeMs, "date de modification inchangée");
    assert.equal(now.ino, stamp.ino, "même fichier (pas de renommage)");
    assert.ok(readFileSync(v.file).equals(bytes));
    noTmpLeft(v.root);
  } finally {
    v.done();
  }
});

test("bloc de fiche : notes personnelles préservées à l'octet près (CRLF, BOM, espaces, fin de fichier)", () => {
  const cases: [string, Buffer][] = [
    ["LF, sans fin de ligne finale", Buffer.from(fiche("\n"))],
    ["LF, plusieurs fins de ligne finales", Buffer.from(fiche("\n", "\n\n\n"))],
    ["CRLF", Buffer.from(fiche("\r\n", "\r\n"))],
    ["BOM UTF-8", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(fiche())])],
    // Un octet invalide en UTF-8 hors du bloc : un aller-retour texte le remplacerait par U+FFFD.
    ["octet non UTF-8 hors du bloc", Buffer.concat([Buffer.from(fiche("\n", "\n")), Buffer.from([0xff, 0x0a])])],
  ];
  for (const [label, bytes] of cases) {
    const v = vault(bytes);
    try {
      const crlf = label === "CRLF";
      const u = updateProjectBlock(v.root, NOTE, "Ligne 1\nLigne 2\r\nLigne 3", read(v.root).fingerprint);
      assert.equal(u.status, "updated", `${label} : ${u.message}`);
      const after = readFileSync(v.file);
      assert.ok(outside(after).equals(outside(bytes)), `${label} : hors du bloc, mêmes octets`);
      // Le bloc prend les fins de ligne de la note.
      const eol = crlf ? "\r\n" : "\n";
      assert.ok(after.includes(Buffer.from(`<!-- clark:portfolio:debut -->${eol}Ligne 1${eol}Ligne 2${eol}Ligne 3${eol}<!-- clark:portfolio:fin -->`)), `${label} : bloc aux fins de ligne de la note`);
      if (crlf) assert.ok(!/(?<!\r)\n/.test(after.toString("latin1")), "CRLF : aucune fin de ligne LF seule");
    } finally {
      v.done();
    }
  }
});

test("bloc de fiche : marqueurs absents, en double ou mal ordonnés → refus clair, rien n'est écrit", () => {
  const start = "<!-- clark:portfolio:debut -->";
  const end = "<!-- clark:portfolio:fin -->";
  const cases: [string, string, RegExp][] = [
    ["absents", fiche().replace(`${start}\n`, "").replace(`${end}\n`, ""), /pas de marqueurs/],
    ["début absent", fiche().replace(`${start}\n`, ""), /marqueur de début absent/],
    ["fin absente", fiche().replace(`${end}\n`, ""), /marqueur de fin absent/],
    ["début en double", fiche().replace(start, `${start}\nx\n${start}`), /en double/],
    ["fin en double", fiche().replace(end, `${end}\n${end}`), /en double/],
    ["paire en double", `${fiche()}\n${start}\nautre\n${end}\n`, /en double/],
    ["mauvais ordre", fiche().replace(start, "@@").replace(end, start).replace("@@", end), /mauvais ordre/],
    ["pas seul sur sa ligne", fiche().replace(start, `Texte ${start}`), /seul sur sa ligne/],
    ["deux blocs sans nom choisi", `${fiche()}\n<!-- clark:autre:debut -->\nx\n<!-- clark:autre:fin -->\n`, /plusieurs blocs/],
  ];
  for (const [label, text, error] of cases) {
    const v = vault(text);
    try {
      const before = readFileSync(v.file);
      const stamp = statSync(v.file).mtimeMs;
      const r = readProjectBlock(v.root, NOTE);
      assert.ok("error" in r && error.test(r.error), `${label} : lecture refusée (${"error" in r ? r.error : "acceptée"})`);
      const u = updateProjectBlock(v.root, NOTE, "nouveau", fingerprintOf(before));
      assert.equal(u.status, "refused", `${label} : ${u.message}`);
      assert.match(u.message, error);
      assert.match(u.message, /Rien n'est écrit/);
      assert.ok(readFileSync(v.file).equals(before), `${label} : note intacte`);
      assert.equal(statSync(v.file).mtimeMs, stamp, `${label} : date inchangée`);
      noTmpLeft(v.root);
    } finally {
      v.done();
    }
  }
  // Avec deux blocs, nommer celui qu'on veut suffit.
  const v = vault(`${fiche()}\n<!-- clark:autre:debut -->\nx\n<!-- clark:autre:fin -->\n`);
  try {
    const fp = fingerprintOf(readFileSync(v.file));
    assert.equal(updateProjectBlock(v.root, NOTE, "y", fp, { block: "autre" }).status, "updated");
    assert.match(readFileSync(v.file, "utf8"), /- \*\*6 décembre\*\* · Ancien point\.\n<!-- clark:portfolio:fin -->[\s\S]*<!-- clark:autre:debut -->\ny\n<!-- clark:autre:fin -->/);
  } finally {
    v.done();
  }
});

test("bloc de fiche : la note a changé depuis la lecture → conflit, rien n'est écrit, relire puis réessayer", () => {
  const v = vault();
  try {
    const r = read(v.root);
    // Camille ajoute une ligne dans ses notes personnelles, dans Obsidian, après la lecture de Clark.
    const edited = `${readFileSync(v.file, "utf8")}\nAjout de Camille.`;
    writeFileSync(v.file, edited);
    const u = updateProjectBlock(v.root, NOTE, "Mise à jour de Clark", r.fingerprint);
    assert.equal(u.status, "conflict", u.message);
    assert.match(u.message, /a changé depuis ta lecture/);
    assert.match(u.message, /Relis la note/);
    assert.equal(readFileSync(v.file, "utf8"), edited, "l'ajout de Camille est intact");
    // Relire, puis réessayer avec la nouvelle empreinte : passe, et garde l'ajout.
    const again = updateProjectBlock(v.root, NOTE, "Mise à jour de Clark", read(v.root).fingerprint);
    assert.equal(again.status, "updated", again.message);
    assert.match(readFileSync(v.file, "utf8"), /<!-- clark:portfolio:debut -->\nMise à jour de Clark\n<!-- clark:portfolio:fin -->[\s\S]*\nAjout de Camille\.$/);
    noTmpLeft(v.root);
  } finally {
    v.done();
  }
});

test("bloc de fiche : Obsidian écrit pendant que Clark prépare son écriture → conflit, son écriture est gardée", () => {
  // Même taille, même contenu de bloc : seule la date et le contenu hors bloc changent.
  for (const obsidian of [(f: string) => writeFileSync(f, readFileSync(f, "utf8").replace("idée en vrac", "IDÉE EN VRAC")), (f: string) => writeFileSync(f, readFileSync(f))]) {
    const v = vault();
    try {
      let written = "";
      const u = updateProjectBlock(v.root, NOTE, "Mise à jour de Clark", read(v.root).fingerprint, {
        hooks: {
          beforeFinalCheck: (f) => {
            obsidian(f);
            written = readFileSync(f, "utf8");
          },
        },
      });
      assert.equal(u.status, "conflict", u.message);
      assert.match(u.message, /modifiée pendant que j'écrivais/);
      assert.equal(readFileSync(v.file, "utf8"), written, "la version d'Obsidian n'est pas écrasée");
      noTmpLeft(v.root);
    } finally {
      v.done();
    }
  }
});

test("bloc de fiche : mêmes règles d'accès que vault_write (Clark/ seulement, pas la Mémoire, une écriture soumise à l'accord)", () => {
  const v = vault();
  try {
    mkdirSync(join(v.root, "Perso"));
    mkdirSync(join(v.root, "Clark", "Mémoire"));
    for (const rel of ["Perso/Portfolio.md", "Clark/Mémoire/Portfolio.md"]) {
      writeFileSync(join(v.root, rel), fiche());
      const u = updateProjectBlock(v.root, rel, "x", fingerprintOf(readFileSync(join(v.root, rel))));
      assert.equal(u.status, "refused", rel);
      assert.equal(readFileSync(join(v.root, rel), "utf8"), fiche(), `${rel} intacte`);
    }
    assert.equal(updateProjectBlock(v.root, "../dehors.md", "x", "0").status, "refused");
    assert.equal(updateProjectBlock(v.root, "Clark/Projets/Inconnue.md", "x", "0").status, "refused");
    assert.equal(updateProjectBlock(v.root, NOTE, "<!-- clark:portfolio:fin -->", read(v.root).fingerprint).status, "refused", "pas de marqueur dans le contenu");
    // Par son simple nom, comme vault_read ; mais un nom porté par plusieurs notes n'est pas deviné.
    const ambiguous = updateProjectBlock(v.root, "Portfolio", "par le nom", read(v.root).fingerprint);
    assert.equal(ambiguous.status, "refused");
    assert.match(ambiguous.message, /plusieurs notes/);
    rmSync(join(v.root, "Perso"), { recursive: true });
    rmSync(join(v.root, "Clark", "Mémoire"), { recursive: true });
    assert.equal(updateProjectBlock(v.root, "Portfolio", "par le nom", read(v.root).fingerprint).status, "updated");
    // Une écriture : refusée en lecture seule, soumise à l'accord pour un agent perso, comme vault_write.
    assert.equal(effectOf("mcp__memory__vault_update_block"), "write");
    assert.deepEqual(stepView("mcp__memory__vault_update_block", JSON.stringify({ note: "Clark/Projets/Portfolio" })), { kind: "coffre", text: "met à jour son bloc dans la note « Clark/Projets/Portfolio »" });
  } finally {
    v.done();
  }
});

test("bloc de fiche par les outils : vault_read donne l'empreinte, vault_update_block écrit, la lecture seule refuse", async () => {
  const v = vault();
  const saved = process.env.CLARK_OBSIDIAN_VAULT;
  process.env.CLARK_OBSIDIAN_VAULT = v.root;
  const store = new Store(":memory:");
  try {
    const shown = await memoryTools(store, { taskId: () => 1, writeRefusal: () => null }).vault_read.run({ note: "Portfolio" });
    const empreinte = shown.match(/Bloc tenu par Clark : clark:portfolio \(empreinte ([0-9a-f]{16})/)?.[1];
    assert.ok(empreinte, shown);
    const before = readFileSync(v.file);
    const ro = memoryTools(store, { taskId: () => 1, writeRefusal: () => "Refusé : lecture seule." });
    await assert.rejects(async () => ro.vault_update_block.run({ note: NOTE, content: "x", empreinte }), /lecture seule/);
    assert.ok(readFileSync(v.file).equals(before), "lecture seule : note intacte");
    const rw = memoryTools(store, { taskId: () => 1, writeRefusal: () => null });
    assert.match(await rw.vault_update_block.run({ note: NOTE, content: "Par l'outil", empreinte }), /mis à jour/);
    assert.match(await rw.vault_update_block.run({ note: NOTE, content: "Encore", empreinte }), /Conflit/, "ancienne empreinte : conflit");
  } finally {
    if (saved === undefined) delete process.env.CLARK_OBSIDIAN_VAULT;
    else process.env.CLARK_OBSIDIAN_VAULT = saved;
    store.db.close();
    v.done();
  }
});
