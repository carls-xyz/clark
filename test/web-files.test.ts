import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const web = join(import.meta.dirname, "..", "src", "web");
const files = ["app.css", "index.html", ...readdirSync(join(web, "app")).filter((f) => f.endsWith(".js")).map((f) => join("app", f))];

test("interface : aucun reste de conflit de fusion (<<<<<<<, |||||||, =======, >>>>>>>)", () => {
  for (const f of files) {
    const lines = readFileSync(join(web, f), "utf8").split("\n");
    const at = lines.findIndex((l) => /^(<{7}|\|{7}|={7}|>{7})( |$)/.test(l));
    assert.equal(at, -1, `${f}, ligne ${at + 1} : ${lines[at]}`);
  }
});

test("app.css : chaque accolade ouverte est fermée (une seule oubliée et tout ce qui suit est ignoré)", () => {
  const css = readFileSync(join(web, "app.css"), "utf8");
  const open: number[] = [];
  let line = 1;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\n") line++;
    else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      line += css.slice(i, end).split("\n").length - 1;
      i = end + 1;
    } else if (c === '"' || c === "'") i = css.indexOf(c, i + 1);
    else if (c === "{") open.push(line);
    else if (c === "}") assert.ok(open.pop() !== undefined, `accolade fermante en trop, ligne ${line}`);
  }
  assert.deepEqual(open, [], `accolade ouverte jamais fermée, ligne ${open.at(-1)}`);
});
