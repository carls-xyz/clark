// ── Moteurs : quota, modèle et niveau d’effort, pour Claude et Codex ──

const ENGINE_NAMES = { claude: "Claude", codex: "Codex" };
const EFFORT_LABELS = { none: "aucune", minimal: "minimale", low: "faible", medium: "moyenne", high: "élevée", xhigh: "très élevée", max: "maximale", ultra: "ultra" };
const claudePlans = { pro: "Claude Pro", max: "Claude Max", team: "Claude Team", enterprise: "Claude Enterprise" };

function quotaRows(q, name, compact = false) {
  return q.windows
    .map((w) => {
      const pct = Math.round(w.usedPercent);
      const level = q.reached || pct >= 100 ? " full" : pct >= 90 ? " near" : "";
      const label = compact ? w.label.replace(/^Fenêtre de /, "") : w.label;
      return `<div class="quota-row"${compact ? ` title="${esc(resetText(w.resetsAt))}"` : ""}>
        <div class="quota-line"><span>${esc(label)}</span><span class="quota-pct">${pct} %${compact ? "" : " utilisés"}</span></div>
        <div class="bar${level}" role="progressbar" aria-label="${esc(ENGINE_NAMES[name])}, ${esc(w.label)} : part du quota utilisée, ${esc(resetText(w.resetsAt))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span data-ratio="${pct / 100}"></span></div>
        ${compact ? "" : `<p class="quiet">${resetText(w.resetsAt)}</p>`}
      </div>`;
    })
    .join("");
}

/**
 * Effort : curseur à crans, d'après le « Sleek Effort Slider » de HorizonX. Les crans sont
 * les niveaux que le modèle propose ; la couleur d'accent monte à chaque cran. « Auto » est un
 * bouton à part : il rend le choix au moteur (son niveau par défaut). Un vrai
 * <input type="range"> : clavier, lecteur d'écran et tactile marchent tels quels.
 * Le même rendu sert à la barre latérale (compact) et à Plugins › Moteurs (complet).
 */
const effortLabel = (stop) => (stop ? (EFFORT_LABELS[stop] ?? stop) : "auto");
function effortSlider(e, current, idp, compact = false) {
  const efforts = current?.efforts ?? [];
  const id = `${idp}effort-${e.name}`;
  // Ton niveau choisi, mis de côté parce que ce modèle ne le propose pas : il revient avec un modèle qui l'a.
  const wanted = e.choice.wanted && !e.choice.effort ? e.choice.wanted : null;
  const aside = wanted && !efforts.includes(wanted) ? `<p class="quiet effort-note">« ${esc(effortLabel(wanted))} » mis de côté : ${current ? "ce modèle ne le propose pas" : "choisis un modèle"}. Il revient avec un modèle qui l'a.</p>` : "";
  if (!current || !efforts.length) {
    return `<div class="effort is-off">
      <div class="effort-head"><span class="effort-title">Effort</span><span class="effort-value">auto</span></div>
      ${aside || `<p class="quiet effort-note">${!current ? "Choisis un modèle pour régler l'effort." : "Ce modèle n'a pas de niveaux d'effort."}</p>`}
    </div>`;
  }
  const chosen = e.choice.effort && efforts.includes(e.choice.effort) ? e.choice.effort : null;
  // En Auto, la poignée se pose sur le niveau par défaut du moteur s'il le donne, sinon au milieu.
  const autoAt = current.defaultEffort && efforts.includes(current.defaultEffort) ? efforts.indexOf(current.defaultEffort) : Math.floor((efforts.length - 1) / 2);
  const index = chosen ? efforts.indexOf(chosen) : autoAt;
  const rec = current.defaultEffort ? efforts.indexOf(current.defaultEffort) : -1;
  const last = efforts.length - 1;
  const pos = (i) => (last ? i / last : 0);
  const shown = chosen ? effortLabel(chosen) : "auto";
  return `<div class="effort${chosen ? "" : " is-auto"}${compact ? " is-compact" : ""}" data-effort-box data-pos="${pos(index)}">
    <div class="effort-head">
      <label class="effort-title" for="${id}">Effort</label>
      <span class="effort-value" data-effort-value aria-live="polite">${esc(shown)}</span>
      <button type="button" class="effort-auto" data-effort-auto aria-pressed="${chosen ? "false" : "true"}" title="Revenir au réglage par défaut du moteur">Auto</button>
    </div>
    ${compact ? "" : `<div class="effort-captions" aria-hidden="true"><span>Rapide</span><span>Réfléchi</span></div>`}
    <div class="effort-track">
      <span class="effort-rail" aria-hidden="true"></span>
      <span class="effort-fill" aria-hidden="true"></span>
      ${efforts.map((_, i) => `<span class="effort-tick${i <= index ? " is-on" : ""}" data-pos="${pos(i)}" aria-hidden="true"></span>`).join("")}
      <input type="range" id="${id}" data-engine-effort min="0" max="${last}" step="1" value="${index}"
        data-stops='${esc(JSON.stringify(efforts))}' aria-valuetext="${esc(shown)}" />
    </div>
    ${
      compact
        ? ""
        : `<div class="effort-levels" aria-hidden="true">${efforts
            .map((x, i) => `<span class="effort-level${i === rec ? " is-rec" : ""}" data-pos="${pos(i)}">${esc(effortLabel(x))}</span>`)
            .join("")}</div>${rec >= 0 ? `<p class="quiet effort-note">Souligné : le niveau par défaut de ${esc(current.name)}, celui qu'Auto utilise.</p>` : ""}`
    }
    ${aside}
  </div>`;
}

