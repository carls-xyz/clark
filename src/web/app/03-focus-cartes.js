// ── Focus à travers les mises à jour en direct ─────────────────────────
// Chaque mise à jour reconstruit le HTML : on retrouve l'élément qui avait le focus (même
// carte, même bouton) pour que le clavier ne retombe pas au début de la page.

const TEXT_INPUTS = new Set(["text", "search", "url", "tel", "email", "password"]);
/** Seuls ces champs ont un curseur à remettre en place (pas une date, pas un bouton). */
const hasCaret = (el) => el?.tagName === "TEXTAREA" || (el?.tagName === "INPUT" && TEXT_INPUTS.has(el.type));
const HOSTS = ["approval", "question", "mail", "initiative", "memory", "check", "engine", "post", "automation"];
const ACTIONS = ["answer", "option", "mail-action", "initiative-action", "memory-action", "check-action", "post-action", "auto", "heartbeat", "ah-days", "ah-page"];

function focusKey(root) {
  const el = document.activeElement;
  if (!el || el === root || !root.contains(el)) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const host = HOSTS.find((h) => el.closest(`[data-${h}]`));
  const hostSel = host ? `[data-${host}="${CSS.escape(el.closest(`[data-${host}]`).dataset[host.replace(/-(\w)/g, (_, c) => c.toUpperCase())])}"] ` : "";
  const action = ACTIONS.find((a) => el.hasAttribute(`data-${a}`));
  if (action) return `${hostSel}[data-${action}="${CSS.escape(el.getAttribute(`data-${action}`))}"]`;
  if (el.name) return `${hostSel}[name="${CSS.escape(el.name)}"]`;
  if (el.matches("[data-engines-refresh]")) return "[data-engines-refresh]";
  return null;
}

function restoreFocus(root, key) {
  if (!key || root.contains(document.activeElement)) return;
  root.querySelector(key)?.focus({ preventScroll: true });
}

const openLogGroups = new Set();
side.addEventListener(
  "toggle",
  (e) => {
    const g = e.target.closest?.("[data-log-group]");
    if (!g) return;
    const key = Number(g.dataset.logGroup);
    if (g.open) openLogGroups.add(key);
    else openLogGroups.delete(key);
  },
  true,
);

// L'agent de la conversation affichée (null : Clark) : avatar et nom des réponses, en-tête, champ.
let threadAgent = null;

/** Fil d'Ariane de l'en-tête : d'où vient le fil (dossier, projet, interlocuteur), puis son titre. */
function crumbHtml(from, title, { tip = title, extra = "" } = {}) {
  const head = `<span class="head-title" title="${esc(tip)}">${esc(title)}</span>`;
  return `<span class="crumb">${from ? `<span class="crumb-from">${esc(from)}</span><span class="crumb-sep" aria-hidden="true">/</span>` : ""}${head}${extra}</span>`;
}

/** En-tête de la conversation : « Clark », et le modèle propre à la conversation s'il y en a un. */
function renderChatHead(agent, title, conv = null) {
  const who = contactOf(agent);
  // Un modèle propre à la conversation (choisi en l'ouvrant) : dit dans l'en-tête, le sélecteur de la barre ne vaut pas pour elle.
  const own = conv?.engine ? `${ENGINE_NAMES[conv.engine] ?? conv.engine}${conv.model ? ` · ${(state.engines ?? []).find((e) => e.name === conv.engine)?.models?.find((m) => m.id === conv.model)?.name ?? conv.model}` : ""}` : "";
  const model = own ? `<span class="crumb-model" title="Modèle de cette conversation">${esc(own)}</span>` : "";
  // Une seule conversation : l'en-tête dit à qui tu parles ; une ancienne conversation relue garde son titre.
  $("#t-chat").innerHTML = pastId && title ? crumbHtml(who.name, title, { extra: model }) : crumbHtml("", who.name, { extra: model });
  if ($("#mode").value === "chat") input.placeholder = `Écrire à ${who.name}`;
}

