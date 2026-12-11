// Le thème choisi dans Réglages, posé avant l'affichage (sinon la page clignote).
// data-palette désigne les variantes Stone et Gothic (rien = Clark), data-theme dit clair ou sombre
// (rien = celui du Mac). Les couleurs sont dans app.css.
window.CLARK_THEMES = {
  system: { label: "Système", hint: "Clark, selon ton appareil" },
  light: { label: "Clair", hint: "Bleu sur blanc", theme: "light" },
  dark: { label: "Sombre", hint: "Bleu glacier sur graphite", theme: "dark" },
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
