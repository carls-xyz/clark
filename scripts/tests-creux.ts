// Contrôle des tests creux : lit test/**/*.test.ts sans les exécuter, analyse leur AST
// (parseur de TypeScript 7, via son API JavaScript) et écrit sur la sortie standard une liste JSON
// de constats { fichier, ligne, regle, extrait }. Rien n'est corrigé : la liste se trie à part.
//
//   node scripts/tests-creux.ts > constats.json
//
// Règles : sans-assert (aucune assertion dans le test), assert-trivial (assertion qui ne peut pas
// échouer ou presque), saute-sans-raison (skip / todo sans raison écrite).

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { API } from "typescript/unstable/sync";
import { createVirtualFileSystem } from "typescript/unstable/fs";
import { SyntaxKind } from "typescript/unstable/ast";
import type { Node, SourceFile, CallExpression, Expression, Block } from "typescript/unstable/ast";
import * as is from "typescript/unstable/ast/is";

/** Aides de test/ qui assertent réellement : leur appel compte comme une assertion. */
export const AIDES_ASSERT: readonly string[] = [
  "waitFor", // test/_wait.ts : assert.ok(check(), …) à la fin de l'attente
];

export type Regle = "sans-assert" | "assert-trivial" | "saute-sans-raison";
export type Constat = { fichier: string; ligne: number; regle: Regle; extrait: string; aidesImportees?: string[] };
export type ErreurFichier = { fichier: string; raison: string };

const MODULES_ASSERT = new Set(["node:assert", "node:assert/strict", "assert", "assert/strict"]);
const MODULES_TEST = new Set(["node:test", "test"]);
const EGALITES = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual"]);
/** Méthodes d'assertion dont le premier argument n'est pas une valeur testée. */
const SANS_VALEUR_TESTEE = new Set(["fail", "throws", "rejects", "doesNotThrow", "doesNotReject", "ifError"]);
const LONGUEUR_EXTRAIT = 120;

type Fonction = Node; // déclaration function, fonction fléchée ou expression function

type Contexte = {
  sf: SourceFile;
  fichier: string;
  /** Noms locaux liés à node:assert, vers le nom exporté ("default", "*" ou le nom de l'import nommé). */
  assertNoms: Map<string, string>;
  /** Noms locaux de test / it (et alias). */
  testNoms: Set<string>;
  describeNoms: Set<string>;
  /** Noms importés d'un autre fichier (hors node:assert et node:test). */
  importes: Set<string>;
  /** Espaces de noms importés d'un autre fichier (import * as x). */
  espacesImportes: Set<string>;
  /** Fonctions locales du fichier, par nom, avec la portée où elles sont visibles. */
  locales: Map<string, { f: Fonction; portee: Node }[]>;
  constats: Constat[];
  vus: Set<string>;
};

// ---------- Parseur ----------

/**
 * Parse plusieurs sources d'un coup (un seul processus du compilateur natif) et rend, pour chacune,
 * l'arbre ou l'erreur de syntaxe. Le système de fichiers est virtuel : rien n'est lu sur le disque.
 */
function parser<T>(sources: readonly string[], traiter: (sf: SourceFile | undefined, erreur: string | undefined, i: number) => T): T[] {
  const nom = (i: number) => `/lot/f${i}.ts`;
  const fichiers: Record<string, string> = {
    "/lot/tsconfig.json": JSON.stringify({
      compilerOptions: { noLib: true, noResolve: true, types: [], allowImportingTsExtensions: true, noEmit: true },
      files: sources.map((_, i) => `f${i}.ts`),
    }),
  };
  sources.forEach((s, i) => (fichiers[nom(i)] = s));
  const api = new API({ cwd: "/lot", fs: createVirtualFileSystem(fichiers) });
  try {
    const snapshot = api.updateSnapshot({ openProject: "/lot/tsconfig.json" });
    const projet = snapshot.getProject("/lot/tsconfig.json");
    if (!projet) throw new Error("projet virtuel introuvable dans le compilateur");
    return sources.map((_, i) => {
      const sf = projet.program.getSourceFile(nom(i));
      if (!sf) return traiter(undefined, "fichier absent du programme", i);
      const diags = projet.program.getSyntacticDiagnostics(nom(i));
      if (diags.length > 0) {
        const d = diags[0]!;
        const message = d.text;
        const ligne = ligneDe(sf.text, d.pos);
        return traiter(undefined, `syntaxe, ligne ${ligne} : ${message}`, i);
      }
      return traiter(sf, undefined, i);
    });
  } finally {
    api.close();
  }
}

