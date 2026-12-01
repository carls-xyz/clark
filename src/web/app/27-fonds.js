// ── Fonds ASCII : un dessin en caractères derrière les pages, au choix dans Réglages › Apparence ──
// Fixe (aucune animation), dessiné une fois puis à chaque changement de taille ou de thème. Gardé sur cet appareil.

const BG_KEY = "clark.fond";
const BG_LEVEL_KEY = "clark.fond.intensite";
const BG_IMAGE_KEY = "clark.fond.image";
const BG_COLOR_KEY = "clark.fond.couleur";
// La couleur du dessin : « neutre » suit le texte ; les autres sont des teintes douces, lisibles en clair comme en sombre.
const BG_COLORS = [
  ["neutre", "Neutre"],
  ["accent", "Accent"],
  ["ambre", "Ambre"],
  ["corail", "Corail"],
  ["mousse", "Mousse"],
  ["sarcelle", "Sarcelle"],
  ["cobalt", "Cobalt"],
  ["lilas", "Lilas"],
];
const BG_CHOICES = [
  ["uni", "Uni"],
  ["montagnes", "Montagnes"],
  ["code", "Code"],
  ["ocean", "Océan"],
  ["ciel", "Ciel étoilé"],
  ["image", "Ton image"],
];
const BG_RAMP = " .:-=+*#%@"; // du plus clair au plus dense

const bgRead = (key, fallback) => {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
};
const bgWrite = (key, value) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

/** Hasard reproductible : le même fond à chaque ouverture. */
function bgRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Une ligne de crête douce : une somme de sinus aux phases tirées une fois. */
function bgRidge(rand, waves = 4) {
  const parts = Array.from({ length: waves }, (_, i) => ({ f: (0.6 + rand()) * 2 ** i * 0.012, p: rand() * 6.28, a: 1 / 2 ** i }));
  const total = parts.reduce((n, w) => n + w.a, 0);
  return (x) => parts.reduce((n, w) => n + w.a * Math.sin(x * w.f + w.p), 0) / total;
}

