// ── Tableau de bord : ton activité (avec Clark, et en dehors), jour par jour, et tes objectifs ──

const DASH_KEY = "clark.dashboard";
const DASH_RANGES = [7, 30, 90];
const DASH_CLARK = ["demandes", "taches", "code", "pr"];
const DASH_OUTSIDE = ["commits", "notes", "agenda"];
const DASH_SOURCE_LABEL = { github: "GitHub", obsidian: "Obsidian", agenda: "Google Agenda" };
const DASH_PERIOD_LABEL = { jour: "aujourd'hui", semaine: "cette semaine", mois: "ce mois-ci" };
const DASH_PERIOD_PLURAL = { jour: ["jour", "jours"], semaine: ["semaine", "semaines"], mois: ["mois", "mois"] };

let dashPrefs = { range: 30, metric: "demandes" };
try {
  dashPrefs = { ...dashPrefs, ...JSON.parse(localStorage.getItem(DASH_KEY) ?? "{}") };
} catch {
  // Stockage indisponible : réglages par défaut.
}
let dashData = null;
let dashLoading = false;
let dashError = "";
let dashForm = null; // null (fermé), "chiffre" ou "libre"
let dashFormError = "";
let dashRendered = "";
let dashQuotaRendered = "";

function saveDashPrefs() {
  try {
    localStorage.setItem(DASH_KEY, JSON.stringify(dashPrefs));
  } catch {
    // Rien de grave : la période reviendra à 30 jours.
  }
}

const dashNum = (n, metric) => (metric === "agenda" ? `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} h` : n.toLocaleString("fr-FR", { maximumFractionDigits: 1 }));
const dashDayLabel = (day, opts = { weekday: "short", day: "numeric", month: "short" }) => new Date(`${day}T12:00:00Z`).toLocaleDateString("fr-FR", { ...opts, timeZone: "UTC" });