// ---------- Outils sur l'arbre ----------

function ligneDe(texte: string, pos: number): number {
  let n = 1;
  for (let i = 0; i < pos && i < texte.length; i++) if (texte.charCodeAt(i) === 10) n++;
  return n;
}

function enfants(n: Node): Node[] {
  const out: Node[] = [];
  n.forEachChild(
    (c) => {
      out.push(c);
      return undefined;
    },
    (arr) => {
      for (const c of arr) out.push(c);
      return undefined;
    },
  );
  return out;
}

function texte(n: Node, sf: SourceFile): string {
  return sf.text.slice(n.getStart(sf), n.getEnd());
}

/** Les nœuds sont des vues sur un tampon : on compare leur place, pas l'objet. */
const memeNoeud = (a: Node, b: Node) => a.kind === b.kind && a.pos === b.pos && a.end === b.end;

const sansEspaces = (s: string) => s.replace(/\s+/g, "");

function estFonction(n: Node | undefined): n is Fonction {
  return !!n && (is.isArrowFunction(n) || is.isFunctionExpression(n) || is.isFunctionDeclaration(n));
}

function corpsDe(f: Fonction): Node | undefined {
  return (f as unknown as { body?: Node }).body;
}

function premierParametre(f: Fonction): string | undefined {
  const params = (f as unknown as { parameters?: readonly Node[] }).parameters;
  const p = params?.[0] as unknown as { name?: Node } | undefined;
  return p?.name && is.isIdentifier(p.name) ? p.name.text : undefined;
}

function sansParentheses(e: Node): Node {
  let x = e;
  while (is.isParenthesizedExpression(x)) x = x.expression;
  return x;
}

function estLitteral(e: Node): boolean {
  const x = sansParentheses(e);
  if (is.isStringLiteral(x) || is.isNoSubstitutionTemplateLiteral(x) || is.isNumericLiteral(x) || is.isBigIntLiteral(x)) return true;
  if (x.kind === SyntaxKind.TrueKeyword || x.kind === SyntaxKind.FalseKeyword || x.kind === SyntaxKind.NullKeyword) return true;
  if (is.isPrefixUnaryExpression(x) && (is.isNumericLiteral(x.operand) || is.isBigIntLiteral(x.operand))) return true;
  return false;
}

/** Chaîne écrite en dur (littéral ou gabarit sans substitution), ou undefined. */
function chaineLitterale(e: Node): string | undefined {
  const x = sansParentheses(e);
  return is.isStringLiteral(x) || is.isNoSubstitutionTemplateLiteral(x) ? x.text : undefined;
}

function constater(ctx: Contexte, n: Node, regle: Regle, aides?: string[]): void {
  const debut = n.getStart(ctx.sf);
  const cle = `${debut}:${regle}`;
  if (ctx.vus.has(cle)) return;
  ctx.vus.add(cle);
  const premiere = ctx.sf.text.slice(debut, n.getEnd()).split(/\r?\n/)[0] ?? "";
  const c: Constat = { fichier: ctx.fichier, ligne: ligneDe(ctx.sf.text, debut), regle, extrait: premiere.slice(0, LONGUEUR_EXTRAIT) };
  if (regle === "sans-assert") c.aidesImportees = aides ?? [];
  ctx.constats.push(c);
}

// ---------- Imports et fonctions locales ----------