// Conversation affichée et visible (l'ouverte, ou une passée qu'on relit) : ses réponses sont lues
// (une seule demande par nouveau message).
let seenSent = "";
function markSeen() {
  if (view !== "chat" || document.visibilityState !== "visible" || !state) return;
  if (pastId && pastConv?.id !== pastId) return; // pas encore affichée
  const shown = pastId ?? state.conversationId;
  const c = (state.conversations ?? []).find((x) => x.id === shown);
  if (!c?.unread) return;
  const key = `${c.id}:${c.unread}:${c.at}`;
  if (key === seenSent) return;
  seenSent = key;
  void post(`/api/conversations/${c.id}/seen`, {}).catch(() => (seenSent = ""));
}
document.addEventListener("visibilitychange", markSeen);

// ── Premier lancement : toi, le moteur, puis Google et les notes (facultatifs), puis la première demande ──
const WELCOME_KEY = "clark.accueil.masque";
const WELCOME_EXAMPLES = ["Fais le point sur mes mails de la semaine", "Prépare ma semaine avec mon agenda", "Lance une tâche de code sur un de mes projets"];

function welcomeSteps() {
  const engine = (state.engines ?? []).find((e) => e.ready !== false && e.main) ?? (state.engines ?? []).find((e) => e.ready !== false);
  const g = state.google ?? {};
  const vault = state.obsidian?.vault ?? null;
  const name = (state.settings ?? []).find((x) => x.key === "ownerName")?.value ?? "";
  return [
    {
      done: Boolean(name),
      title: name ? `Bonjour ${name}` : "Toi",
      detail: name ? "Clark te nomme ainsi dans ses consignes. Ton fuseau horaire se règle au même endroit." : "Ton prénom (et ton fuseau horaire) : Clark s'en sert pour ses consignes, ses routines et ses rappels.",
      action: "Renseigner",
      href: "#reglages/toi",
    },
    {
      done: Boolean(engine),
      title: engine ? "Moteur connecté" : "Connecter un moteur",
      detail: engine ? `${engine.name === "codex" ? "Codex" : "Claude"}${engine.account ? `, ${engine.account}` : ""}. Tu pourras en ajouter un autre dans les Réglages.` : "Claude ou Codex, avec ton abonnement ou une clé d'API : c'est lui qui réfléchit et répond.",
      action: "Connecter",
      href: "#reglages/moteurs",
    },
    {
      done: Boolean(g.connected),
      title: "Mails et agenda",
      detail: g.connected ? `Google, ${g.email ?? "connecté"}. Clark te demande ton accord avant d'envoyer.` : "Google : Clark lit tes mails et ton agenda, et te demande ton accord avant d'envoyer.",
      action: "Connecter Google",
      href: "#reglages/connexions",
    },
    {
      done: Boolean(vault),
      title: "Tes notes",
      detail: vault ? `Coffre Obsidian : ${vault.split("/").slice(-1)[0]}.` : "Ton coffre Obsidian : Clark y range ses souvenirs et y cherche tes notes.",
      action: "Choisir le dossier",
      href: "#reglages/connexions",
    },
  ];
}

/** L'accueil s'affiche tant qu'un réglage manque, sauf si l'utilisateur l'a masqué sur cet appareil. */
function welcomeNeeded() {
  let hidden = false;
  try {
    hidden = localStorage.getItem(WELCOME_KEY) === "1";
  } catch {}
  return !hidden && welcomeSteps().some((x) => !x.done);
}