async function loadDashboard() {
  if (dashLoading) return;
  dashLoading = true;
  const range = dashPrefs.range;
  try {
    const res = await fetch(`/api/tableau?jours=${range}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? "Tableau illisible");
    dashData = data;
    dashError = "";
  } catch (err) {
    dashError = err.message;
  } finally {
    dashLoading = false;
  }
  dashRendered = "";
  if (view === "dashboard") renderDashboard();
}

/** « +3 par rapport aux 30 jours d'avant » : l'écart, toujours avec sa référence. */
function dashChange(now, before, metric, range) {
  if (now === before) return `autant que les ${range} jours d'avant`;
  const diff = Math.round((now - before) * 10) / 10;
  return `${diff > 0 ? "+" : "−"}${dashNum(Math.abs(diff), metric)} par rapport aux ${range} jours d'avant`;
}

function dashStat(m) {
  const d = dashData;
  const meta = d.metrics[m];
  const src = meta.source === "clark" ? null : d.sources[meta.source];
  const off = src && !src.ok;
  const current = dashPrefs.metric === m;
  const detail = off ? esc(src.detail ?? "Indisponible") : dashChange(d.totals[m], d.previous[m], m, d.range);
  return `<button type="button" class="dash-stat" data-dash-metric="${m}" aria-pressed="${current}"${off ? ' data-off="true"' : ""}>
    <span class="dash-stat-label">${esc(meta.label)}</span>
    <span class="dash-stat-value">${off ? "—" : dashNum(d.totals[m], m)}</span>
    <span class="dash-stat-detail">${detail}</span>
  </button>`;
}

/** Un anneau de quota : la part utilisée, qui se remplit à l'ouverture. */
function dashRing(pct, engine, label, reset) {
  const R = 26;
  const C = 2 * Math.PI * R;
  const used = Math.max(0, Math.min(100, pct));
  const end = C * (1 - used / 100);
  const grow = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const level = used >= 100 ? " is-full" : used >= 90 ? " is-near" : "";
  return `<div class="dash-ring${level}" data-engine="${engine}">
    <svg viewBox="0 0 64 64" width="72" height="72" role="img" aria-label="${esc(`${label} : ${used} % utilisés`)}">
      <circle class="dash-ring-track" cx="32" cy="32" r="${R}" />
      <circle class="dash-ring-fill" cx="32" cy="32" r="${R}" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(grow ? C : end).toFixed(2)}" transform="rotate(-90 32 32)">${
        grow ? `<animate attributeName="stroke-dashoffset" from="${C.toFixed(2)}" to="${end.toFixed(2)}" dur="0.9s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".22 1 .36 1" />` : ""
      }</circle>
      <text x="32" y="36" text-anchor="middle" class="dash-ring-value">${used} %</text>
    </svg>
    <p class="dash-ring-label">${esc(label)}</p>
    ${reset ? `<p class="dash-ring-reset">${esc(reset)}</p>` : ""}
  </div>`;
}

/** La recharge, court : « recharge 03:48 » aujourd'hui, sinon « recharge 6 déc. ». */
function dashReset(at) {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const same = d.toDateString() === new Date().toDateString();
  return same ? `recharge ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}` : `recharge ${d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" })}`;
}

/** Les quotas utilisés de Claude et de Codex : un anneau par fenêtre, comme dans Moteurs. */
function dashQuotas() {
  const engines = (state.engines ?? []).filter((e) => e.quota?.windows?.length);
  if (!engines.length) return "";
  const rings = engines.flatMap((e) =>
    e.quota.windows.map((w) => dashRing(Math.round(w.usedPercent), e.name, `${ENGINE_NAMES[e.name] ?? e.name} · ${w.label.replace(/^Fenêtre de /, "")}`, dashReset(w.resetsAt))),
  );
  return `<section class="dash-quotas" aria-labelledby="dash-quotas-title">
    <h2 id="dash-quotas-title">Quotas utilisés</h2>
    <div class="dash-rings">${rings.join("")}</div>
  </section>`;
}

/** Le graphique principal : une barre par jour pour la mesure choisie, aujourd'hui en couleur. */
function dashChart() {
  const d = dashData;
  const m = dashPrefs.metric;
  const meta = d.metrics[m];
  const rows = d.rows;
  const values = rows.map((r) => r[m]);
  const max = Math.max(...values, 0);
  // Échelle ronde : 1, 2, 5, 10… au-dessus du maximum, trois lignes de repère.
  const nice = (v) => {
    if (v <= 0) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    const n = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v) ?? 10 * p;
    return m === "agenda" ? Math.max(n, 1) : Math.max(Math.ceil(n), 2);
  };
  const top = nice(max);
  const W = 720;
  const H = 220;
  const padL = 36;
  const padB = 24;
  const padT = 8;
  const plotW = W - padL;
  const plotH = H - padB - padT;
  const step = plotW / rows.length;
  const barW = Math.max(2, Math.min(28, step - (rows.length > 40 ? 2 : 4)));
  const y = (v) => padT + plotH - (v / top) * plotH;
  const grid = [0, top / 2, top]
    .map((v) => `<line x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="dash-grid" /><text x="${padL - 8}" y="${y(v) + 4}" class="dash-axis" text-anchor="end">${dashNum(v, m)}</text>`)
    .join("");
  // Dates en bas : environ six repères, toujours le premier et le dernier jour.
  const every = Math.max(1, Math.round(rows.length / 6));
  const ticks = rows
    .map((r, i) => (i % every === 0 || i === rows.length - 1) && !(i !== rows.length - 1 && rows.length - 1 - i < every / 2) ? `<text x="${padL + step * i + step / 2}" y="${H - 6}" class="dash-axis" text-anchor="middle">${esc(dashDayLabel(r.day, { day: "numeric", month: "short" }))}</text>` : "")
    .join("");
  // Les barres montent une à une à l'ouverture (animation SVG : pas de style en ligne), sauf « Réduire les animations ».
  const grow = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const base = padT + plotH;
  const bars = rows
    .map((r, i) => {
      const v = r[m];
      const x = padL + step * i + (step - barW) / 2;
      const h = v > 0 ? Math.max(2, (v / top) * plotH) : 0;
      const label = `${dashDayLabel(r.day)} : ${dashNum(v, m)}`;
      const begin = `${Math.min(i * 0.025, 0.9).toFixed(3)}s`;
      const anim = grow && h
        ? `<animate attributeName="height" from="0" to="${h}" begin="${begin}" dur="0.6s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".22 1 .36 1" /><animate attributeName="y" from="${base}" to="${base - h}" begin="${begin}" dur="0.6s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".22 1 .36 1" />`
        : "";
      return `<g class="dash-bar${r.day === d.today ? " is-today" : ""}" data-dash-day="${i}">
        ${h ? `<rect x="${x}" y="${grow ? base : base - h}" width="${barW}" height="${grow ? 0 : h}" rx="${Math.min(4, barW / 2)}">${anim}</rect>` : ""}
        <rect class="dash-hit" x="${padL + step * i}" y="${padT}" width="${step}" height="${plotH}"><title>${esc(label)}</title></rect>
      </g>`;
    })
    .join("");
  const total = dashNum(d.totals[m], m);
  const src = meta.source === "clark" ? null : d.sources[meta.source];
  const note = src && !src.ok ? `<p class="dash-note">${esc(src.detail ?? "Source indisponible")} : les jours sont à zéro.</p>` : m === "commits" && d.githubTruncated ? `<p class="dash-note">Plus de 1 000 commits sur la période : GitHub n'en rend que 1 000, le total est donc sous-estimé.</p>` : "";
  const table = rows
    .slice()
    .reverse()
    .filter((r) => r[m] > 0)
    .map((r) => `<tr><td>${esc(dashDayLabel(r.day))}</td><td>${dashNum(r[m], m)}</td></tr>`)
    .join("");
  return `<section class="dash-chart-card" aria-labelledby="dash-chart-title">
    <div class="dash-chart-head">
      <h2 id="dash-chart-title">${esc(meta.label)}, jour par jour</h2>
      <p class="dash-chart-total">${total} sur ${d.range} jours</p>
    </div>
    <div class="dash-chart" data-dash-chart>
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`${meta.label} par jour sur les ${d.range} derniers jours : ${total} au total`)}" preserveAspectRatio="none">${grid}${bars}${ticks}</svg>
      <div class="dash-tip" role="status" hidden></div>
    </div>
    ${note}
    <details class="dash-table"><summary>Voir les chiffres</summary>${table ? `<table><thead><tr><th scope="col">Jour</th><th scope="col">${esc(meta.label)}</th></tr></thead><tbody>${table}</tbody></table>` : `<p class="quiet">Rien sur la période.</p>`}</details>
  </section>`;
}

