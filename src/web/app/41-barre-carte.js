// ── Barre dépliée, en une carte (inspirée d'Agentik) : compteurs, équipe, compte ──
// Redessinée avec la liste des tâches (renderThreads). Rien n'y est estimé : les chiffres sont ceux de l'état.

/** Un anneau de progression : seulement là où il y a une vraie limite (quota, agents en même temps). */
function sideRing(ratio, text) {
  const r = 15;
  const c = 2 * Math.PI * r;
  const used = Math.max(0, Math.min(1, ratio));
  return `<svg class="side-ring" viewBox="0 0 36 36" width="40" height="40" aria-hidden="true">
    <circle cx="18" cy="18" r="${r}" class="side-ring-track" />
    <circle cx="18" cy="18" r="${r}" class="side-ring-used" stroke-dasharray="${(used * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 18 18)" />
    <text x="18" y="18" class="side-ring-text">${esc(text)}</text>
  </svg>`;
}

function sideStat({ href, figure, label, sub, aria }) {
  return `<a class="side-stat" href="${href}" aria-label="${esc(aria)}">${figure}<span class="side-stat-label">${esc(label)}</span><span class="side-stat-sub">${esc(sub)}</span></a>`;
}

function renderSideStats() {
  const box = document.getElementById("side-stats");
  if (!box || !state) return;
  // Quota : la fenêtre de 5 h du moteur principal, telle que lue (sinon « — »).
  const q = state.quota;
  const w5 = q?.windows?.[0];
  const w7 = q?.windows?.[1];
  const quota = w5
    ? sideStat({ href: "#sante", figure: sideRing(w5.usedPercent / 100, `${Math.round(w5.usedPercent)}%`), label: "Quota", sub: w7 ? `7 j : ${Math.round(w7.usedPercent)} %` : w5.label, aria: `Quota utilisé : ${Math.round(w5.usedPercent)} % sur 5 h${w7 ? `, ${Math.round(w7.usedPercent)} % sur 7 jours` : ""}` })
    : sideStat({ href: "#sante", figure: `<span class="side-figure">—</span>`, label: "Quota", sub: "pas encore lu", aria: "Quota : pas encore lu" });
  // Agents : ce qui tourne, sur le plafond réglé (Réglages › Moteurs).
  const max = Number((state.settings ?? []).find((s) => s.key === "maxAgents")?.value) || 3;
  const run = (state.running ?? []).filter((t) => t.parentId == null).length;
  const agents = sideStat({ href: "#journal", figure: sideRing(run / max, String(run)), label: "Agents", sub: `sur ${max}`, aria: `${run} agent${run > 1 ? "s" : ""} au travail sur ${max} au plus` });
  // À traiter : un nombre, sans limite, donc sans anneau.
  const waiting = waitingCount();
  const todo = sideStat({ href: "#a-traiter", figure: `<span class="side-figure">${waiting}</span>`, label: "À traiter", sub: waiting ? "t'attend" : "rien", aria: `${waiting} chose${waiting > 1 ? "s" : ""} à traiter` });
  box.innerHTML = quota + agents + todo;
}

function renderSideTeam() {
  const box = document.getElementById("side-team");
  if (!box || !state) return;
  const c = (state.conversations ?? []).find((x) => x.id === state.conversationId);
  const busy = convBusy(state.conversationId);
  const current = view === "chat" && !pastId;
  const unread = current ? 0 : (c?.unread ?? 0);
  const clark = contactOf(null);
  const lead = `<a class="side-lead" href="#conversation"${current ? ' aria-current="page"' : ""}>
    <span class="side-lead-avatar">${mascotSvg(busy ? "working" : "idle")}</span>
    <span class="side-lead-text"><span class="side-lead-name">${esc(clark.name)}</span><span class="side-lead-role">${busy ? "écrit…" : esc(clark.badge ?? "Chef d'orchestre")}</span></span>
    ${unread ? `<span class="side-count" aria-label="${unread} non lu${unread > 1 ? "s" : ""}">${unread}</span>` : ""}
  </a>`;
  // L'équipe de Clark, puis tes agents perso : chacun avec son bonhomme. Un clic ouvre la page Agents.
  const team = (state.contacts ?? []).filter((x) => x.role);
  const mine = (state.customAgents ?? []).map((a) => ({ role: a.role, name: a.name, badge: a.specialty }));
  const members = [...team, ...mine]
    .map((m) => `<a class="side-member" href="#agents" title="${esc(`${m.name} · ${m.badge ?? ""}`)}">${sprite(agentRole(m.role), { size: 26 })}<span class="side-member-name">${esc(m.name)}</span></a>`)
    .join("");
  box.innerHTML = `<div class="side-section-head"><h2 class="side-section-title">Équipe</h2><a class="side-icon side-add" href="#agents" title="Créer un agent" aria-label="Créer un agent"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg></a></div>
    ${lead}
    <div class="side-members">${members}</div>`;
}

function renderSideAccount() {
  const box = document.getElementById("side-account");
  if (!box || !state) return;
  const name = (state.settings ?? []).find((s) => s.key === "ownerName")?.value?.trim() || "Toi";
  const initials = name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  const st = document.getElementById("status")?.dataset.state;
  const line = st === "online" ? "Clark en ligne" : st === "offline" ? "Clark hors ligne" : "connexion…";
  box.innerHTML = `<span class="side-avatar" aria-hidden="true">${esc(initials)}</span>
    <span class="side-account-text"><span class="side-account-name">${esc(name)}</span><span class="side-account-state" data-state="${esc(st ?? "connecting")}">${line}</span></span>
    <a class="side-icon" href="#reglages" title="Réglages" aria-label="Réglages"><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle cx="8" cy="8" r="2.2" stroke="currentColor" stroke-width="1.4" fill="none" /><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg></a>`;
}

function renderSide() {
  renderSideStats();
  renderSideTeam();
  renderSideAccount();
  const waiting = waitingCount();
  const badge = document.getElementById("side-waiting");
  if (badge) {
    badge.hidden = !waiting;
    badge.textContent = waiting ? String(waiting) : "";
  }
}

// Précédent / suivant : l'historique de la page (les sections sont des adresses #…).
document.addEventListener("click", (e) => {
  const b = e.target.closest?.("[data-history]");
  if (!b) return;
  if (b.dataset.history === "back") history.back();
  else history.forward();
});

// La connexion change sans nouvel état (coupure) : le compte le dit tout de suite.
new MutationObserver(() => renderSideAccount()).observe(document.getElementById("status"), { attributes: true, attributeFilter: ["data-state"] });
