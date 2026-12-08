// Le thème choisi dans Réglages, posé avant l'affichage (sinon la page clignote).
// Chaque thème est un thème d'Astryx : data-palette dit lequel (rien = neutral), data-theme dit clair ou sombre
// (rien = celui du Mac). Les couleurs sont dans app.css.
window.CLARK_THEMES = {
  system: { label: "Système", hint: "Neutral, clair ou sombre comme le Mac" },
  light: { label: "Clair", hint: "Neutral clair", theme: "light" },
  dark: { label: "Sombre", hint: "Neutral sombre", theme: "dark" },
  "stone-light": { label: "Pierre claire", hint: "Stone clair : tons pierre et ardoise", theme: "light", palette: "stone" },
  "stone-dark": { label: "Ardoise", hint: "Stone sombre : gris ardoise", theme: "dark", palette: "stone" },
  gothic: { label: "Gothique", hint: "Gothic : noir bleuté, le plus sombre", theme: "dark", palette: "gothic" },
};

window.applyClarkTheme = (key) => {
  const t = window.CLARK_THEMES[key] ?? window.CLARK_THEMES.system;
  const root = document.documentElement;
  if (t.theme) root.dataset.theme = t.theme;
  else delete root.dataset.theme;
  if (t.palette) root.dataset.palette = t.palette;
  else delete root.dataset.palette;
};

try {
  window.applyClarkTheme(localStorage.getItem("clark.theme") || "system");
} catch {}