function dashPlural(n, [one, many]) {
  return `${n} ${n > 1 ? many : one}`;
}

function dashGoal(g) {
  if (g.kind === "chiffre") {
    const p = g.progress;
    const meta = dashData.metrics[g.metric];
    const src = meta?.source !== "clark" ? dashData.sources[meta?.source] : null;
    const pct = p ? Math.min(100, Math.round((p.value / p.target) * 100)) : 0;
    const streak = p && p.streak ? `Série : ${p.streakKnown ? "" : "au moins "}${dashPlural(p.streak, DASH_PERIOD_PLURAL[g.period])} d'affilée` : "Pas encore de série";
    return `<li class="dash-goal" data-reached="${Boolean(p?.reached)}">
      <div class="dash-goal-head">
        <p class="dash-goal-title">${esc(g.title)}</p>
        <button type="button" class="btn ghost dash-goal-del" data-goal-del="${g.id}" aria-label="Supprimer l'objectif « ${esc(g.title)} »">Supprimer</button>
      </div>
      ${
        src && !src.ok
          ? `<p class="dash-note">${esc(src.detail ?? "Source indisponible")} : la progression ne peut pas être mesurée.</p>`
          : `<div class="dash-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${p.target}" aria-valuenow="${p.value}" aria-label="${esc(g.title)}"><span data-pct="${pct}"></span></div>
      <p class="dash-goal-meta"><span>${dashNum(p.value, g.metric)} sur ${dashNum(p.target, g.metric)} ${DASH_PERIOD_LABEL[g.period]}${p.reached ? " · atteint" : ""}</span><span class="dash-streak">${streak}</span></p>`
      }
    </li>`;
  }
  const done = g.steps.filter((s) => s.done).length;
  const steps = g.steps
    .map(
      (s) => `<li class="dash-step"><label><input type="checkbox" data-step="${s.id}"${s.done ? " checked" : ""} /> <span>${esc(s.text)}</span></label>
        <button type="button" class="dash-step-del" data-step-del="${s.id}" aria-label="Retirer l'étape « ${esc(s.text)} »">Retirer</button></li>`,
    )
    .join("");
  return `<li class="dash-goal" data-reached="${Boolean(g.done_at)}">
    <div class="dash-goal-head">
      <p class="dash-goal-title">${esc(g.title)}</p>
      <div class="dash-goal-actions">
        <button type="button" class="btn ghost" data-goal-done="${g.id}" data-done="${!g.done_at}">${g.done_at ? "Rouvrir" : "Marquer atteint"}</button>
        <button type="button" class="btn ghost dash-goal-del" data-goal-del="${g.id}" aria-label="Supprimer l'objectif « ${esc(g.title)} »">Supprimer</button>
      </div>
    </div>
    ${g.steps.length ? `<div class="dash-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${g.steps.length}" aria-valuenow="${done}" aria-label="${esc(g.title)}"><span data-pct="${Math.round((done / g.steps.length) * 100)}"></span></div>
    <p class="dash-goal-meta"><span>${done} étape${done > 1 ? "s" : ""} sur ${g.steps.length}${g.done_at ? " · atteint" : ""}</span></p>` : g.done_at ? `<p class="dash-goal-meta"><span>Atteint</span></p>` : ""}
    ${steps ? `<ul class="dash-steps">${steps}</ul>` : ""}
    <form class="dash-step-add" data-step-add="${g.id}">
      <label class="visually-hidden" for="dash-step-${g.id}">Ajouter une étape à « ${esc(g.title)} »</label>
      <input id="dash-step-${g.id}" name="text" type="text" maxlength="200" placeholder="Ajouter une étape" autocomplete="off" />
      <button type="submit" class="btn secondary">Ajouter</button>
    </form>
  </li>`;
}