function lireImports(ctx: Contexte): void {
  for (const st of ctx.sf.statements) {
    if (!is.isImportDeclaration(st) || !is.isStringLiteral(st.moduleSpecifier)) continue;
    const clause = st.importClause;
    if (!clause || clause.phaseModifier === SyntaxKind.TypeKeyword) continue;
    const module = st.moduleSpecifier.text;
    const locaux: { local: string; importe: string }[] = [];
    let espace: string | undefined;
    if (clause.name) locaux.push({ local: clause.name.text, importe: "default" });
    const nb = clause.namedBindings;
    if (nb && is.isNamespaceImport(nb)) espace = nb.name.text;
    if (nb && is.isNamedImports(nb)) {
      for (const el of nb.elements) {
        if (el.isTypeOnly) continue;
        const importe = el.propertyName && is.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text;
        locaux.push({ local: el.name.text, importe });
      }
    }
    if (MODULES_ASSERT.has(module)) {
      for (const l of locaux) ctx.assertNoms.set(l.local, l.importe);
      if (espace) ctx.assertNoms.set(espace, "*");
    } else if (MODULES_TEST.has(module)) {
      for (const l of locaux) {
        if (l.importe === "test" || l.importe === "it" || l.importe === "default") ctx.testNoms.add(l.local);
        if (l.importe === "describe" || l.importe === "suite") ctx.describeNoms.add(l.local);
      }
    } else {
      for (const l of locaux) ctx.importes.add(l.local);
      if (espace) ctx.espacesImportes.add(espace);
    }
  }
}

function lireFonctionsLocales(ctx: Contexte): void {
  const ajouter = (nom: string, f: Fonction, decl: Node) => {
    const l = ctx.locales.get(nom) ?? [];
    l.push({ f, portee: porteeDe(decl) });
    ctx.locales.set(nom, l);
  };
  const visiter = (n: Node): void => {
    if (is.isFunctionDeclaration(n) && n.name) ajouter(n.name.text, n, n);
    if (is.isVariableDeclaration(n) && is.isIdentifier(n.name) && n.initializer) {
      const init = sansParentheses(n.initializer);
      if (estFonction(init)) ajouter(n.name.text, init, n);
    }
    for (const c of enfants(n)) visiter(c);
  };
  visiter(ctx.sf);
}

/** Bloc (ou fichier) qui contient une déclaration : là où son nom est visible. */
function porteeDe(decl: Node): Node {
  let p: Node | undefined = decl.parent;
  while (p && !is.isBlock(p) && !is.isSourceFile(p)) p = p.parent;
  return p ?? decl;
}

/** La fonction locale de ce nom visible depuis `depuis` : la déclaration de portée la plus proche. */
function resoudre(ctx: Contexte, nom: string, depuis: Node): Fonction | undefined {
  const pos = depuis.getStart(ctx.sf);
  let meilleure: { f: Fonction; portee: Node } | undefined;
  for (const c of ctx.locales.get(nom) ?? []) {
    if (pos < c.portee.pos || pos >= c.portee.end) continue;
    if (!meilleure || c.portee.end - c.portee.pos < meilleure.portee.end - meilleure.portee.pos) meilleure = c;
  }
  return meilleure?.f;
}

// ---------- Reconnaître tests et assertions ----------

type AppelTest = {
  appel: CallExpression;
  modificateur: "" | "only" | "skip" | "todo";
  options: Node | undefined;
  rappel: Fonction | undefined;
};

/** `test(...)`, `it(...)`, `.only/.skip/.todo`, et `t.test(...)` sur un contexte de test connu. */
function appelDeTest(ctx: Contexte, n: CallExpression, contextes: ReadonlySet<string>): AppelTest | undefined {
  const callee = n.expression;
  let modificateur: AppelTest["modificateur"] = "";
  let estTest = false;
  if (is.isIdentifier(callee) && ctx.testNoms.has(callee.text)) estTest = true;
  else if (is.isPropertyAccessExpression(callee) && is.isIdentifier(callee.expression) && is.isIdentifier(callee.name)) {
    const objet = callee.expression.text;
    const prop = callee.name.text;
    if (ctx.testNoms.has(objet) && (prop === "only" || prop === "skip" || prop === "todo")) {
      estTest = true;
      modificateur = prop;
    } else if (contextes.has(objet) && prop === "test") estTest = true;
  }
  if (!estTest) return undefined;
  const args = n.arguments;
  let rappel: Fonction | undefined;
  for (let i = args.length - 1; i >= 0; i--) {
    const a = sansParentheses(args[i]!);
    const nom = is.isIdentifier(a) ? a.text : undefined;
    const f = estFonction(a) ? a : nom !== undefined ? resoudre(ctx, nom, a) : undefined;
    if (f) {
      rappel = f;
      break;
    }
  }
  const options = args.find((a) => is.isObjectLiteralExpression(sansParentheses(a)));
  return { appel: n, modificateur, options: options ? sansParentheses(options) : undefined, rappel };
}