const BG_DRAW = {
  montagnes(cols, rows, rand) {
    // Trois chaînes, de la plus lointaine à la plus proche : des pics pointus (pentes droites),
    // la neige sur les sommets, le versant gauche éclairé, l'autre dans l'ombre.
    const chain = (count, minTop, maxTop, floor, ramps) => ({
      floor: floor * rows,
      ramps,
      peaks: Array.from({ length: count }, () => ({ c: rand() * cols * 1.1 - cols * 0.05, h: (minTop + rand() * (maxTop - minTop)) * rows, s: 0.35 + rand() * 0.35 })),
    });
    const layers = [
      chain(Math.max(3, Math.round(cols / 45)), 0.12, 0.3, 0.6, { lit: ".:-", shade: " .:" }),
      chain(Math.max(3, Math.round(cols / 35)), 0.28, 0.45, 0.75, { lit: "%#*+=-:", shade: ":-=+" }),
      chain(Math.max(3, Math.round(cols / 28)), 0.5, 0.66, 0.88, { lit: "@%#*+=", shade: "-=+*#" }),
    ];
    const at = (L, x) => {
      let top = L.floor;
      let side = 1;
      for (const p of L.peaks) {
        const t = p.h + Math.abs(x - p.c) * p.s;
        if (t < top) {
          top = t;
          side = x < p.c ? -1 : 1;
        }
      }
      return { top, side };
    };
    const trees = Array.from({ length: cols }, () => (rand() < 0.75 ? 1 + Math.floor(rand() * 4) : 0));
    const out = [];
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        // La forêt, devant tout : des sapins serrés au pied de la montagne.
        const tree = trees[x];
        if (y >= rows - 1 || (tree && y >= rows - 1 - tree)) {
          line += y >= rows - 1 ? "#" : y === rows - 1 - tree ? "^" : "A";
          continue;
        }
        let ch = null;
        for (let l = layers.length - 1; l >= 0; l--) {
          const L = layers[l];
          const { top, side } = at(L, x);
          if (y < top) continue;
          const depth = y - top;
          const snow = top < rows * (0.32 + l * 0.12) && depth < 2 + l;
          const ramp = side < 0 ? L.ramps.lit : L.ramps.shade;
          if (snow) ch = side < 0 ? L.ramps.lit[0] : L.ramps.lit[1] ?? L.ramps.lit[0];
          else ch = ramp[Math.min(ramp.length - 1, Math.floor(depth / 3 + rand() * 1.5))];
          break;
        }
        if (ch === null) ch = rand() < 0.01 ? (rand() < 0.3 ? "*" : ".") : " ";
        line += ch;
      }
      out.push(line);
    }
    return out.join("\n");
  },

  code(cols, rows, rand) {
    const glyphs = "abcdefghijklmnopqrstuvwxyz0123456789{}[]()<>=+-*/#$%&@!?;:_";
    const wave = bgRidge(rand, 3);
    const out = [];
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        // Dense en haut à gauche, qui s'éclaircit vers le bas et la droite, par bandes.
        const p = 0.92 * (1 - y / rows) ** 1.1 * (0.55 + 0.45 * wave(x * 2 + y)) * (1 - 0.35 * (x / cols));
        line += rand() < p ? glyphs[Math.floor(rand() * glyphs.length)] : " ";
      }
      out.push(line);
    }
    return out.join("\n");
  },

  ocean(cols, rows, rand) {
    const horizon = Math.floor(rows * 0.45);
    const sun = { x: cols * 0.68, y: horizon - rows * 0.12, r: Math.max(4, rows * 0.1) };
    const out = [];
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        if (y < horizon) {
          // Le ciel : le soleil bas sur l'horizon, et quelques étoiles.
          const dx = (x - sun.x) * 0.5;
          const d = Math.hypot(dx, y - sun.y) / sun.r;
          line += d < 1 ? BG_RAMP[Math.min(9, 5 + Math.floor((1 - d) * 5))] : d < 1.25 ? "." : rand() < 0.008 ? "." : " ";
          continue;
        }
        // La mer : des vagues de plus en plus grandes en approchant.
        const near = (y - horizon) / (rows - horizon);
        const v = Math.sin(x * (0.35 - near * 0.22) + y * 1.7 + Math.sin(x * 0.05) * 3) + (rand() - 0.5) * 0.6;
        const glint = Math.abs(x - sun.x) < sun.r * (0.6 + near * 1.6) && rand() < 0.5 - near * 0.3;
        line += glint ? "=" : v > 0.75 ? "~" : v > 0.2 ? "-" : v > -0.4 ? "." : " ";
      }
      out.push(line);
    }
    return out.join("\n");
  },

  ciel(cols, rows, rand) {
    const moon = { x: cols * 0.78, y: rows * 0.24, r: Math.max(5, rows * 0.13) };
    const band = bgRidge(rand, 3);
    const out = [];
    for (let y = 0; y < rows; y++) {
      let line = "";
      for (let x = 0; x < cols; x++) {
        const dx = (x - moon.x) * 0.5;
        const d = Math.hypot(dx, y - moon.y) / moon.r;
        if (d < 1) {
          // La lune, éclairée par la gauche, avec quelques cratères.
          const light = 1 - Math.max(0, (dx / moon.r + 0.35) * 0.9);
          const crater = rand() < 0.08 ? -2 : 0;
          line += BG_RAMP[Math.max(1, Math.min(9, Math.round(light * 9) + crater))];
          continue;
        }
        // La Voie lactée en diagonale : plus d'étoiles près de la bande.
        const nearBand = Math.abs(y / rows - (0.15 + (x / cols) * 0.7 + band(x) * 0.08));
        const p = 0.008 + 0.3 * Math.exp(-((nearBand / 0.07) ** 2));
        const r = rand();
        line += r < p * 0.12 ? "*" : r < p * 0.35 ? "+" : r < p ? "." : " ";
      }
      out.push(line);
    }
    return out.join("\n");
  },
};