function dashGoalForm() {
  if (!dashForm) return `<button type="button" class="btn secondary" data-goal-new>Nouvel objectif</button>`;
  const metrics = Object.entries(dashData.metrics)
    .map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`)
    .join("");
  const fields =
    dashForm === "chiffre"
      ? `<div class="dash-form-row">
          <label>Mesure<select name="metric">${metrics}</select></label>
          <label>Au moins<input name="target" type="number" min="0.5" max="10000" step="0.5" inputmode="decimal" required aria-describedby="dash-form-error" /></label>
          <label>Par<select name="period"><option value="jour">jour</option><option value="semaine" selected>semaine</option><option value="mois">mois</option></select></label>
        </div>
        <p class="field-hint">Clark mesure tout seul ta progression avec les chiffres du tableau.</p>`
      : `<label>Objectif<input name="title" type="text" maxlength="200" required placeholder="Finir le portfolio" aria-describedby="dash-form-error" /></label>
        <label>Étapes, une par ligne (facultatif)<textarea name="steps" rows="3" maxlength="3000"></textarea></label>`;
  return `<form class="dash-form card" data-goal-form novalidate>
    <fieldset class="dash-kind">
      <legend class="visually-hidden">Genre d'objectif</legend>
      <label class="radio"><input type="radio" name="kind" value="chiffre"${dashForm === "chiffre" ? " checked" : ""} /> <span>Chiffré, mesuré par Clark</span></label>
      <label class="radio"><input type="radio" name="kind" value="libre"${dashForm === "libre" ? " checked" : ""} /> <span>Libre, avec des étapes</span></label>
    </fieldset>
    ${fields}
    <p class="dash-form-error" id="dash-form-error" role="alert"${dashFormError ? "" : " hidden"}>${esc(dashFormError)}</p>
    <div class="dash-form-actions">
      <button type="submit" class="btn primary">Créer l'objectif</button>
      <button type="button" class="btn ghost" data-goal-cancel>Annuler</button>
    </div>
  </form>`;
}

function renderDashboard() {
  const box = $("#dashboard");
  if (!box || !state) return;
  if (!dashData && !dashLoading && !dashError) void loadDashboard();
  if (dashData && dashData.range !== dashPrefs.range && !dashLoading) void loadDashboard();
  // Le reste de l'état change souvent (tâches, messages) : on ne redessine que si le tableau a changé,
  // pour ne pas perdre une saisie en cours.
  const key = JSON.stringify([dashData?.today, dashData?.range, dashData?.rows?.length, dashPrefs, dashForm, dashFormError, dashError, dashLoading && !dashData, dashData?.goals]);
  // Un nouveau relevé de quota ne redessine que les anneaux (le graphique ne remonte pas ses barres).
  const quotaKey = JSON.stringify((state.engines ?? []).map((e) => (e.quota?.windows ?? []).map((w) => [Math.round(w.usedPercent), w.resetsAt])));
  if (key === dashRendered) {
    if (quotaKey !== dashQuotaRendered) {
      dashQuotaRendered = quotaKey;
      box.querySelector(".dash-quotas")?.remove();
      box.querySelector(".dash-duo")?.insertAdjacentHTML("beforeend", dashQuotas());
    }
    return;
  }
  dashQuotaRendered = quotaKey;
  dashRendered = key;
  for (const b of document.querySelectorAll("[data-dash-range]")) b.setAttribute("aria-pressed", String(Number(b.dataset.dashRange) === dashPrefs.range));
  if (!dashData) {
    box.innerHTML = dashError ? `<p class="dash-note" role="alert">${esc(dashError)}</p><button type="button" class="btn secondary" data-dash-retry>Réessayer</button>` : `<p class="quiet">Lecture de ton activité…</p>`;
    return;
  }
  const d = dashData;
  const goals = d.goals.length ? `<ul class="dash-goals">${d.goals.map(dashGoal).join("")}</ul>` : `<p class="quiet">Aucun objectif pour l'instant. Un objectif chiffré se mesure tout seul (par exemple 3 PR fusionnées par semaine) ; un objectif libre se suit étape par étape.</p>`;
  box.innerHTML = `${dashError ? `<p class="dash-note" role="alert">${esc(dashError)}</p>` : ""}
    <section class="dash-group" aria-labelledby="dash-clark">
      <h2 class="dash-group-title" id="dash-clark">Avec Clark</h2>
      <div class="dash-stats">${DASH_CLARK.map(dashStat).join("")}</div>
    </section>
    <section class="dash-group" aria-labelledby="dash-outside">
      <h2 class="dash-group-title" id="dash-outside">En dehors</h2>
      <div class="dash-stats">${DASH_OUTSIDE.map(dashStat).join("")}</div>
    </section>
    <div class="dash-duo">${dashChart()}${dashQuotas()}</div>
    <section class="dash-group" aria-labelledby="dash-goals">
      <div class="dash-goals-head">
        <h2 class="dash-group-title" id="dash-goals">Mes objectifs</h2>
      </div>
      ${goals}
      ${dashGoalForm()}
    </section>`;
  // Largeur des barres de progression posée ici : la politique de sécurité refuse les attributs style.
  for (const bar of box.querySelectorAll("[data-pct]")) bar.style.width = `${bar.dataset.pct}%`;
}

