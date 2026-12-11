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
  const open = box.querySelector("details")?.open;
  const focused = box.contains(document.activeElement) ? document.activeElement : null;
  const summary = run ? `${run} agent${run > 1 ? "s" : ""} en cours` : "Activité et quotas";
  const html = `<details${open ? " open" : ""}><summary>${summary}</summary><div class="side-meters">${quota}${agents}</div></details>`;
  if (box.dataset.rendered === html) return;
  box.dataset.rendered = html;
  box.innerHTML = html;
  if (focused) (focused.matches("summary") ? box.querySelector("summary") : [...box.querySelectorAll("a")].find((a) => a.href === focused.href))?.focus({ preventScroll: true });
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
    <span class="side-lead-text"><span class="side-lead-name">Conversation</span><span class="side-lead-role">${busy ? "écrit…" : esc(clark.name)}</span></span>
    ${unread ? `<span class="side-count" aria-label="${unread} non lu${unread > 1 ? "s" : ""}">${unread}</span>` : ""}
  </a>`;
  // Tes agents perso seulement, chacun avec son bonhomme ; un clic ouvre la page Agents. L'équipe de Clark
  // (recherche, rédaction, relecture, contenu) n'y est pas : elle ne sert qu'en mode équipe, rarement, et
  // reste présentée dans la page Agents.
  const members = (state.customAgents ?? [])
    .map((a) => ({ role: a.role, name: a.name, badge: a.specialty }))
    .map((m) => `<a class="side-member" href="#agents" title="${esc(`${m.name} · ${m.badge ?? ""}`)}">${sprite(agentRole(m.role), { size: 26 })}<span class="side-member-name">${esc(m.name)}</span></a>`)
    .join("");
  box.innerHTML = `${lead}<div class="side-section-head"><a href="#agents" class="side-section-title">Agents</a><a href="#reglages/seul" class="side-section-title">Routines</a><a class="side-icon side-add" href="#agents" title="Créer un agent" aria-label="Créer un agent"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg></a></div>
    ${members ? `<div class="side-members">${members}</div>` : ""}`;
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

// La connexion change sans nouvel état (coupure) : le compte le dit tout de suite.
new MutationObserver(() => renderSideAccount()).observe(document.getElementById("status"), { attributes: true, attributeFilter: ["data-state"] });