/** Positions des crans et du remplissage : la CSP interdit le style en ligne, on passe par le CSSOM. */
function placeEffort(root) {
  root.querySelectorAll(".effort [data-pos], .effort[data-pos]").forEach((el) => el.style.setProperty("--p", el.dataset.pos));
}

/** Pendant le glissement : la valeur, la couleur et les crans suivent, sans attendre l'envoi. */
function showEffort(box, i, auto = false) {
  const range = box.querySelector("[data-engine-effort]");
  const stops = JSON.parse(range.dataset.stops);
  const p = stops.length > 1 ? i / (stops.length - 1) : 0;
  const label = auto ? "auto" : effortLabel(stops[i]);
  box.dataset.pos = String(p);
  box.style.setProperty("--p", String(p));
  box.classList.toggle("is-auto", auto);
  box.querySelector("[data-effort-auto]")?.setAttribute("aria-pressed", String(auto));
  const value = box.querySelector("[data-effort-value]");
  if (value.textContent !== label) {
    value.textContent = label;
    // Petit fondu du nom du niveau (rejoué à chaque changement).
    value.classList.remove("is-new");
    void value.offsetWidth;
    value.classList.add("is-new");
  }
  range.setAttribute("aria-valuetext", label);
  box.querySelectorAll(".effort-tick").forEach((t, k) => t.classList.toggle("is-on", k <= i));
}

side.addEventListener("input", (e) => {
  const range = e.target.closest?.('input[type="range"][data-engine-effort]');
  if (!range) return;
  showEffort(range.closest("[data-effort-box]"), Number(range.value));
});

/** Auto : on rend l'effort au moteur et la poignée revient sur son niveau par défaut. */
side.addEventListener("click", (e) => {
  const btn = e.target.closest?.("[data-effort-auto]");
  if (!btn || btn.getAttribute("aria-pressed") === "true") return;
  const box = btn.closest("[data-engine]");
  const range = box.querySelector("[data-engine-effort]");
  const name = box.dataset.engine;
  const engine = (state.engines ?? []).find((x) => x.name === name);
  const m = engine?.models.find((x) => x.id === engine.choice.model);
  const stops = JSON.parse(range.dataset.stops);
  const at = m?.defaultEffort && stops.includes(m.defaultEffort) ? stops.indexOf(m.defaultEffort) : Math.floor((stops.length - 1) / 2);
  range.value = String(at);
  showEffort(range.closest("[data-effort-box]"), at, true);
  void saveEngineChoice(box, btn);
});