async function dashAction(body) {
  try {
    await post("/api/objectifs", body);
    dashFormError = "";
    await loadDashboard();
    return true;
  } catch (err) {
    dashFormError = err.message;
    dashRendered = "";
    renderDashboard();
    return false;
  }
}

$("#view-dashboard").addEventListener("click", async (e) => {
  const range = e.target.closest("[data-dash-range]");
  if (range) {
    dashPrefs.range = Number(range.dataset.dashRange);
    saveDashPrefs();
    dashRendered = "";
    renderDashboard();
    return;
  }
  const metric = e.target.closest("[data-dash-metric]");
  if (metric) {
    dashPrefs.metric = metric.dataset.dashMetric;
    saveDashPrefs();
    renderDashboard();
    $("#dash-chart-title")?.closest("section")?.scrollIntoView({ block: "nearest", behavior: document.documentElement.dataset.motion === "full" ? "smooth" : "auto" });
    return;
  }
  if (e.target.closest("[data-dash-retry]")) {
    dashError = "";
    void loadDashboard();
    return;
  }
  if (e.target.closest("[data-goal-new]")) {
    dashForm = "chiffre";
    dashFormError = "";
    renderDashboard();
    $("[data-goal-form] select, [data-goal-form] input[name=title]")?.focus();
    return;
  }
  if (e.target.closest("[data-goal-cancel]")) {
    dashForm = null;
    dashFormError = "";
    renderDashboard();
    $("[data-goal-new]")?.focus();
    return;
  }
  const done = e.target.closest("[data-goal-done]");
  if (done) return void dashAction({ action: "atteint", id: Number(done.dataset.goalDone), done: done.dataset.done === "true" });
  const del = e.target.closest("[data-goal-del]");
  if (del) {
    const g = dashData?.goals.find((x) => x.id === Number(del.dataset.goalDel));
    if (g && (await ask("Supprimer cet objectif ?", `« ${g.title} » et ses étapes seront supprimés. Ton activité, elle, ne change pas.`, "Supprimer"))) await dashAction({ action: "supprimer", id: g.id });
    return;
  }
  const stepDel = e.target.closest("[data-step-del]");
  if (stepDel) return void dashAction({ action: "retirer-etape", id: Number(stepDel.dataset.stepDel) });
});