function estDescribe(ctx: Contexte, n: CallExpression): boolean {
  const c = n.expression;
  if (is.isIdentifier(c)) return ctx.describeNoms.has(c.text);
  return is.isPropertyAccessExpression(c) && is.isIdentifier(c.expression) && ctx.describeNoms.has(c.expression.text);
}

/** Nom de la méthode d'assertion appelée, "" pour un appel direct à assert(...), undefined si ce n'en est pas une. */
function methodeAssert(ctx: Contexte, n: CallExpression, contextes: ReadonlySet<string>): string | undefined {
  const c = n.expression;
  if (is.isIdentifier(c)) {
    const exporte = ctx.assertNoms.get(c.text);
    // l'export par défaut, l'espace de noms et `strict` sont eux-mêmes la fonction assert(...)
    if (exporte !== undefined) return exporte === "default" || exporte === "*" || exporte === "strict" ? "" : exporte;
    if (AIDES_ASSERT.includes(c.text)) return "aide";
    return undefined;
  }
  if (is.isPropertyAccessExpression(c) && is.isIdentifier(c.name)) {
    // t.assert.m(...) : seulement sur un contexte de test visible
    const objet = c.expression;
    if (is.isPropertyAccessExpression(objet) && is.isIdentifier(objet.name) && objet.name.text === "assert" && is.isIdentifier(objet.expression) && contextes.has(objet.expression.text)) {
      return c.name.text;
    }
    // racine de la chaîne : assert.x, assert.strict.x
    let racine: Node = objet;
    while (is.isPropertyAccessExpression(racine)) racine = racine.expression;
    if (is.isIdentifier(racine) && ctx.assertNoms.has(racine.text)) return c.name.text;
  }
  return undefined;
}

/** Fonctions locales à suivre : appelées, ou passées en argument, résolues selon la portée. */
function fonctionsReferencees(ctx: Contexte, n: CallExpression): Fonction[] {
  const out: Fonction[] = [];
  for (const x of [n.expression, ...n.arguments]) {
    const f = is.isIdentifier(x) ? resoudre(ctx, x.text, x) : undefined;
    if (f) out.push(f);
  }
  return out;
}

/** Une fonction écrite dans le corps ne compte que si elle est exécutée sur place : callback passé à un appel, ou appelée aussitôt. */
function estRappelEnPlace(f: Node): boolean {
  let p: Node | undefined = f.parent;
  while (p && is.isParenthesizedExpression(p)) p = p.parent;
  return !!p && (is.isCallExpression(p) || is.isNewExpression(p));
}

function nomImporte(ctx: Contexte, n: CallExpression): string | undefined {
  const c = n.expression;
  if (is.isIdentifier(c) && ctx.importes.has(c.text) && !AIDES_ASSERT.includes(c.text)) return c.text;
  if (is.isPropertyAccessExpression(c) && is.isIdentifier(c.expression) && ctx.espacesImportes.has(c.expression.text) && is.isIdentifier(c.name)) {
    return `${c.expression.text}.${c.name.text}`;
  }
  return undefined;
}

/** Assertions du corps même, et celles trouvées dans les aides locales suivies (nœuds gardés pour assert-trivial). */
type Bilan = { assertions: CallExpression[]; viaAides: CallExpression[]; importees: Set<string> };