function renderWelcome() {
  const steps = welcomeSteps();
  const done = steps.filter((x) => x.done).length;
  return `<section class="welcome" aria-labelledby="welcome-title">
    <span class="welcome-mark">${sprite("clark", { size: 48 })}</span>
    <h2 class="welcome-title" id="welcome-title">Clark est presque prêt</h2>
    <p class="welcome-lead">Connecte un moteur pour commencer. Tu pourras ajouter ton agenda, tes mails et tes notes à ton rythme.</p>
    <div class="welcome-card">
      <div class="welcome-progress-head"><span>À régler une fois</span><span class="welcome-count">${done} sur ${steps.length}</span></div>
      <div class="welcome-bar" role="progressbar" aria-label="Réglages faits" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${done}"><span data-pct="${Math.round((done / steps.length) * 100)}"></span></div>
      <ol class="welcome-steps">${steps
        .map(
          (x, i) => `<li class="welcome-step" data-done="${x.done}">
          <span class="welcome-dot" aria-hidden="true">${x.done ? '<svg viewBox="0 0 16 16" width="14" height="14" fill="none"><path d="m3.5 8.5 3 3 6-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' : i + 1}</span>
          <span class="welcome-text"><span class="welcome-step-title">${esc(x.title)}${x.done ? '<span class="visually-hidden"> (fait)</span>' : ""}</span><span class="welcome-step-detail">${esc(x.detail)}</span></span>
          ${x.done ? "" : `<a class="btn secondary welcome-action" href="${x.href}">${esc(x.action)}</a>`}
        </li>`,
        )
        .join("")}</ol>
    </div>
    <p class="welcome-next">Puis, ta première demande</p>
  </section>`;
}

document.addEventListener("click", (e) => {
  if (!e.target.closest("[data-welcome-skip]")) return;
  try {
    localStorage.setItem(WELCOME_KEY, "1");
  } catch {}
  renderThread();
});
document.addEventListener("click", (e) => {
  const ex = e.target.closest("[data-example]");
  if (!ex) return;
  input.value = ex.dataset.example;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.focus();
});

