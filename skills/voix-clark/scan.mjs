#!/usr/bin/env node
// Compte les écarts de voix repérables dans les textes de Clark (voir SKILL.md). Ne lit que le texte
// visible : chaînes entre guillemets ou gabarits, et texte hors balises en HTML ; ignore les commentaires.
// Sortie 1 si un écart « à corriger » est trouvé, 0 sinon, 2 si un fichier est illisible.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const message = args.includes("--message");
const files = args.filter((a) => a !== "--message");
const DEFAULT = [...readdirSync("src/web/app").filter((f) => f.endsWith(".js")).sort().map((f) => join("src/web/app", f)), "src/web/index.html", "src/core/prompt.ts"];

const FIX = [
  ["vouvoiement", /\b(?:vous|votre|vos)\b/i],
  // Deux minuscules avant : les dessins en pixels des bonshommes (« ..XXXX... ») n'en ont jamais.
  ["trois points au lieu de « … »", /[a-zà-ÿ]{2}\.\.\.(?![.\w])/],
  ["point d'exclamation", /[A-Za-zÀ-ÿ»)] ?!(?![=\w])/],
  ["prénom écrit en dur", /\bCharles\b/],
  ["libellé de bouton avec un point final", /<button[^>]*>[^<]{2,60}\.<\/button>/],
];
const READ = [
  ["tiret cadratin", /—/],
  ["emoji", /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u],
  ["mot anglais d'interface", /\b(?:Loading|Cancel|Submit|Settings|Delete|Error|Success|Please)\b/],
];

/** Le texte visible d'une ligne de code : ses chaînes ; une ligne de commentaire ne compte pas. */
function visible(line, file) {
  if (message) return line;
  const t = line.trim();
  if (/^(\/\/|\*|\/\*|<!--)/.test(t)) return "";
  if (file.endsWith(".html")) return line.replace(/<!--.*?-->/g, "");
  const out = [];
  for (const m of line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out.join(" ");
}

let fix = 0;
const report = { fix: new Map(), read: new Map() };
const add = (bucket, name, where) => (report[bucket].get(name) ?? report[bucket].set(name, []).get(name)).push(where);

for (const file of files.length ? files : DEFAULT) {
  let text;
  try {
    text = file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8");
  } catch (err) {
    console.error(`illisible : ${file} (${err.message})`);
    process.exit(2);
  }
  // Un prénom n'est une faute que dans le code de Clark : une démo ou un test peut en avoir un.
  const inSrc = file.startsWith("src/");
  text.split("\n").forEach((line, i) => {
    const v = visible(line, file);
    if (!v) return;
    for (const [name, rx] of FIX) {
      if (name === "prénom écrit en dur" && !inSrc) continue;
      if (rx.test(name === "libellé de bouton avec un point final" ? line : v)) (add("fix", name, `${file}:${i + 1}`), fix++);
    }
    for (const [name, rx] of READ) if (rx.test(v)) add("read", name, `${file}:${i + 1}`);
  });
}

const show = (title, map) => {
  if (!map.size) return console.log(`${title} : rien`);
  console.log(`${title} :`);
  for (const [name, where] of map) console.log(`  ${name} (${where.length}) : ${where.slice(0, 8).join(", ")}${where.length > 8 ? `, … +${where.length - 8}` : ""}`);
};
show("À corriger", report.fix);
show("À relire", report.read);
process.exit(fix ? 1 : 0);
