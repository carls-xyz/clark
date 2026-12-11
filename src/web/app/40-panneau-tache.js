// ── Panneau de contexte d'une tâche de code, à droite de la fiche ──
// Ce qui ne change pas d'un message à l'autre (projet, branche, agent) et ce qu'on vient vérifier
// (modifications, tests, relecture, PR) : un coup d'œil, et un lien qui ouvre le bon onglet de la fiche.
// Le centre garde la décision et la discussion.

let taskPanelOn = !matchMedia("(max-width: 1100px)").matches;
try {
  const savedPanel = localStorage.getItem("clark.taskPanel");
  if (savedPanel !== null) taskPanelOn = savedPanel === "1";
} catch {}

const PANEL_ICONS = {
  folder: `<path d="M2 4.5h4l1.2 1.5H14v6.5H2z" />`,
  branch: `<circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="5.5" r="1.5" /><path d="M4.5 5v6M11.5 7c0 3-7 2-7 4" />`,
  state: `<circle cx="8" cy="8" r="5.8" /><path d="M8 5v3.2l2 1.3" />`,
  agent: `<rect x="3" y="4.5" width="10" height="8" rx="2" /><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01" />`,
  diff: `<path d="M4 2.5h6l2.5 2.5v8.5H4zM8 6v4M6 8h4" />`,
  tests: `<circle cx="8" cy="8" r="5.8" /><path d="m5.6 8.1 1.7 1.7 3.2-3.4" />`,
  review: `<path d="M1.8 8s2.2-4.2 6.2-4.2S14.2 8 14.2 8s-2.2 4.2-6.2 4.2S1.8 8 1.8 8z" /><circle cx="8" cy="8" r="1.8" />`,
  pr: `<circle cx="4.5" cy="3.5" r="1.5" /><circle cx="4.5" cy="12.5" r="1.5" /><circle cx="11.5" cy="12.5" r="1.5" /><path d="M4.5 5v6M11.5 11V6.5c0-1.2-.8-2-2-2H8" />`,
  duo: `<circle cx="5.5" cy="6" r="2" /><circle cx="11" cy="6" r="2" /><path d="M2 13c.4-2 1.8-3 3.5-3s3.1 1 3.5 3M8.5 10.6c.6-.4 1.5-.6 2.5-.6 1.7 0 3.1 1 3.5 3" />`,
  journal: `<path d="M4 2.5h7.5v11H4zM6 5.5h3.5M6 8h3.5M6 10.5h2" />`,
};
const panelIcon = (k) => `<svg class="task-panel-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">${PANEL_ICONS[k]}</svg>`;
const PANEL_CHEVRON = `<svg class="task-panel-go" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>`;

/** Une ligne : icône, libellé, valeur ; un lien quand elle mène quelque part (onglet de la fiche, PR). */
function panelRow(icon, label, value = "", { href = "", external = false, tone = "", mono = false } = {}) {
  const val = value ? `<span class="task-panel-val${mono ? " mono" : ""}"${tone ? ` data-tone="${tone}"` : ""}>${value}</span>` : "";
  const inner = `${panelIcon(icon)}<span class="task-panel-label">${label}</span>${val}${href ? PANEL_CHEVRON : ""}`;
  if (!href) return `<div class="task-panel-row">${inner}</div>`;
  return `<a class="task-panel-row" href="${esc(href)}"${external ? ' target="_blank" rel="noreferrer noopener"' : ""}>${inner}</a>`;
}