const LOGIN_SITES = { claude: "d'Anthropic", codex: "d'OpenAI" };
/** Connexion d'un moteur : un bouton, puis le suivi (lien, code à coller, redémarrage). */
function renderLogin(e) {
  const title = ENGINE_NAMES[e.name];
  const l = e.login;
  const cmd = /Lance une fois : /.test(e.problem ?? "") ? e.problem.split("Lance une fois : ")[1] : null;
  const terminal = cmd ? `<details class="engine-terminal"><summary>Ou dans un terminal</summary><code class="engine-cmd">${esc(cmd)}</code></details>` : "";
  if (e.ready && e.restartNeeded) {
    return `<div class="engine-login" data-engine-login-box>
      <p>Connecté. Clark s'en servira après un redémarrage.</p>
      ${e.canRestart ? `<div class="card-actions"><button type="button" class="btn primary" data-restart>Redémarrer Clark</button></div>` : `<p class="quiet">Redémarre Clark : <code>scripts/service.sh restart</code></p>`}
    </div>`;
  }
  // Connecté : la clé d'API, si elle est enregistrée, reste visible pour pouvoir la retirer.
  if (e.ready) return state.env?.[API_KEYS[e.name]?.[0]]?.set ? `<div class="engine-login" data-engine-login-box>${apiKeyHelp(e.name)}</div>` : "";
  if (!l || l.status === "failed") {
    return `<div class="engine-login" data-engine-login-box>
      ${l?.error ? `<p class="inline-error" role="alert">${esc(l.error)}</p>` : `<p class="quiet">Pas connecté.${e.problem && !cmd && e.problem !== "not_checked" ? ` ${esc(e.problem)}` : ""}</p>`}
      <div class="card-actions"><button type="button" class="btn primary" data-engine-login="start">${l ? "Réessayer" : `Connecter ${title}`}</button></div>
      ${terminal}
      ${apiKeyHelp(e.name)}
    </div>`;
  }
  if (l.status === "done") return `<div class="engine-login" data-engine-login-box><p class="quiet">Connecté, vérification…</p></div>`;
  const code = l.asksCode
    ? l.codeSent
      ? `<p class="quiet" role="status">Code envoyé, vérification…</p>`
      : `<form class="engine-code auto-form" data-login-code novalidate>
          <label for="login-code-${e.name}">Si la page affiche un code, colle-le ici</label>
          <div class="voice-pick"><input id="login-code-${e.name}" name="code" type="text" autocomplete="off" spellcheck="false" /><button type="submit" class="btn secondary">Valider</button></div>
        </form>`
    : "";
  return `<div class="engine-login" data-engine-login-box>
    <p role="status">Ton navigateur s'ouvre sur la page de connexion ${LOGIN_SITES[e.name]}. Connecte-toi, puis reviens ici.</p>
    ${l.url ? `<p><a class="link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Ouvrir la page de connexion</a></p>` : ""}
    ${code}
    <div class="card-actions"><button type="button" class="btn ghost" data-engine-login="cancel">Annuler</button></div>
  </div>`;
}

/** Autre façon de connecter : une clé d'API, enregistrée par Clark sur ce Mac et jamais réaffichée. */
const API_KEYS = { claude: ["ANTHROPIC_API_KEY", "console.anthropic.com", "facturée à l'usage, à la place de ton abonnement"], codex: ["OPENAI_API_KEY", "platform.openai.com", "facturée à l'usage, à la place de ton compte ChatGPT"] };
function apiKeyHelp(name) {
  const k = API_KEYS[name];
  if (!k) return "";
  const set = state.env?.[k[0]]?.set;
  return `<details class="engine-terminal" data-env-more="key-${name}" data-env-box="key-${name}"${envMoreOpen.has(`key-${name}`) || envNotes.has(`key-${name}`) ? " open" : ""}><summary>${set ? "Clé d'API enregistrée" : "Ou avec une clé d'API"}</summary>
    ${envForm(`key-${name}`, [[k[0], "Clé d'API", { hint: `Crée-la sur ${k[1]} : ${k[2]}. Clark redémarre pour l'utiliser.` }]], { submit: set ? "Remplacer la clé" : "Enregistrer la clé" })}
    ${set ? `<div class="card-actions">${envClearButton([k[0]], "Retirer la clé", "Clark n'utilisera plus cette clé. Il redémarre.")}</div>` : ""}
  </details>`;
}

function loginError(box, message) {
  if (!box) return;
  box.querySelector(".login-error")?.remove();
  box.insertAdjacentHTML("afterbegin", `<p class="inline-error login-error" role="alert">${esc(message)}</p>`);
}

side.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("[data-engine-login], [data-restart]");
  if (!btn) return;
  const box = btn.closest("[data-engine-login-box]");
  btn.blur(); // le bloc du moteur doit pouvoir se reconstruire (lien, champ du code)
  try {
    if (btn.matches("[data-restart]")) {
      btn.disabled = true;
      btn.textContent = "Redémarrage…";
      await post("/api/restart", {});
      return;
    }
    const engine = btn.closest("[data-engine]").dataset.engine;
    await post(`/api/engines/${engine}/login`, { action: btn.dataset.engineLogin });
  } catch (err) {
    loginError(box, err.message);
  }
});

side.addEventListener("submit", async (ev) => {
  const form = ev.target.closest("[data-login-code]");
  if (!form) return;
  ev.preventDefault();
  const input = form.elements.code;
  if (!input.value.trim()) return input.focus();
  input.blur();
  try {
    await post(`/api/engines/${form.closest("[data-engine]").dataset.engine}/login`, { action: "code", code: input.value });
  } catch (err) {
    loginError(form.closest("[data-engine-login-box]"), err.message);
  }
});

/**
 * Un moteur : complet dans Plugins, compact dans la fenêtre du moteur, « nu » en bas de la
 * barre latérale (modèle puis effort, sans quota). idp distingue les identifiants.
 */
/** Dans le menu rapide : les 4 modèles les plus récents de chaque moteur (et celui choisi), le reste dans Réglages › Moteurs. */
const MORE_MODELS = "__autres";

/**
 * Le choix du modèle : un menu dessiné par Clark (ui-sdk Select) à la place du menu natif du Mac.
 * Même valeur que l'ancien <select> : « modèle », ou « moteur|modèle » quand il réunit toutes les IA.
 */
const CHECK_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`;
const CHEVRON_ICON = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>`;
function modelItem(value, label, more = false) {
  return `<ui-select-item value="${esc(value)}"${more ? ' class="model-more"' : ""}><ui-select-item-text>${esc(label)}</ui-select-item-text>${more ? "" : `<ui-select-item-indicator>${CHECK_ICON}</ui-select-item-indicator>`}</ui-select-item>`;
}
function modelPicker(value, items, any) {
  return `<ui-select class="model-select" data-engine-model${any ? " data-engine-any" : ""} default-value="${esc(value)}">
    <ui-select-label class="field-label">Modèle</ui-select-label>
    <ui-select-trigger><button type="button" class="model-trigger"><ui-select-value></ui-select-value>${CHEVRON_ICON}</button></ui-select-trigger>
    <ui-select-content class="model-menu" side="top" align="start" side-offset="6">${items}</ui-select-content>
  </ui-select>`;
}
function shortModels(engine, chosen) {
  const list = engine.models ?? [];
  const top = list.slice(0, 4);
  const picked = chosen ? list.find((m) => m.id === chosen) : null;
  return picked && !top.includes(picked) ? [...top, picked] : top;
}

function renderEngine(e, { compact = false, idp = "", bare = false } = {}) {
  if (bare) compact = true;
  const title = ENGINE_NAMES[e.name];
  const plan = e.quota?.plan ? (planNames[e.quota.plan] ?? claudePlans[e.quota.plan] ?? e.quota.plan) : e.account;
  const head = compact
    ? `<div class="engine-head"><span class="engine-name">${title}</span>${plan ? `<span class="engine-plan">${esc(plan)}</span>` : ""}</div>`
    : `<div class="engine-head"><h3 class="engine-name">${title}</h3>${e.main ? `<span class="tag">principal</span>` : ""}${plan ? `<span class="engine-plan">${esc(plan)}</span>` : ""}${!e.main && e.ready ? `<button type="button" class="btn ghost engine-make-main" data-engine-main="${e.name}">En faire le moteur principal</button>` : ""}</div>`;
  const problem = e.ready === false && compact ? `<p class="quiet">Pas connecté : <a href="#reglages/moteurs">connecter ${title}</a>.</p>` : compact ? "" : renderLogin(e);

  let quota = "";
  if (e.quota && e.quota.windows.length) {
    const when = new Date(e.quota.readAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    quota = `${e.quota.reached ? `<p class="quota-alert">Limite atteinte : ${title} ne répondra plus avant la remise à zéro.</p>` : ""}${quotaRows(e.quota, e.name, compact)}${compact ? "" : `<p class="quota-read">lu à ${when}</p>`}`;
  } else if (e.ready && !compact) {
    quota = `<p class="quiet">Quota pas encore donné par ${title}.</p>`;
  }

  // Sélecteurs : seulement les modèles et niveaux que le moteur propose lui-même.
  const models = e.models ?? [];
  const current = models.find((m) => m.id === e.choice.model) ?? null;
  const fallback = compact ? "Par défaut" : e.fallbackModel ? `Par défaut (${esc(e.fallbackModel)})` : "Par défaut du moteur";
  // Barre latérale et fenêtre du moteur : un seul menu, tous les modèles de toutes les IA connectées.
  // Choisir un modèle d'une autre IA en fait le moteur principal, tout de suite.
  const connected = (state.engines ?? []).filter((x) => x.ready !== false && (x.models ?? []).length);
  const anySelect =
    compact && connected.length > 1
      ? modelPicker(
          `${e.name}|${e.choice.model ?? ""}`,
          `${connected
            .map(
              (x, i) => `${i ? "<ui-select-separator></ui-select-separator>" : ""}<ui-select-group>
                <ui-select-group-label>${esc(ENGINE_NAMES[x.name] ?? x.name)}</ui-select-group-label>
                ${modelItem(`${x.name}|`, `${ENGINE_NAMES[x.name] ?? x.name} · par défaut`)}
                ${shortModels(x, x.name === e.name ? e.choice.model : null).map((m) => modelItem(`${x.name}|${m.id}`, `${ENGINE_NAMES[x.name] ?? x.name} · ${m.name}`)).join("")}
              </ui-select-group>`,
            )
            .join("")}<ui-select-separator></ui-select-separator>${modelItem(MORE_MODELS, "Autres modèles…", true)}`,
          true,
        )
      : "";
  const modelSelect = anySelect
    ? anySelect
    : models.length
    ? modelPicker(e.choice.model ?? "", `${modelItem("", fallback)}${models.map((m) => modelItem(m.id, m.name)).join("")}`, false)
    : compact
      ? ""
      : `<p class="quiet">${e.modelsError ? `Liste des modèles indisponible : ${esc(e.modelsError)}` : "Liste des modèles pas encore lue."}</p>`;
  const about = !compact && current?.description ? `<p class="quiet engine-about">${esc(current.description)}</p>` : "";
  const effortSelect = models.length ? `${about}${effortSlider(e, current, idp, compact)}` : "";

  // Compact : réglages d'abord (ce qu'on change), quota ensuite (ce qu'on surveille).
  if (bare) return models.length ? `<div class="engine compact bare" data-engine="${e.name}"><div class="engine-fields">${modelSelect}${effortSelect}</div></div>` : "";
  return compact
    ? `<div class="engine compact" data-engine="${e.name}">${head}${problem}<div class="engine-fields">${modelSelect}${effortSelect}</div>${quota}</div>`
    : `<div class="engine" data-engine="${e.name}">${head}${problem}${quota}<div class="engine-fields">${modelSelect}${effortSelect}</div></div>`;
}

function renderEngines(list) {
  return `<section class="block" aria-labelledby="h-engines">
    <div class="block-head"><h2 class="block-title" id="h-engines">Moteurs</h2><button type="button" class="link" data-engines-refresh>Actualiser</button></div>
    ${list.map(renderEngine).join("")}
    <p class="quiet">Un nouveau choix vaut pour les prochaines tâches ; celles en cours gardent le leur. Plus d’effort : réponses plus réfléchies, plus lentes, et plus de quota consommé.</p>
  </section>`;
}

// Le curseur d'effort enregistre 300 ms après le dernier cran : au clavier ou en glissant,
// il reste actif (un curseur désactivé perdrait les flèches suivantes) et un seul envoi part.
const effortTimers = new WeakMap();
side.addEventListener("change", (e) => {
  const select = e.target.closest("[data-engine-model], [data-engine-effort]");
  // Le menu des modèles est traité par son « valuechange » (plus haut) : pas un second envoi.
  if (!select || select.tagName === "UI-SELECT") return;
  const box = select.closest("[data-engine]");
  if (select.type === "range") {
    clearTimeout(effortTimers.get(box));
    box.dataset.busy = "1"; // pas de reconstruction du bloc pendant le réglage
    effortTimers.set(box, setTimeout(() => void saveEngineChoice(box, select), 300));
    return;
  }
  void saveEngineChoice(box, select);
});

// Le menu des modèles (ui-sdk) annonce son nouveau choix avant de le poser : la valeur part avec l'envoi.
// Son événement ne remonte pas (bubbles: false) : écouté sur le document, en capture.
document.addEventListener("valuechange", (e) => {
  const picker = e.target.closest?.("ui-select[data-engine-model]");
  if (!picker) return;
  const value = e.detail?.value ?? "";
  // « Autres modèles… » : la liste complète est dans Réglages › Moteurs ; le choix actuel ne bouge pas.
  if (value === MORE_MODELS) {
    const before = picker.value;
    if (e.detail?.cancel) e.detail.cancel();
    else setTimeout(() => (picker.value = before));
    location.hash = "#reglages/moteurs";
    $("#engine-pop")?.hidePopover?.();
    renderView();
    return;
  }
  void saveEngineChoice(picker.closest("[data-engine]"), picker, value);
}, true);

async function saveEngineChoice(box, select, chosen) {
  const name = box.dataset.engine;
  const engine = (state.engines ?? []).find((x) => x.name === name);
  const picked = box.querySelector("[data-engine-model]");
  // Menu de toutes les IA : « moteur|modèle ». Un modèle d'une autre IA : elle devient le moteur principal.
  const pickedValue = select === picked && chosen !== undefined ? chosen : picked.value;
  if (picked.matches("[data-engine-any]") && select === picked) {
    const [engineName, modelId] = pickedValue.split("|");
    if (engineName !== name) {
      box.querySelector(".inline-error")?.remove();
      box.dataset.busy = "1";
      picked.disabled = true;
      try {
        await post("/api/engines/main", { engine: engineName, model: modelId || null, from: box.closest("#engine-side") ? "barre latérale" : "fenêtre du moteur" });
      } catch (err) {
        picked.value = `${name}|${engine?.choice.model ?? ""}`;
        box.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
      } finally {
        delete box.dataset.busy;
        picked.disabled = false;
      }
      return;
    }
  }
  const model = (picked.matches("[data-engine-any]") ? pickedValue.split("|")[1] : pickedValue) || null;
  const effortEl = box.querySelector("[data-engine-effort]");
  let effort = effortEl ? (effortEl.type === "range" ? JSON.parse(effortEl.dataset.stops)[Number(effortEl.value)] || null : effortEl.value || null) : null;
  // Auto : l'effort revient au moteur.
  if (select.matches("[data-effort-auto]")) effort = null;
  // Nouveau modèle : c'est le serveur qui remet ton niveau choisi s'il existe pour ce modèle (sinon Auto, sans l'oublier).
  const modelChange = select.matches("[data-engine-model]");
  const from = box.closest("#engine-side") ? "barre latérale" : box.closest("#engine-pop") ? "fenêtre du moteur" : "Plugins › Moteurs";
  if (!model) effort = null;
  box.querySelector(".inline-error")?.remove();
  box.dataset.busy = "1";
  // Un menu se fige pendant l'envoi ; le curseur reste utilisable (son focus aussi).
  if (select.tagName === "SELECT" || select.tagName === "UI-SELECT") box.querySelectorAll("select, ui-select").forEach((s) => (s.disabled = true));
  try {
    await post(`/api/engines/${name}`, modelChange ? { model, reason: "model", from } : { model, effort, from });
    delete box.dataset.busy;
    if (select.tagName === "SELECT") select.blur();
    if (select.tagName === "UI-SELECT") box.querySelectorAll("ui-select").forEach((s) => (s.disabled = false));
  } catch (err) {
    delete box.dataset.busy;
    // Refusé : les menus reviennent au choix enregistré.
    if (engine) {
      const pickedBack = box.querySelector("[data-engine-model]");
      pickedBack.value = pickedBack.matches("[data-engine-any]") ? `${name}|${engine.choice.model ?? ""}` : (engine.choice.model ?? "");
      const eff = box.querySelector("[data-engine-effort]");
      if (eff?.type === "range") {
        const stops = JSON.parse(eff.dataset.stops);
        const at = stops.indexOf(engine.choice.effort ?? "");
        if (at >= 0) eff.value = String(at);
        showEffort(eff.closest("[data-effort-box]"), Number(eff.value), at < 0); // crans et valeur reviennent aussi
      }
      else if (eff) eff.value = engine.choice.effort ?? "";
    }
    box.querySelectorAll("select, input, ui-select").forEach((s) => (s.disabled = false));
    box.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
}

side.addEventListener("click", async (e) => {
  const refresh = e.target.closest("[data-engines-refresh]");
  if (!refresh) return;
  refresh.disabled = true;
  refresh.textContent = "Lecture…";
  try {
    await post("/api/engines/refresh", {});
  } catch (err) {
    refresh.disabled = false;
    refresh.textContent = "Actualiser";
    refresh.parentElement.querySelector(".inline-error")?.remove();
    refresh.insertAdjacentHTML("afterend", `<span class="inline-error" role="alert"> ${esc(err.message)}</span>`);
  }
});



// « En faire le moteur principal » : tout de suite, sans redémarrer ; les tâches en cours gardent le leur.
side.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-engine-main]");
  if (!btn) return;
  btn.disabled = true;
  try {
    await post("/api/engines/main", { engine: btn.dataset.engineMain, from: "Réglages › Moteurs" });
  } catch (err) {
    btn.disabled = false;
    btn.closest("[data-engine]")?.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});
