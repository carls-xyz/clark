// ── Bandeau d'accord : la décision en attente, collée au champ de message ──
// La carte complète reste dans le fil (c'est le contexte) ; le bandeau la rend accessible sans remonter.
// Il se retire tant que la carte elle-même est à l'écran : jamais deux fois les mêmes boutons sous les yeux.
// Un mail se relit avant de partir : « Relire le mail » déplie le bandeau vers le haut, le champ ne bouge pas.

let askBarId = null; // la décision montrée (gardée tant qu'elle attend)
let askBarOpen = null; // le mail déplié dans le bandeau

const ASK_NEXT = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/** L'action en une ligne : « iMessage à Julie · Bonjour… », « Commande shell · npm run build ». */
function askLine(summary) {
  const lines = summary.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && lines[0].endsWith(":")) return `${lines[0].replace(/\s*:$/, "")} · ${lines[1]}`;
  return lines[0] ?? summary;
}

function askBarItems() {
  const approvals = (state?.approvals ?? []).map((a) => ({
    key: `a:${a.id}`,
    sel: `[data-approval="${CSS.escape(a.id)}"]`,
    who: a.devTask ? `Tâche dev #${a.devTask}` : a.agent ? (a.agent.startsWith("Objectif") || a.agent.startsWith("Automatisation") ? a.agent : `Le ${a.agent}`) : "Clark",
    line: askLine(a.summary),
    code: a.tool === "Bash",
    attrs: `data-approval="${esc(a.id)}"`,
  }));
  const mails = (state?.mails ?? []).map((m) => ({ key: `m:${m.id}`, sel: `[data-mail="${m.id}"]`, who: "Clark", line: `Mail à ${m.to} · ${m.subject}`, attrs: `data-mail="${m.id}"`, mail: m }));
  return [...approvals, ...mails];
}

/** La carte de cette décision est-elle assez visible dans le fil pour qu'on y réponde directement ? */
function askCardVisible(item) {
  const card = thread.querySelector(item.sel);
  if (!card) return false;
  const t = thread.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  const seen = Math.min(c.bottom, t.bottom) - Math.max(c.top, t.top);
  return seen >= Math.min(c.height, t.height) * 0.6;
}

function askBarHtml(item, i, n) {
  const title = n > 1 ? `${n} décisions en attente` : item.mail ? (item.mail.reply ? "Clark veut répondre à un mail" : "Clark veut envoyer un mail") : `${item.who} attend ton accord`;
  const next = n > 1 ? `<button type="button" class="icon-btn ask-bar-next" data-ask-next aria-label="Décision suivante (${i + 1} sur ${n})" title="Décision suivante">${ASK_NEXT}</button>` : "";
  const count = n > 1 ? `<span class="quiet">${i + 1} sur ${n}</span>` : "";
  const what = n > 1 ? `${item.who} · ${item.line}` : item.line;
  if (item.mail && askBarOpen === item.key) {
    const m = item.mail;
    return `<div class="ask-bar-inner is-open" ${item.attrs}>
      <p class="ask-bar-title"><span class="ask-bar-dot" aria-hidden="true"></span>${m.reply ? "Clark veut répondre à un mail" : "Clark veut envoyer un mail"}${count ? ` ${count}` : ""}</p>
      <dl class="mail-head ask-bar-mail"><dt>À</dt><dd>${esc(m.to)}</dd>${m.cc ? `<dt>Cc</dt><dd>${esc(m.cc)}</dd>` : ""}<dt>Objet</dt><dd>${esc(m.subject)}</dd></dl>
      <pre class="mail-body ask-bar-body">${esc(m.body)}</pre>
      <div class="ask-bar-actions">
        <button type="button" class="btn primary" data-mail-action="send">Envoyer</button>
        <button type="button" class="btn secondary" data-mail-action="refuse">Refuser</button>
        <button type="button" class="btn ghost" data-ask-fold>Replier</button>
        ${next}
      </div>
    </div>`;
  }
  const actions = item.mail
    ? `<button type="button" class="btn primary" data-ask-unfold>Relire le mail</button><button type="button" class="btn secondary" data-mail-action="refuse">Refuser</button>`
    : `<button type="button" class="btn primary" data-answer="ok">Valider</button><button type="button" class="btn secondary" data-answer="no">Refuser</button><button type="button" class="btn ghost" data-ask-context>Voir le contexte</button>`;
  return `<div class="ask-bar-inner" ${item.attrs}>
      <div class="ask-bar-text">
        <p class="ask-bar-title"><span class="ask-bar-dot" aria-hidden="true"></span>${esc(title)}${count ? ` ${count}` : ""}</p>
        <p class="ask-bar-what${item.code ? " is-code" : ""}" title="${esc(what)}">${esc(what)}</p>
      </div>
      <div class="ask-bar-actions">${actions}${next}</div>
    </div>`;
}

function renderAskBar() {
  const bar = $("#ask-bar");
  if (!bar) return;
  const items = view === "chat" && !pastId ? askBarItems() : [];
  if (!items.some((x) => x.key === askBarId)) askBarId = items[0]?.key ?? null;
  if (askBarOpen && !items.some((x) => x.key === askBarOpen)) askBarOpen = null;
  const i = items.findIndex((x) => x.key === askBarId);
  const item = items[i];
  if (!item || (askBarOpen !== item.key && askCardVisible(item))) {
    bar.hidden = true;
    bar.innerHTML = "";
    delete bar.dataset.key;
    return;
  }
  const key = `${item.key}|${i}|${items.length}|${askBarOpen === item.key}`;
  // Pas de redessin pendant la réponse à CETTE décision (boutons désactivés) ; une autre décision, si.
  const answering = bar.dataset.key?.startsWith(`${item.key}|`) && bar.querySelector("button:disabled");
  if (bar.dataset.key !== key && !answering) {
    const focused = bar.contains(document.activeElement);
    bar.innerHTML = askBarHtml(item, i, items.length);
    bar.dataset.key = key;
    if (focused) bar.querySelector(".btn.primary, [data-ask-next]")?.focus();
  }
  bar.hidden = false;
}

document.addEventListener("click", (e) => {
  if (!e.target.closest("#ask-bar")) return;
  const items = askBarItems();
  if (e.target.closest("[data-ask-next]")) {
    const i = items.findIndex((x) => x.key === askBarId);
    askBarId = items[(i + 1) % items.length]?.key ?? null;
    askBarOpen = null;
    renderAskBar();
    $("#ask-bar [data-ask-next]")?.focus();
    return;
  }
  if (e.target.closest("[data-ask-unfold]")) {
    askBarOpen = askBarId;
    renderAskBar();
    $("#ask-bar [data-mail-action='send']")?.focus();
    return;
  }
  if (e.target.closest("[data-ask-fold]")) {
    askBarOpen = null;
    renderAskBar();
    $("#ask-bar [data-ask-unfold]")?.focus();
    return;
  }
  if (e.target.closest("[data-ask-context]")) {
    const item = items.find((x) => x.key === askBarId);
    const card = item && thread.querySelector(item.sel);
    if (!card) return;
    card.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    card.setAttribute("tabindex", "-1");
    card.focus({ preventScroll: true });
  }
});

thread.addEventListener("scroll", () => renderAskBar(), { passive: true });
window.addEventListener("resize", () => renderAskBar());
