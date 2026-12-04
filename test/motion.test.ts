import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// 39-mouvement.js avec un faux document : seuls les éléments nouveaux ou changés reçoivent data-enter.
function load() {
  const src = readFileSync(new URL("../src/web/app/39-mouvement.js", import.meta.url), "utf8");
  const page: { cards: any[]; bar: any; motion: string } = { cards: [], bar: null, motion: "full" };
  const document = {
    documentElement: { dataset: { get motion() { return page.motion; } } },
    querySelectorAll: (sel: string) => (sel.startsWith(".mission-card") ? page.cards : []),
    querySelector: () => null,
    getElementById: () => page.bar,
    addEventListener() {},
  };
  const run = new Function("document", `${src}; return { markMotion };`);
  return { page, ...(run(document) as { markMotion: () => void }) };
}

const card = (id: number, tone: string) => ({ dataset: { mission: String(id), tone } as Record<string, string> });

test("mouvement : rien au premier affichage, puis seulement ce qui apparaît ou change", () => {
  const { page, markMotion } = load();
  page.cards = [card(1, "wait")];
  markMotion();
  assert.equal(page.cards[0].dataset.enter, undefined, "le premier affichage ne rejoue rien");
  page.cards = [card(1, "wait"), card(2, "wait")];
  markMotion();
  assert.equal(page.cards[0].dataset.enter, undefined, "inchangée : pas d'animation à chaque mise à jour");
  assert.equal(page.cards[1].dataset.enter, "start", "nouvelle mission");
  page.cards = [card(1, "ok"), card(2, "wait")];
  markMotion();
  assert.equal(page.cards[0].dataset.enter, "change", "verdict changé");
  page.bar = { hidden: false, dataset: { key: "a:1|0|1" } as Record<string, string> };
  markMotion();
  assert.equal(page.bar.dataset.enter, "ask", "un accord attend");
});

test("mouvement réduit : aucun élément marqué, l'état affiché reste le même", () => {
  const { page, markMotion } = load();
  page.motion = "reduced";
  page.cards = [card(1, "wait")];
  markMotion();
  page.cards = [card(1, "ok"), card(2, "wait")];
  markMotion();
  assert.ok(page.cards.every((c) => c.dataset.enter === undefined));
});