$("#view-dashboard").addEventListener("change", (e) => {
  const step = e.target.closest("[data-step]");
  if (step) return void dashAction({ action: "cocher", id: Number(step.dataset.step), done: step.checked });
  const kind = e.target.closest("[data-goal-form] input[name=kind]");
  if (kind) {
    dashForm = kind.value;
    dashFormError = "";
    renderDashboard();
    $(`[data-goal-form] input[name=kind][value=${dashForm}]`)?.focus();
  }
});

$("#view-dashboard").addEventListener("submit", async (e) => {
  const form = e.target;
  e.preventDefault();
  if (form.matches("[data-step-add]")) {
    const text = form.elements.text.value.trim();
    if (text) await dashAction({ action: "etape", id: Number(form.dataset.stepAdd), text });
    return;
  }
  if (!form.matches("[data-goal-form]")) return;
  const f = form.elements;
  if (dashForm === "chiffre") {
    const target = Number(f.target.value);
    if (!f.target.value || !(target > 0)) {
      dashFormError = "Indique une cible : un nombre plus grand que zéro.";
      dashRendered = "";
      renderDashboard();
      const t = $("[data-goal-form] input[name=target]");
      t?.setAttribute("aria-invalid", "true");
      t?.focus();
      return;
    }
    if (await dashAction({ action: "chiffre", metric: f.metric.value, target, period: f.period.value })) dashForm = null;
  } else {
    if (!f.title.value.trim()) {
      dashFormError = "Donne un titre à l'objectif.";
      dashRendered = "";
      renderDashboard();
      const t = $("[data-goal-form] input[name=title]");
      t?.setAttribute("aria-invalid", "true");
      t?.focus();
      return;
    }
    if (await dashAction({ action: "libre", title: f.title.value, steps: f.steps.value.split("\n") })) dashForm = null;
  }
  dashRendered = "";
  renderDashboard();
});

// Survol ou focus d'une barre : la valeur du jour, au-dessus de la barre.
function dashTip(e) {
  const chart = e.target.closest("[data-dash-chart]");
  const bar = e.target.closest("[data-dash-day]");
  const tip = chart?.querySelector(".dash-tip");
  if (!chart || !tip || !dashData) return;
  for (const g of chart.querySelectorAll(".dash-bar.is-hover")) g.classList.remove("is-hover");
  if (!bar) {
    tip.hidden = true;
    return;
  }
  const r = dashData.rows[Number(bar.dataset.dashDay)];
  if (!r) return;
  bar.classList.add("is-hover");
  tip.textContent = `${dashDayLabel(r.day)} · ${dashNum(r[dashPrefs.metric], dashPrefs.metric)}`;
  tip.hidden = false;
  const box = chart.getBoundingClientRect();
  const hit = bar.querySelector(".dash-hit").getBoundingClientRect();
  const x = Math.min(Math.max(hit.left + hit.width / 2 - box.left, 60), box.width - 60);
  tip.style.left = `${x}px`;
}
$("#view-dashboard").addEventListener("pointerover", dashTip);
$("#view-dashboard").addEventListener("pointerleave", () => {
  const tip = $("#view-dashboard .dash-tip");
  if (tip) tip.hidden = true;
  for (const g of document.querySelectorAll(".dash-bar.is-hover")) g.classList.remove("is-hover");
});