function taskPanelHtml(t) {
  const project = (state.dev?.projects ?? []).find((p) => p.name === t.project);
  const files = t.diff?.files ?? [];
  const tests = t.tests;
  const go = (part) => `#dev/${t.id}/${part}`;
  const plural = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
  const reviewer = t.reviewer ? (ENGINE_NAMES[t.reviewer] ?? t.reviewer) : "";
  const review = !t.reviewer
    ? null
    : t.reviewing
      ? ["relit en ce moment", ""]
      : t.reviewState === "approved"
        ? ["approuvée", ""]
        : t.reviewState === "disagree"
          ? ["désaccord", "bad"]
          : t.reviewState === "skipped"
            ? ["non aboutie", ""]
            : ["pas encore", ""];
  const testsVal = tests?.running
    ? ["en cours…", ""]
    : tests && typeof tests.round === "number" && tests.round !== t.rounds
      ? ["version précédente", "wait"]
      : tests
        ? [tests.ok ? "réussis" : "en échec", tests.ok ? "" : "bad"]
        : project?.test
          ? ["pas encore lancés", ""]
          : ["aucun réglé", ""];
  const prNumber = t.pr ? t.pr.match(/\/pull\/(\d+)/)?.[1] : null;
  const prVal = t.pr
    ? [`${prNumber ? `#${prNumber}` : "ouverte"}${t.prStatus?.state === "MERGED" ? " · fusionnée" : t.prStatus?.state === "CLOSED" ? " · fermée" : ""}`, ""]
    : t.status === "accepted" && t.commit
      ? ["pas encore ouverte", ""]
      : ["après acceptation", ""];
  const working = ["preparing", "working", "waiting"].includes(t.status);
  const stateTone = t.status === "review" || t.status === "failed" ? "wait" : working ? "run" : "";
  // En ce moment : le dernier point d'étape de l'agent, puis ses trois dernières étapes.
  const steps = t.status === "working" && !t.waiting ? (t.steps ?? []).slice(-3).reverse() : [];
  const now = devLive(t);
  const liveBlock = now
    ? `<div class="task-panel-live"><p class="task-panel-live-title">En ce moment</p><p class="task-panel-live-now">${esc(now)}</p>${
        steps.length > (t.checkpoint ? 0 : 1)
          ? `<ul class="task-panel-live-steps">${steps
              .slice(t.checkpoint ? 0 : 1)
              .map((s) => `<li${s.status === "error" || s.status === "denied" ? ' data-tone="bad"' : ""}>${esc(s.text)}</li>`)
              .join("")}</ul>`
          : ""
      }</div><div class="task-panel-sep"></div>`
    : "";
  const rows = [
    liveBlock,
    panelRow("folder", esc(t.project), project?.base ? `depuis ${esc(project.base)}` : ""),
    t.branch ? panelRow("branch", `<span class="mono">${esc(t.branch)}</span>`) : "",
    panelRow("state", "État", `${esc(devStatus[t.status] ?? t.status)}${t.autopilot ? " · pilote auto" : ""}`, { tone: stateTone }),
    panelRow("agent", esc(sideLabel(t)), `${plural(t.rounds, "tour")}${t.attempts > 1 ? ` · essai ${t.attempts}` : ""}`),
    `<div class="task-panel-sep"></div>`,
    panelRow("diff", files.length ? `${plural(files.length, "fichier")} modifié${files.length > 1 ? "s" : ""}` : "Modifications", files.length ? `<span class="d-add">+${t.diff.added}</span> <span class="d-del">−${t.diff.removed}</span>` : "aucune", { href: go("diff"), mono: Boolean(files.length) }),
    panelRow("tests", "Tests", esc(testsVal[0]), { href: go("tests"), tone: testsVal[1] }),
    review ? panelRow("review", `Relecture · ${esc(reviewer)}`, esc(review[0]), { tone: review[1] }) : "",
    t.pr || t.commit || (files.length && !["discarded", "accepted"].includes(t.status)) ? panelRow("pr", "PR", esc(prVal[0]), t.pr ? { href: t.pr, external: true, mono: Boolean(prNumber) } : {}) : "",
    t.duo || t.steps?.length ? `<div class="task-panel-sep"></div>` : "",
    t.duo ? panelRow("duo", "Carnet du binôme", t.duo.notebook.length ? String(t.duo.notebook.length) : "", { href: go("carnet") }) : "",
    t.steps?.length ? panelRow("journal", "Journal de l'agent", plural(t.steps.length, "étape"), { href: go("journal") }) : "",
  ];
  return `<div class="task-panel-card">${rows.join("")}</div>`;
}

/** Appelé par la fiche ouverte : la tâche affichée, ou null (objectif, groupe, rien). */
function renderTaskPanel(t) {
  const aside = $("#task-panel");
  const btn = $("#task-panel-toggle");
  btn.hidden = !t;
  btn.setAttribute("aria-pressed", String(taskPanelOn));
  aside.hidden = !t || !taskPanelOn;
  $("#view-detail").classList.toggle("has-task-panel", Boolean(t) && taskPanelOn);
  if (!t || !taskPanelOn) {
    delete aside.dataset.html;
    aside.innerHTML = "";
    return;
  }
  const html = taskPanelHtml(t);
  if (aside.dataset.html === html) return;
  const key = focusKey(aside);
  aside.innerHTML = html;
  aside.dataset.html = html;
  restoreFocus(aside, key);
}

$("#task-panel-toggle").addEventListener("click", () => {
  taskPanelOn = !taskPanelOn;
  try {
    localStorage.setItem("clark.taskPanel", taskPanelOn ? "1" : "0");
  } catch {}
  $("#task-panel").dataset.html = "";
  renderView();
});
