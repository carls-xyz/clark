import assert from "node:assert/strict";
import { test } from "node:test";
import { appScript } from "../src/gateway/web.ts";

// Les fonctions pures de 31-bulles.js, sorties du script de l'interface.
function bubbles(stored: string | null) {
  const script = appScript();
  const code = script.slice(script.indexOf('const BUBBLE_KEY = "clark.bulles"'), script.indexOf("const BUBBLE_PROPS"));
  assert.ok(code.length > 100, "le code des bulles est introuvable dans /app.js");
  const localStorage = { getItem: () => stored };
  return new Function("localStorage", `${code}; return { readBubbles, readableInk, blendOver, parseColor, contrastRatio, BUBBLE_COLORS, BUBBLE_HEX, BUBBLE_ALPHA };`)(localStorage);
}

test("Bulles : chaque teinte, à chaque opacité permise, garde un texte lisible en clair et en sombre", () => {
  const b = bubbles(null);
  // Fonds de page et teintes dépendant du thème, tels que dans app.css.
  const themes = {
    clair: { page: "#f6f5f2", accent: "#2448c4", neutre: ["#eeece7", "#fdfcfa"] },
    sombre: { page: "#141412", accent: "#3a5fe0", neutre: ["#24231f", "#1b1a18"] },
  };
  for (const [name, t] of Object.entries(themes)) {
    const colors = [t.accent, ...t.neutre, ...Object.values(b.BUBBLE_HEX), "#808080", "#767676", "#ffff00", "#000000", "#ffffff"];
    for (const hex of colors)
      for (let alpha = b.BUBBLE_ALPHA[0]; alpha <= b.BUBBLE_ALPHA[1]; alpha += 5) {
        const seen = b.blendOver(b.parseColor(hex), b.parseColor(t.page), alpha / 100);
        const ink = b.readableInk(seen);
        const ratio = b.contrastRatio(b.parseColor(ink), seen);
        assert.ok(ratio >= 4.5, `${name} ${hex} à ${alpha} % : ${ink} ne fait que ${ratio.toFixed(2)}:1`);
      }
  }
});

test("Bulles : une valeur abîmée ou hors bornes retombe sur celle de départ", () => {
  assert.deepEqual(bubbles(null).readBubbles(), { toi: { color: "accent", alpha: 100 }, clark: { color: "neutre", alpha: 100 }, radius: 12, gap: 20 });
  assert.deepEqual(bubbles("pas du json").readBubbles().toi, { color: "accent", alpha: 100 });
  const odd = bubbles(JSON.stringify({ toi: { color: "url(x)", alpha: 5 }, clark: { color: "#A1B2C3", alpha: 250 }, radius: -4, gap: "beaucoup" })).readBubbles();
  assert.deepEqual(odd, { toi: { color: "accent", alpha: 40 }, clark: { color: "#a1b2c3", alpha: 100 }, radius: 0, gap: 20 });
});