/**
 * Parcourt un corps de test (sans entrer dans les sous-tests, analysés à part) et les fonctions
 * locales qu'il appelle, récursivement, avec une garde contre les cycles.
 */
function parcourirCorps(ctx: Contexte, corps: Node, contextes: ReadonlySet<string>, bilan: Bilan, suivies: Set<string>, direct: boolean): void {
  const visiter = (n: Node): void => {
    if (is.isCallExpression(n)) {
      const sous = appelDeTest(ctx, n, contextes);
      if (sous) return; // un sous-test est analysé à part, avec son propre corps
      const m = methodeAssert(ctx, n, contextes);
      if (m !== undefined) {
        if (direct) bilan.assertions.push(n);
        else bilan.viaAides.push(n);
      }
      const imp = nomImporte(ctx, n);
      if (imp) bilan.importees.add(imp);
      for (const f of fonctionsReferencees(ctx, n)) {
        const cle = `${f.pos}:${f.end}`;
        if (suivies.has(cle)) continue;
        suivies.add(cle);
        const b = corpsDe(f);
        if (b) parcourirCorps(ctx, b, contextes, bilan, suivies, false);
      }
    } else if (estFonction(n) && !estRappelEnPlace(n)) {
      return; // déclarée mais pas exécutée ici : suivie seulement si elle est appelée
    }
    for (const c of enfants(n)) visiter(c);
  };
  visiter(corps);
}

// ---------- Règles ----------

function verifierSaut(ctx: Contexte, t: AppelTest): void {
  if (t.modificateur === "skip" || t.modificateur === "todo") {
    const raison = t.options && valeurOption(t.options, t.modificateur);
    const s = raison && chaineLitterale(raison);
    if (s === undefined || s.trim() === "") constater(ctx, t.appel, "saute-sans-raison");
  }
  if (t.options) {
    for (const cle of ["skip", "todo"] as const) {
      const v = valeurOption(t.options, cle);
      if (!v) continue;
      const x = sansParentheses(v);
      const s = chaineLitterale(x);
      if (x.kind === SyntaxKind.TrueKeyword || (s !== undefined && s.trim() === "")) constater(ctx, t.appel, "saute-sans-raison");
    }
  }
}

function valeurOption(obj: Node, cle: string): Node | undefined {
  if (!is.isObjectLiteralExpression(obj)) return undefined;
  for (const p of obj.properties) {
    if (is.isPropertyAssignment(p) && (is.isIdentifier(p.name) || is.isStringLiteral(p.name)) && p.name.text === cle) return p.initializer;
  }
  return undefined;
}

/** t.skip() / t.todo() sans argument dans le corps d'un test. */
function verifierSautsInternes(ctx: Contexte, corps: Node, contexte: string): void {
  const visiter = (n: Node): void => {
    if (is.isCallExpression(n) && n.arguments.length === 0) {
      const c = n.expression;
      if (is.isPropertyAccessExpression(c) && is.isIdentifier(c.expression) && c.expression.text === contexte && is.isIdentifier(c.name)) {
        if (c.name.text === "skip" || c.name.text === "todo") constater(ctx, n, "saute-sans-raison");
      }
    }
    for (const e of enfants(n)) visiter(e);
  };
  visiter(corps);
}

/** Motifs triviaux sur un appel d'assertion pris seul. */
function verifierTrivial(ctx: Contexte, n: CallExpression, contextes: ReadonlySet<string>): void {
  const m = methodeAssert(ctx, n, contextes);
  if (m === undefined || m === "aide" || SANS_VALEUR_TESTEE.has(m)) return;
  const args = n.arguments;
  if (args.length === 0) return;
  if (estLitteral(args[0]!)) return constater(ctx, n, "assert-trivial");
  if (EGALITES.has(m) && args.length >= 2 && sansEspaces(texte(args[0]!, ctx.sf)) === sansEspaces(texte(args[1]!, ctx.sf))) {
    constater(ctx, n, "assert-trivial");
  }
}

