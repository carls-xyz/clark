import assert from "node:assert/strict";
import { test } from "node:test";
import { analyser, AIDES_ASSERT, type Constat } from "../scripts/tests-creux.ts";

const ENTETE = `import assert from "node:assert/strict";\nimport { test } from "node:test";\n`;
const regles = (cs: Constat[]) => cs.map((c) => `${c.regle}@${c.ligne}`);

test("tests creux : AIDES_ASSERT contient waitFor (test/_wait.ts asserte)", () => {
  assert.deepEqual([...AIDES_ASSERT], ["waitFor"]);
});

test("sans-assert : un test sans assertion est signalé, avec ligne, extrait et aidesImportees vide", () => {
  const cs = analyser(`${ENTETE}test("vide", () => {\n  const x = 1;\n});\n`, "test/a.test.ts");
  assert.deepEqual(cs, [{ fichier: "test/a.test.ts", ligne: 3, regle: "sans-assert", extrait: `test("vide", () => {`, aidesImportees: [] }]);
});

test("sans-assert : un test qui asserte n'est pas signalé (alias, import nommé, t.assert, it.only, options)", () => {
  const src = `import { strict as check } from "node:assert";\nimport { equal } from "node:assert";\nimport { test, it } from "node:test";\n` +
    `test("a", () => { check.ok(f()); });\n` +
    `test("b", { timeout: 5 }, () => { equal(f(), 2); });\n` +
    `it.only("c", (t) => { t.assert.ok(f()); });\n` +
    `test("d", () => { check.throws(() => f()); });\n`;
  assert.deepEqual(analyser(src, "test/b.test.ts"), []);
});

test("sans-assert : une aide locale qui asserte (même via un callback, récursivement, avec cycle) rend le test non creux", () => {
  const src = `${ENTETE}function verifier(v: number) { assert.equal(v, 2); }\n` +
    `const etape = (n: number): void => { if (n > 0) boucle(n - 1); else [1].forEach(() => verifier(n)); };\n` +
    `function boucle(n: number): void { etape(n); }\n` +
    `test("aide locale", () => { boucle(3); });\n` +
    `test("callback", () => { [2].forEach(verifier); });\n`;
  assert.deepEqual(analyser(src, "test/c.test.ts"), []);
});

test("sans-assert : une aide importée non listée laisse le test signalé, avec son nom", () => {
  const src = `${ENTETE}import { controler } from "./aides.ts";\nimport * as outils from "./outils.ts";\n` +
    `test("importée", async () => { await controler(1); outils.verifier(2); });\n`;
  const cs = analyser(src, "test/d.test.ts");
  assert.equal(cs.length, 1);
  assert.equal(cs[0]!.regle, "sans-assert");
  assert.deepEqual(cs[0]!.aidesImportees, ["controler", "outils.verifier"]);
});

test("sans-assert : une aide listée dans AIDES_ASSERT compte comme assertion", () => {
  const src = `${ENTETE}import { waitFor } from "./_wait.ts";\ntest("attend", async () => { await waitFor(() => true); });\n`;
  assert.deepEqual(analyser(src, "test/e.test.ts"), []);
});

test("sans-assert : describe est traversé, chaque corps est analysé à part (parent et t.test imbriqué)", () => {
  const src = `${ENTETE}import { describe, it } from "node:test";\n` +
    `describe("groupe", () => {\n  it("creux", () => {});\n  it("plein", () => { assert.ok(f()); });\n});\n` +
    `test("parent", async (t) => {\n  await t.test("enfant creux", () => {});\n  await t.test("enfant plein", () => { assert.ok(f()); });\n});\n` +
    `for (const n of [1, 2]) test(\`boucle \${n}\`, () => {});\n` +
    `const r = /x/; test("regex", () => { assert.ok(r.test("x")); });\n`;
  assert.deepEqual(regles(analyser(src, "test/f.test.ts")), ["sans-assert@5", "sans-assert@8", "sans-assert@9", "sans-assert@12"]);
});

test("assert-trivial : motifs signalés", () => {
  const src = `${ENTETE}test("a", () => { assert(true); });\n` +
    `test("b", () => { assert.ok(true); });\n` +
    `test("c", () => { assert.deepEqual(f( 1 ), f(1)); });\n` +
    `test("d", () => { assert.equal(null, f()); assert.equal(f(), 1); });\n` +
    `test("e", async () => {\n  const x = await f();\n  assert.ok(x);\n});\n` +
    `test("f", async () => {\n  let x;\n  x = await f();\n  assert(x);\n});\n`;
  assert.deepEqual(regles(analyser(src, "test/g.test.ts")), [
    "assert-trivial@3", "assert-trivial@4", "assert-trivial@5", "assert-trivial@6", "assert-trivial@9", "assert-trivial@14",
  ]);
});

test("assert-trivial : motifs non signalés", () => {
  const src = `${ENTETE}test("a", () => { assert.equal(f(), 1); assert.deepEqual(f(1), f(2)); });\n` +
    `test("b", async () => {\n  const x = await f();\n  assert.ok(x);\n  assert.equal(x.n, 2);\n});\n` +
    `test("c", () => {\n  const x = 3;\n  assert.ok(x);\n});\n` +
    `test("d", () => { assert.fail("jamais"); });\n` +
    `test("e", () => { assert.throws(() => f(), /x/); });\n`;
  assert.deepEqual(analyser(src, "test/h.test.ts"), []);
});