function renderThread() {
  const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 120;
  threadAgent = pastId ? (pastConv?.agent ?? null) : (state.conversationAgent ?? null);
  const openConv = (state.conversations ?? []).find((c) => c.id === (pastId ?? state.conversationId));
  renderChatHead(threadAgent, pastId ? (pastConv?.title ?? openConv?.title) : openConv?.title, openConv);
  if (!pastId) markSeen();
  // Conversation passée : ses messages seulement (les cartes et le travail en cours restent dans l'ouverte).
  if (pastId) return renderPastThread();
  const { messages, approvals } = state;
  // Le travail en cours de CETTE conversation seulement (une demande faite ailleurs ne s'affiche pas ici).
  const running = (state.running ?? []).filter((t) => t.conversationId === state.conversationId || t.conversationId == null);

  const empty = !messages.length && !approvals.length && !running.length && !state.posts.length && !state.questions.length && !(state.mails ?? []).length;
  // Conversation vide : le champ au milieu, comme une page blanche ; il descend au premier message.
  $("#view-chat").toggleAttribute("data-empty", empty);
  // Sous-conversation encore vide : son point de départ, puis le champ.
  if (empty && state.branch) {
    thread.innerHTML = branchOrigin();
    $("#empty-chips").hidden = true;
    return;
  }
  if (empty && welcomeNeeded()) {
    thread.innerHTML = renderWelcome();
    for (const bar of thread.querySelectorAll("[data-pct]")) bar.style.width = `${bar.dataset.pct}%`;
    $("#empty-chips").innerHTML = `${WELCOME_EXAMPLES.map((t) => `<button type="button" class="chip" data-example="${esc(t)}">${esc(t)}</button>`).join("")}
      <p class="welcome-note">Tes données sont stockées sur la machine qui héberge Clark. Tes demandes peuvent être transmises au moteur choisi. <button type="button" class="link welcome-skip" data-welcome-skip>Masquer cet accueil</button></p>`;
    $("#empty-chips").hidden = false;
    return;
  }
  if (empty) {
    const waiting = waitingCount();
    const today = new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    thread.innerHTML = `<div class="empty"><div class="empty-brand"><svg xmlns="http://www.w3.org/2000/svg" width="80" height="26" class="clark-wordmark" viewBox="-13 -14 444 144" role="img" aria-label="clark"><path fill="currentColor" fill-rule="evenodd" d="M99 55H76C72 47 64 43 53 43C37 43 26 54 26 68C26 83 37 94 53 94C64 94 73 89 77 81H99C94 101 76 113 53 113C25 113 5 94 5 68C5 42 25 24 53 24C76 24 94 36 99 55Z M111 3H132V111H111Z M223 26H244V111H223V101C216 109 206 113 193 113C166 113 147 94 147 68C147 42 166 24 193 24C206 24 216 29 223 37V26ZM222 68C222 53 211 43 196 43C180 43 168 54 168 68C168 83 180 94 196 94C211 94 222 83 222 68Z M258 62C258 38 273 24 297 24H313V44H299C286 44 279 51 279 64V111H258Z M325 3H346V64L383 26H410L373 64L413 111H385L357 78L346 89V111H325Z"/></svg></div><p class="empty-date">${esc(today)}</p></div>`;
    $("#empty-chips").innerHTML = `
      ${waiting ? `<a class="chip" href="#a-traiter">${waiting} chose${waiting > 1 ? "s" : ""} t'attend${waiting > 1 ? "ent" : ""}</a>` : ""}
      <button type="button" class="chip" data-start-mode="dev">Tâche de code</button>
      <button type="button" class="chip" data-start-mode="goal">Objectif</button>`;
    $("#empty-chips").hidden = false;
    return;
  }
  $("#empty-chips").hidden = true;

  const html = branchOrigin() + messagesHtml(messages);
  return finishThread(html, messages, nearBottom, running, approvals);
}

/** Le fil d'une conversation passée, relu tel quel ; écrire dedans la reprend. */
function renderPastThread() {
  $("#empty-chips").hidden = true;
  $("#view-chat").removeAttribute("data-empty");
  if (!pastConv || pastConv.id !== pastId) {
    thread.innerHTML = `<p class="quiet past-loading">Chargement de la conversation…</p>`;
    return;
  }
  const when = parseDate(pastConv.at).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  thread.innerHTML = `<div class="past-banner" role="note"><strong>${esc(pastConv.title)}</strong><span>Conversation du ${esc(when)}. Écris ci-dessous pour la reprendre : Clark retrouve ce fil.</span></div>${messagesHtml(pastConv.messages)}`;
  for (const m of pastConv.messages) seen.add(m.id);
  markSeen();
  if (pastScrolled !== pastId) {
    thread.scrollTop = thread.scrollHeight;
    pastScrolled = pastId;
  }
}

/** Les messages d'un fil : jours, notes du système regroupées, réponses de Clark. */
function messagesHtml(messages) {
  let html = "";
  // Le résumé replié des étapes, au-dessus de la première réponse de chaque tour (37-etapes.js).
  const convId = pastId ?? state.conversationId;
  loadWork(convId, messages);
  const firsts = workFirsts(messages);
  // Les cartes de mission (38-mission.js) : sous le dernier message qui parle de chaque tâche.
  const mentions = missionMentions(messages);
  const cardsAfter = (m) => (mentions.get(m.id) ?? []).map((id) => missionCard(devTaskById(id))).join("");
  let lastDay = null;
  let run = [];
  let prevRole = null;
  const flush = () => {
    if (run.length < 3) html += run.map((m) => renderMessage(m)).join("");
    else {
      const key = run[0].id;
      html += `<details class="log-group" data-log-group="${key}"${openLogGroups.has(key) ? " open" : ""}>
        <summary><span class="log-count">${run.length} événements</span><span class="body">${esc(run.at(-1).text)}</span></summary>
        ${run.map((m) => renderMessage(m)).join("")}
      </details>`;
    }
    run = [];
  };
  for (const m of messages) {
    const d = parseDate(m.at);
    if (!lastDay || !sameDay(d, lastDay)) {
      flush();
      html += `<div class="day">${dayLabel(d)}</div>`;
    }
    lastDay = d;
    if (m.role === "system") {
      if (firsts.has(m.id)) {
        flush();
        html += workBlock(m.taskId, convId);
      }
      run.push(m);
      if (mentions.has(m.id)) {
        flush();
        html += cardsAfter(m);
      }
    }
    else {
      flush();
      const work = firsts.has(m.id) ? workBlock(m.taskId, convId) : "";
      html += work + renderMessage(m, !work && m.role === "clark" && prevRole === `clark:${m.agent ?? ""}`) + cardsAfter(m);
    }
    prevRole = m.role === "system" ? prevRole : m.role === "clark" ? `clark:${m.agent ?? ""}` : m.role;
  }
  flush();
  return html;
}

function finishThread(html, messages, nearBottom, running, approvals) {
  // Les notes (dev, PR, souvenirs…) sont dans Activité : une ligne discrète dit combien depuis ton dernier message.
  const notes = pastId ? 0 : notesSinceLastAsk();
  if (notes) html += `<p class="thread-notes"><a href="#activite/notes">${notes} note${notes > 1 ? "s" : ""} dans le Journal depuis ton dernier message</a></p>`;
  html += state.posts.map(renderPost).join("");
  html += state.questions.map(renderQuestion).join("");
  html += approvals.map(renderApproval).join("");
  html += (state.mails ?? []).map(renderMailCard).join("");
  html += renderWorking(running);

  // Un aperçu vidéo n'est jamais redessiné : la lecture ne repart pas de zéro à chaque mise à jour.
  const keptPosts = [...thread.querySelectorAll("[data-post]")];
  // Une réponse libre en cours de saisie survit aux mises à jour en direct.
  const kept = [...thread.querySelectorAll("[data-question]")].filter((c) => {
    if (c.querySelector(".question-reading[open]")) return true;
    const input = c.querySelector("input");
    return input && (input.value || c.contains(document.activeElement));
  });
  // Pareil pour une question ou une retouche en cours de saisie dans une carte de mission (38-mission.js).
  for (const f of thread.querySelectorAll("[data-mission-form]")) {
    const area = f.querySelector("textarea");
    if (area && (area.value || f.contains(document.activeElement))) kept.push(f);
  }
  const focused = kept.find((c) => c.contains(document.activeElement)) ? document.activeElement : null;
  const caret = hasCaret(focused) ? [focused.selectionStart, focused.selectionEnd] : null;
  const threadKey = focusKey(thread);
  thread.innerHTML = html;
  for (const card of kept) {
    const fresh = thread.querySelector(card.dataset.missionForm ? `[data-mission-form="${card.dataset.missionForm}"]` : `[data-question="${card.dataset.question}"]`);
    if (fresh) fresh.replaceWith(card);
  }
  for (const card of keptPosts) {
    const fresh = thread.querySelector(`[data-post="${card.dataset.post}"]`);
    if (fresh) fresh.replaceWith(card);
  }
  if (focused && document.body.contains(focused)) {
    focused.focus({ preventScroll: true });
    if (caret) focused.setSelectionRange(caret[0], caret[1]);
  }
  restoreFocus(thread, threadKey);
  syncStage(thread);

  for (const m of messages) seen.add(m.id);
  if (nearBottom || firstRender || jumpBottom) thread.scrollTop = thread.scrollHeight;
  jumpBottom = false;
}

async function answerQuestion(card, answer) {
  card.querySelectorAll("button, input").forEach((el) => (el.disabled = true));
  try {
    await post(`/api/questions/${card.dataset.question}`, { answer });
  } catch (err) {
    card.querySelectorAll("button, input").forEach((el) => (el.disabled = false));
    card.querySelector(".inline-error")?.remove();
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
}

side.addEventListener("click", (e) => {
  const option = e.target.closest("[data-option]");
  if (!option) return;
  const card = option.closest("[data-question]");
  const q = state.questions.find((x) => String(x.id) === card.dataset.question);
  if (q) void answerQuestion(card, q.options[Number(option.dataset.option)]);
});

side.addEventListener("submit", (e) => {
  const form = e.target.closest("[data-question] .question-free");
  if (!form) return;
  e.preventDefault();
  const answer = form.elements.answer.value.trim();
  if (!answer) {
    form.elements.answer.focus();
    return;
  }
  void answerQuestion(form.closest("[data-question]"), answer);
});

side.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-answer]");
  if (!button) return;
  const card = button.closest("[data-approval]");
  card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await post(`/api/approvals/${card.dataset.approval}`, { ok: button.dataset.answer === "ok" });
  } catch (err) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = false));
    card.querySelector(".inline-error")?.remove();
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  }
});