/** L'image choisie, redessinée en caractères à la taille de l'écran (recadrée pour le couvrir). */
function bgFromImage(cols, rows, img, dark) {
  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  // Une case de texte est deux fois plus haute que large : l'image est écrasée d'autant.
  const target = cols / (rows * 2);
  const ratio = img.width / img.height;
  let sw = img.width;
  let sh = img.height;
  if (ratio > target) sw = img.height * target;
  else sh = img.width / target;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, cols, rows);
  const px = ctx.getImageData(0, 0, cols, rows).data;
  const out = [];
  for (let y = 0; y < rows; y++) {
    let line = "";
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      const lum = (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
      // Thème sombre : l'encre est claire, les zones claires sont denses ; thème clair : l'inverse.
      const v = dark ? lum : 1 - lum;
      line += BG_RAMP[Math.min(9, Math.floor(v * 10))];
    }
    out.push(line);
  }
  return out.join("\n");
}

/** Un petit aperçu en caractères d'un fond, pour le choisir dans les Réglages. */
function fondThumb(choice) {
  if (choice === "uni") return "";
  if (choice === "image") return "   ┌──────┐\n   │ ton  │\n   │image │\n   └──────┘";
  // Peut être appelée avant que ce fichier ait fini de se charger (Réglages ouverts au démarrage).
  try {
    const draw = BG_DRAW[choice];
    return draw ? draw(30, 10, bgRandom(7 + choice.length * 131)) : "";
  } catch {
    return "";
  }
}

let bgImage = null; // l'image décodée, gardée tant que la page est ouverte
let bgImageSrc = "";

function bgIsDark() {
  const t = document.documentElement.dataset.theme;
  return t ? t === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function bgLayer() {
  let pre = document.getElementById("ascii-bg");
  if (!pre) {
    pre = document.createElement("pre");
    pre.id = "ascii-bg";
    pre.className = "ascii-bg";
    pre.setAttribute("aria-hidden", "true");
    document.body.prepend(pre);
  }
  return pre;
}

async function renderBackground() {
  const choice = bgRead(BG_KEY, "uni");
  const root = document.documentElement;
  root.dataset.fond = choice;
  root.dataset.fondIntensite = bgRead(BG_LEVEL_KEY, "discret");
  const color = bgRead(BG_COLOR_KEY, "neutre");
  if (color === "neutre") delete root.dataset.fondCouleur;
  else root.dataset.fondCouleur = color;
  const pre = bgLayer();
  if (choice === "uni") {
    pre.textContent = "";
    return;
  }
  // Taille d'une case : mesurée avec la police du fond.
  pre.textContent = "";
  const probe = document.createElement("span");
  probe.textContent = "MMMMMMMMMM";
  pre.append(probe);
  const box = probe.getBoundingClientRect();
  probe.remove();
  const cw = box.width / 10 || 7;
  const ch = box.height || 12;
  const cols = Math.ceil(window.innerWidth / cw) + 1;
  const rows = Math.ceil(window.innerHeight / ch) + 1;
  if (choice === "image") {
    const src = bgRead(BG_IMAGE_KEY, "");
    if (!src) {
      pre.textContent = "";
      return;
    }
    if (src !== bgImageSrc) {
      bgImage = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });
      bgImageSrc = src;
    }
    pre.textContent = bgImage ? bgFromImage(cols, rows, bgImage, bgIsDark()) : "";
    return;
  }
  const draw = BG_DRAW[choice];
  pre.textContent = draw ? draw(cols, rows, bgRandom(7 + choice.length * 131)) : "";
}

/** Une image choisie dans le Finder : réduite (le stockage du navigateur est petit), puis gardée sur cet appareil. */
async function setBackgroundImage(file) {
  if (!file.type.startsWith("image/")) throw new Error("Ce fichier n'est pas une image");
  // Lu en data: (la politique de sécurité de la page refuse les adresses blob:).
  const raw = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Image illisible"));
    r.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("Image illisible"));
    i.src = raw;
  });
  const scale = Math.min(1, 480 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  const data = c.toDataURL("image/jpeg", 0.8);
  if (!bgWrite(BG_IMAGE_KEY, data)) throw new Error("Pas de place pour garder l'image sur cet appareil");
  bgWrite(BG_KEY, "image");
  await renderBackground();
}

let bgResize = 0;
window.addEventListener("resize", () => {
  clearTimeout(bgResize);
  bgResize = setTimeout(() => void renderBackground(), 150);
});
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => void renderBackground());
void renderBackground();