test("saute-sans-raison : motifs signalés", () => {
  const src = `${ENTETE}test.skip("a", () => { assert.ok(f()); });\n` +
    `test.todo("b");\n` +
    `test("c", { skip: true }, () => { assert.ok(f()); });\n` +
    `test("d", { todo: true }, () => {});\n` +
    `test("e", { skip: "  " }, () => { assert.ok(f()); });\n` +
    `test("f", (t) => {\n  if (g()) return t.skip();\n  t.todo();\n  assert.ok(f());\n});\n`;
  assert.deepEqual(regles(analyser(src, "test/i.test.ts")), [
    "saute-sans-raison@3", "saute-sans-raison@4", "saute-sans-raison@5", "sans-assert@6", "saute-sans-raison@6", "saute-sans-raison@7", "saute-sans-raison@9", "saute-sans-raison@10",
  ]);
});

test("saute-sans-raison : une raison écrite (ou un saut conditionnel) n'est pas signalée", () => {
  const src = `${ENTETE}test("a", { skip: "réseau absent" }, () => { assert.ok(f()); });\n` +
    `test.skip("b", { skip: "en attente du correctif" }, () => { assert.ok(f()); });\n` +
    `test("c", { skip: !ok && "outil absent" }, () => { assert.ok(f()); });\n` +
    `test("d", (t) => {\n  if (g()) return t.skip("git indisponible");\n  assert.ok(f());\n});\n`;
  assert.deepEqual(analyser(src, "test/j.test.ts"), []);
});

test("extrait : première ligne de l'appel, 120 caractères au plus", () => {
  const nom = "x".repeat(200);
  const [c] = analyser(`${ENTETE}  test("${nom}", () => {\n});\n`, "test/k.test.ts");
  assert.equal(c!.extrait.length, 120);
  assert.ok(c!.extrait.startsWith(`test("xxx`));
});

test("une source qui ne se parse pas lève une erreur qui nomme le fichier", () => {
  assert.throws(() => analyser(`test("a", () => {`, "test/l.test.ts"), /test\/l\.test\.ts/);
});

test("imports renommés : le nom exporté compte (égalité renommée, assert par défaut et ok renommés)", () => {
  const src = `import check, { strictEqual as eq, ok as vrai } from "node:assert/strict";\nimport { test } from "node:test";\n` +
    `test("a", () => { eq(f( ), f()); });\n` +
    `test("b", async () => {\n  const x = await f();\n  check(x);\n});\n` +
    `test("c", () => {\n  const y = f();\n  vrai(y);\n});\n` +
    `test("d", () => { eq(f(), g()); });\n`;
  assert.deepEqual(regles(analyser(src, "test/m.test.ts")), ["assert-trivial@3", "assert-trivial@6", "assert-trivial@10"]);
});

test("sans-assert : un rappel nommé est résolu vers sa déclaration locale", () => {
  const src = `${ENTETE}const corps = () => {};\nconst plein = () => { assert.ok(f()); };\n` +
    `test("vide", corps);\ntest("plein", plein);\n`;
  assert.deepEqual(regles(analyser(src, "test/n.test.ts")), ["sans-assert@5"]);
});

test("sans-assert : une fonction déclarée mais jamais appelée ne compte pas ; deux aides homonymes sont résolues selon la portée", () => {
  const src = `${ENTETE}test("jamais appelée", () => {\n  const verifier = () => assert.ok(f());\n});\n` +
    `function bloc1() {\n  const aide = () => { assert.ok(f()); };\n  test("aide qui asserte", () => { aide(); });\n}\n` +
    `function bloc2() {\n  const aide = () => { f(); };\n  test("aide homonyme creuse", () => { aide(); });\n}\n`;
  assert.deepEqual(regles(analyser(src, "test/o.test.ts")), ["sans-assert@3", "sans-assert@12"]);
});

test("sous-test dans un rappel nommé : le parent et l'enfant sont analysés, chacun avec son constat", () => {
  const src = `${ENTETE}async function corps(t: any) {\n  await t.test("enfant", () => {});\n}\ntest("parent", corps);\n`;
  assert.deepEqual(regles(analyser(src, "test/p.test.ts")), ["sans-assert@4", "sans-assert@6"]);
});

test("t.assert.* ne compte que sur un contexte de test, pas sur un objet ordinaire", () => {
  const src = `${ENTETE}const journal = { assert: { info: (m: string) => m } };\n` +
    `test("objet ordinaire", () => { journal.assert.info("début"); });\n` +
    `test("contexte", (t) => { t.assert.ok(f()); });\n`;
  assert.deepEqual(analyser(src, "test/q.test.ts"), [
    { fichier: "test/q.test.ts", ligne: 4, regle: "sans-assert", extrait: `test("objet ordinaire", () => { journal.assert.info("début"); })`, aidesImportees: [] },
  ]);
});

test("assert-trivial : l'unique assertion du test, dans une aide locale, juste après const x = appel(...)", () => {
  const src = `${ENTETE}function verifier() { const x = f(); assert.ok(x); } test("a", () => { verifier(); });\n`;
  assert.deepEqual(analyser(src, "test/r.test.ts"), [
    { fichier: "test/r.test.ts", ligne: 3, regle: "assert-trivial", extrait: "assert.ok(x)" },
  ]);
});