/** L'unique assertion est assert(x) / assert.ok(x), juste après `const x = appel(...)` ou `x = await appel(...)`. */
function verifierOkApresAppel(ctx: Contexte, n: CallExpression, contextes: ReadonlySet<string>): void {
  const m = methodeAssert(ctx, n, contextes);
  if (m !== "" && m !== "ok") return;
  const x = n.arguments[0];
  if (!x || !is.isIdentifier(x)) return;
  const instr = n.parent;
  if (!instr || !is.isExpressionStatement(instr) || !memeNoeud(sansParentheses(instr.expression), n)) return;
  const bloc = instr.parent;
  if (!bloc || !is.isBlock(bloc)) return;
  const liste = (bloc as Block).statements;
  const i = liste.findIndex((s) => memeNoeud(s, instr));
  const avant = i > 0 ? liste[i - 1] : undefined;
  if (!avant) return;
  const estAppel = (e: Expression | undefined, awaitExige: boolean): boolean => {
    if (!e) return false;
    let v: Node = sansParentheses(e);
    if (is.isAwaitExpression(v)) v = sansParentheses(v.expression);
    else if (awaitExige) return false;
    return is.isCallExpression(v);
  };
  if (is.isVariableStatement(avant)) {
    const ok = avant.declarationList.declarations.some((d) => is.isIdentifier(d.name) && d.name.text === x.text && estAppel(d.initializer, false));
    if (ok) constater(ctx, n, "assert-trivial");
  } else if (is.isExpressionStatement(avant)) {
    const b = sansParentheses(avant.expression);
    if (is.isBinaryExpression(b) && b.operatorToken.kind === SyntaxKind.EqualsToken && is.isIdentifier(b.left) && b.left.text === x.text && estAppel(b.right, true)) {
      constater(ctx, n, "assert-trivial");
    }
  }
}

function analyserTest(ctx: Contexte, t: AppelTest, contextes: ReadonlySet<string>): void {
  verifierSaut(ctx, t);
  if (!t.rappel) return;
  const corps = corpsDe(t.rappel);
  if (!corps) return;
  const nomContexte = premierParametre(t.rappel);
  if (nomContexte) verifierSautsInternes(ctx, corps, nomContexte);
  const bilan: Bilan = { assertions: [], viaAides: [], importees: new Set() };
  const ctxs = new Set(contextes);
  if (nomContexte) ctxs.add(nomContexte);
  parcourirCorps(ctx, corps, ctxs, bilan, new Set(), true);
  const toutes = [...bilan.assertions, ...bilan.viaAides];
  const total = toutes.length;
  if (total === 0) constater(ctx, t.appel, "sans-assert", [...bilan.importees].sort());
  // L'unique assertion du test, qu'elle soit dans son corps ou dans une aide locale qu'il appelle.
  if (total === 1) verifierOkApresAppel(ctx, toutes[0]!, ctxs);
}

function parcourirFichier(ctx: Contexte): void {
  // Rappels nommés déjà parcourus avec leur contexte de test (garde contre les cycles et les doublons).
  const rappelsVus = new Set<string>();
  const visiter = (n: Node, contextes: ReadonlySet<string>): void => {
    let suite = contextes;
    if (is.isCallExpression(n)) {
      const t = appelDeTest(ctx, n, contextes);
      if (t) {
        analyserTest(ctx, t, contextes);
        const nom = t.rappel && premierParametre(t.rappel);
        if (nom) suite = new Set([...contextes, nom]);
        // Rappel déclaré ailleurs (test("x", corps)) : on parcourt son corps avec le contexte du test,
        // pour y trouver les sous-tests t.test(...) et les t.assert.*.
        const r = t.rappel;
        if (r && (r.pos < n.pos || r.end > n.end)) {
          const cle = `${r.pos}:${r.end}`;
          const corps = corpsDe(r);
          if (corps && !rappelsVus.has(cle)) {
            rappelsVus.add(cle);
            visiter(corps, suite);
          }
        }
      } else if (!estDescribe(ctx, n)) {
        if (methodeAssert(ctx, n, contextes) !== undefined) verifierTrivial(ctx, n, contextes);
      }
    }
    for (const c of enfants(n)) visiter(c, suite);
  };
  visiter(ctx.sf, new Set());
}

function analyserArbre(sf: SourceFile, fichier: string): Constat[] {
  const ctx: Contexte = {
    sf,
    fichier,
    assertNoms: new Map(),
    testNoms: new Set(),
    describeNoms: new Set(),
    importes: new Set(),
    espacesImportes: new Set(),
    locales: new Map(),
    constats: [],
    vus: new Set(),
  };
  lireImports(ctx);
  if (ctx.testNoms.size === 0) ["test", "it"].forEach((n) => ctx.testNoms.add(n));
  if (ctx.describeNoms.size === 0) ctx.describeNoms.add("describe");
  lireFonctionsLocales(ctx);
  parcourirFichier(ctx);
  return trier(ctx.constats);
}

function trier(constats: Constat[]): Constat[] {
  return constats.sort((a, b) => (a.fichier < b.fichier ? -1 : a.fichier > b.fichier ? 1 : a.ligne - b.ligne || a.regle.localeCompare(b.regle)));
}

// ---------- API ----------

/** Constats d'un fichier. Lève une erreur si la source ne se parse pas. */
export function analyser(source: string, fichier: string): Constat[] {
  const [r] = analyserLot([{ source, fichier }]);
  if (!r) throw new Error("analyse vide");
  if (r.erreur) throw new Error(`${fichier} : ${r.erreur}`);
  return r.constats;
}

/** Plusieurs fichiers d'un coup, sans s'arrêter sur un fichier illisible. */
export function analyserLot(entrees: readonly { source: string; fichier: string }[]): { fichier: string; constats: Constat[]; erreur?: string }[] {
  if (entrees.length === 0) return [];
  return parser(
    entrees.map((e) => e.source),
    (sf, erreur, i) => {
      const fichier = entrees[i]!.fichier;
      if (!sf) return { fichier, constats: [], erreur: erreur ?? "inconnue" };
      try {
        return { fichier, constats: analyserArbre(sf, fichier) };
      } catch (err) {
        return { fichier, constats: [], erreur: `analyse : ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  );
}

// ---------- Ligne de commande ----------

function fichiersDeTest(racine: string): string[] {
  const dossier = join(racine, "test");
  return (readdirSync(dossier, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => relative(racine, join(dossier, f)).split(sep).join("/"))
    .sort();
}

function principal(): void {
  const racine = join(dirname(fileURLToPath(import.meta.url)), "..");
  const entrees: { source: string; fichier: string }[] = [];
  const erreurs: ErreurFichier[] = [];
  for (const fichier of fichiersDeTest(racine)) {
    try {
      entrees.push({ fichier, source: readFileSync(join(racine, fichier), "utf8") });
    } catch (err) {
      erreurs.push({ fichier, raison: `lecture : ${err instanceof Error ? err.message : String(err)}` });
    }
  }
  const constats: Constat[] = [];
  for (const r of analyserLot(entrees)) {
    if (r.erreur) erreurs.push({ fichier: r.fichier, raison: r.erreur });
    else constats.push(...r.constats);
  }
  trier(constats);
  process.stdout.write(JSON.stringify(constats, null, 2) + "\n");
  const parRegle: Record<Regle, number> = { "sans-assert": 0, "assert-trivial": 0, "saute-sans-raison": 0 };
  for (const c of constats) parRegle[c.regle]++;
  process.stderr.write(`${entrees.length} fichiers analysés, ${constats.length} constats\n`);
  for (const [regle, n] of Object.entries(parRegle)) process.stderr.write(`  ${regle} : ${n}\n`);
  if (erreurs.length > 0) {
    process.stderr.write(`${erreurs.length} fichier(s) impossible(s) à lire ou à parser :\n`);
    for (const e of erreurs) process.stderr.write(`  ${e.fichier} : ${e.raison}\n`);
  }
}

if (import.meta.main) {
  try {
    principal();
  } catch (err) {
    process.stderr.write(`tests-creux : échec du script : ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
