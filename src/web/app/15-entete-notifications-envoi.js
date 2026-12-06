// ── En-tête et bandeaux ─────────────────────────────────────────────────

function renderChrome() {
  const { clark, checks, approvals, proposals } = state;
  const engine = clark.engine;
  const notices = [];
  if (clark.demo) notices.push(`<p class="notice"><strong>Démo.</strong> Faux agent et données fictives : rien n'est réellement lu, écrit ni envoyé.</p>`);
  if (engine.problem) {
    // La commande éventuelle est isolée dans un bloc copiable.
    const [lead, command] = engine.problem.split(/ : (?=(?:CODEX_HOME|CLAUDE_CONFIG_DIR)=)/);
    notices.push(
      `<div class="notice warn"><strong>Clark ne peut pas répondre.</strong> ${esc(lead)}${command ? ` :<pre class="notice-cmd">${esc(command)}</pre>Puis relance <code>npm start</code>.` : ""}</div>`,
    );
  }
  $("#notices").innerHTML = notices.join("");

  // Le nombre d'éléments qui t'attendent, visible dans l'onglet même en arrière-plan.
  const titleCount = approvals.length + state.questions.length + checks.length + state.posts.length + (state.mails ?? []).length;

  const base = approvals.length || (state.mails ?? []).length ? "Clark · accord demandé" : state.questions.length ? "Clark · question pour toi" : "Clark";
  document.title = titleCount ? `(${titleCount}) ${base}` : base;
}

// ── Notifications (idée reprise d'Orca : être prévenu quand un agent finit ou attend) ──

const notifySupported = "Notification" in window;
let notifyOn = false;
try {
  notifyOn = notifySupported && Notification.permission === "granted" && localStorage.getItem("clark-notify") !== "off";
} catch {}
let known = null; // ce qui était déjà là au dernier rendu : seuls les nouveaux événements notifient

function eventsOf(s) {
  return {
    approvals: new Set(s.approvals.map((a) => a.id)),
    questions: new Set(s.questions.map((q) => q.id)),
    checks: new Set(s.checks.map((c) => c.id)),
    initiatives: new Set((s.initiatives ?? []).map((i) => i.id)),
    mails: new Set((s.mails ?? []).map((m) => m.id)),
    posts: new Set((s.posts ?? []).map((p) => p.id)),
    lastReply: s.messages.filter((m) => m.role === "clark").at(-1)?.id ?? 0,
  };
}

/** Lecteur d'écran : on annonce seulement ce qui vient d'arriver, pas tout le fil. */
function announceNew(before, now) {
  const lines = [];
  if (state.approvals.some((x) => !before.approvals.has(x.id))) lines.push("Clark demande ton accord.");
  if (state.questions.some((x) => !before.questions.has(x.id))) lines.push("Une question t'attend.");
  if ((state.mails ?? []).some((x) => !before.mails.has(x.id))) lines.push("Un mail attend ton accord.");
  if (now.lastReply > before.lastReply) lines.push("Clark a répondu.");
  if (lines.length) $("#announce").textContent = lines.join(" ");
}

/** Heures calmes, heure de Paris (même règle que le serveur). */
function quietNow(prefs) {
  if (!prefs.quiet.on) return false;
  const [h, m] = new Date().toLocaleTimeString("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit", hour12: false }).split(":").map(Number);
  const t = h * 60 + m;
  const at = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3));
  const a = at(prefs.quiet.from);
  const b = at(prefs.quiet.to);
  return a === b ? false : a < b ? t >= a && t < b : t >= a || t < b;
}

function notifyNew() {
  const now = eventsOf(state);
  const before = known;
  known = now;
  if (before) announceNew(before, now);
  if (!before || !notifyOn || !document.hidden) return;
  // Réglages › Notifications : ce genre part-il sur le navigateur, et pas pendant les heures calmes ?
  const prefs = state.notify?.prefs;
  const wants = (kind) => {
    if (!prefs) return true;
    const route = kind === "alert" ? "health" : kind;
    if (!prefs.routes[route]?.browser) return false;
    return !(quietNow(prefs) && !((kind === "approval" && prefs.quiet.approvals) || (kind === "alert" && prefs.quiet.alerts !== false)));
  };
  const show = (title, body, tag, kind = "approval") => {
    if (!wants(kind)) return;
    try {
      const n = new Notification(title, { body: body.slice(0, 180), tag, icon: "/favicon.svg" });
      n.onclick = () => {
        window.focus();
        n.close();
      };
    } catch {}
  };
  for (const q of state.questions) if (!before.questions.has(q.id)) show(`${q.agent ? `Le ${q.agent}` : "Clark"} te pose une question`, q.question, `q${q.id}`);
  for (const a of state.approvals) if (!before.approvals.has(a.id)) show(`${a.agent ? `Le ${a.agent}` : "Clark"} demande ton accord`, a.summary, `a${a.id}`);
  for (const c of state.checks) if (!before.checks.has(c.id)) show("Tâche à vérifier", c.prompt, `c${c.id}`);
  for (const p of state.posts ?? []) if (!before.posts.has(p.id)) show("Contenu à valider", p.title, `p${p.id}`);
  for (const m of state.mails ?? []) if (!before.mails.has(m.id)) show(`Mail à valider pour ${m.to}`, m.subject, `m${m.id}`);
  for (const i of state.initiatives ?? []) if (!before.initiatives.has(i.id)) show(`Clark te propose : ${i.title}`, i.why, `i${i.id}`, "proposals");
  if (now.lastReply > before.lastReply) {
    const m = state.messages.find((x) => x.id === now.lastReply);
    if (m) show("Clark a répondu", m.text.replace(/[*`]/g, ""), "reply", "reply");
  }
}

async function toggleNotifications() {
  if (!notifySupported) return;
  if (notifyOn) {
    notifyOn = false;
    try {
      localStorage.setItem("clark-notify", "off");
    } catch {}
  } else {
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    notifyOn = permission === "granted";
    try {
      localStorage.setItem("clark-notify", notifyOn ? "on" : "off");
    } catch {}
  }
  render();
}

function notifyControl() {
  if (!notifySupported) return `<p class="channels">Notifications : non prises en charge par ce navigateur</p>`;
  if (Notification.permission === "denied")
    return `<p class="channels">Notifications : bloquées par le navigateur (à autoriser dans les réglages du site)</p>`;
  return `<p class="channels">Notifications du navigateur : ${notifyOn ? "activées" : "désactivées"} <button type="button" class="link" id="notify-toggle">${notifyOn ? "Désactiver" : "Activer"}</button></p>`;
}

function render() {
  renderChrome();
  $("#stop-reply").hidden = !activeReply();
  renderMic();
  renderMascot();
  renderBrowserLive();
  renderCommandItems();
  renderProjectOptions();
  renderThread();
  renderThreads();
  renderFoot();
  renderTermCount();
  renderIdeasCount();
  renderHealthCount();
  renderCodeCount();
  renderMacOnly();
  renderCalendarCount();
  renderView();
  renderActPanel();
  renderAskBar();
  markMotion();
  if (view === "inbox") scheduleHistory();
  notifyNew();
  firstRender = false;
}

// Les délais des validations se mettent à jour sans attendre un changement.
setInterval(() => {
  document.querySelectorAll("[data-expires]").forEach((el) => (el.textContent = expiresIn(Number(el.dataset.expires))));
}, 30_000);

// Le logo : Clark lui-même.
$(".mark").outerHTML = `<span class="mark" aria-hidden="true">${sprite("clark", { size: 20 })}</span>`;

// ── Envoi ───────────────────────────────────────────────────────────────

const autosize = () => {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight + 2, 220)}px`;
};

// « / » au début du message : les commandes perso, dans l'Autocomplete de ui-sdk (flèches,
// Entrée pour choisir, Échap pour fermer, annoncé aux lecteurs d'écran). Toutes commencent
// par « / » : un message ordinaire n'ouvre jamais la liste.
let commandItemsKey = "";
function renderCommandItems() {
  const list = $("#command-list");
  const commands = state?.commands ?? [];
  const key = commands.map((c) => `${c.name}|${c.description}|${c.mode}`).join("\n");
  if (!list || key === commandItemsKey) return;
  commandItemsKey = key;
  list.innerHTML = commands
    .map(
      (c) => `<ui-autocomplete-item value="/${esc(c.name)} " label="/${esc(c.name)}">
        <code>/${esc(c.name)}</code> <span data-slot="hint">${esc(c.description || modeNames[c.mode])}</span>
      </ui-autocomplete-item>`,
    )
    .join("");
}
// Sans suggestion qui correspond, le composant reste « ouvert » mais vide : ça ne compte pas.
const commandListOpen = () =>
  Boolean($("#command-ac ui-autocomplete-content")?.hasAttribute("data-open") && $("#command-list ui-autocomplete-item:not([hidden])"));

input.addEventListener("input", () => {
  autosize();
  send.disabled = !input.value.trim();
  sendError.hidden = true;
});

input.addEventListener("keydown", (e) => {
  // Liste des commandes ouverte : Entrée choisit la suggestion, elle n'envoie pas le message.
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !e.defaultPrevented && !commandListOpen()) {
    e.preventDefault();
    $("#composer").requestSubmit();
  }
});

function activeReply() {
  const id = pastId ?? state?.conversationId;
  return view === "chat" && id != null
    ? state?.running?.find((task) => task.conversationId === id && task.stoppable)
    : undefined;
}

$("#stop-reply").addEventListener("click", async (event) => {
  const task = activeReply();
  if (!task) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await post(`/api/tasks/${task.id}/stop`, {});
    button.hidden = true;
    input.focus();
  } catch (err) {
    sendError.textContent = err.message;
    sendError.hidden = false;
  } finally {
    button.disabled = false;
  }
});

let sending = false;
$("#composer").addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = input.value;
  const text = raw.trim();
  if (!text || sending) return; // Entrée maintenue ou double clic : un seul envoi
  sending = true;
  send.disabled = true;
  try {
    const mode = $("#mode").value;
    if (mode === "dev" || mode === "dev-split" || mode === "dev-compare" || mode === "dev-binome") {
      let projectId = Number($("#dev-project").value);
      if (!projectId) throw new Error("Ajoute d'abord un projet : « Nouveau projet… » dans le choix du projet.");
      // La consigne parle d'un autre projet que celui de la puce (« sur mon portfolio », puce sur clark) : on demande.
      const named = projectNamedIn(text, projectId);
      if (named) {
        const chosen = (state.dev?.projects ?? []).find((p) => p.id === projectId);
        if (await ask(`Ta consigne parle de ${named.name}`, `La tâche partirait sur « ${chosen?.name ?? "?"} », le projet choisi dans la barre. La lancer plutôt sur « ${named.name} » ?`, `Lancer sur ${named.name}`, `Garder ${chosen?.name ?? "ce projet"}`)) {
          projectId = named.id;
          $("#dev-project").value = String(named.id);
        }
      }
      const compare = mode === "dev-compare" ? comparePairs().find((x) => x.value === $("#compare-pair").value)?.sides : undefined;
      if (mode === "dev-compare" && !compare) throw new Error("Choisis les deux agents à comparer.");
      const autopilot = mode !== "dev-compare" && $("#dev-autopilot").checked;
      // Depuis une conversation, elle reste le point de retour : on y reste, la carte de la tâche s'y affiche.
      const fromChat = view === "chat" && !pastId && (mode === "dev" || mode === "dev-binome");
      const r = await postDevTask({ projectId, instruction: text, engine: "", split: mode === "dev-split", binome: mode === "dev-binome", autopilot, ...(compare ? { compare } : {}), ...(fromChat ? { from: "conversation" } : {}) });
      if (r && !fromChat) location.hash = mode === "dev-split" ? `#groupe/${r.id}` : `#dev/${r.id}`;
    } else {
      // Écrire dans une conversation passée la reprend : elle redevient l'ouverte, avec son fil.
      if (pastId) {
        await post(`/api/conversations/${pastId}/open`, {});
        location.hash = "#conversation";
      }
      const r = await post("/api/messages", { text, mode, ...(attachments.length ? { attachments: attachments.map((a) => a.path) } : {}) });
      attachments = [];
      renderAttachments();
      if (r.kind === "goal" && r.id) location.hash = `#objectif/${r.id}`;
    }
    // Objectif ou tâche dev : une demande à part ; on revient au message simple.
    if (mode !== "chat" && mode !== "team") setMode("chat");
    // Ce qui a été tapé pendant l'envoi reste dans le champ.
    if (input.value === raw) input.value = "";
    autosize();
    thread.scrollTop = thread.scrollHeight;
  } catch (err) {
    sendError.textContent = `Message non envoyé : ${err.message}`;
    sendError.hidden = false;
  } finally {
    sending = false;
    send.disabled = !input.value.trim();
  }
});

// Une réponse proposée par Clark : envoyée telle quelle comme ton message, dans la même conversation.
// Ce que tu as commencé à taper reste dans le champ. Une tâche dev ou un objectif choisis dans le mode
// ne s'appliquent pas : c'est une réponse à Clark.
thread.addEventListener("click", async (e) => {
  const b = e.target.closest?.("[data-suggestion]");
  if (!b || sending) return;
  const text = b.dataset.suggestion;
  sending = true;
  const group = b.closest(".msg-replies");
  group?.querySelectorAll("button").forEach((x) => (x.disabled = true));
  try {
    if (pastId) {
      await post(`/api/conversations/${pastId}/open`, {});
      location.hash = "#conversation";
    }
    await post("/api/messages", { text, mode: $("#mode").value === "team" ? "team" : "chat" });
    jumpBottom = true;
    sendError.hidden = true;
  } catch (err) {
    group?.querySelectorAll("button").forEach((x) => (x.disabled = false));
    sendError.textContent = `Message non envoyé : ${err.message}`;
    sendError.hidden = false;
  } finally {
    sending = false;
  }
});

// Dans une conversation avec un agent : en commencer une autre avec lui.
$("#head-new").addEventListener("click", async (e) => {
  const agent = e.currentTarget.dataset.agent || null;
  try {
    if (pastId) location.hash = "#conversation";
    await post("/api/conversation/new", { agent });
    location.hash = "#conversation";
    input.focus();
  } catch (err) {
    sendError.textContent = `Nouvelle conversation impossible : ${err.message}`;
    sendError.hidden = false;
  }
});

$("#conv-search").addEventListener("input", (e) => {
  listQuery = e.target.value;
  if (state) renderThreads();
});

// « + » : la fenêtre « Nouvelle conversation » (34-nouvelle-conversation.js).
$("#new-conversation").addEventListener("click", () => openNewConversation());

/** Le projet nommé dans une consigne, quand ce n'est pas celui choisi (et que celui-ci n'y est pas nommé). */
function projectNamedIn(text, chosenId) {
  const norm = (x) => x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const t = norm(text);
  const has = (p) => new RegExp(`\\b${norm(p.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(t);
  const projects = state.dev?.projects ?? [];
  const chosen = projects.find((p) => p.id === chosenId);
  if (chosen && has(chosen)) return null;
  const named = projects.filter((p) => p.id !== chosenId && has(p));
  return named.length === 1 ? named[0] : null;
}

// Le choix du projet n'apparaît que pour une tâche dev.
const MODE_NAMES = { team: "Équipe", goal: "Objectif", dev: "Tâche de code", "dev-split": "Tâche de code", "dev-compare": "Tâche de code", "dev-binome": "Tâche de code" };
// Tâche de code en cours de saisie : Clark prépare la copie du projet pendant que tu tapes.
const prewarmAt = new Map();
function prewarm() {
  if (!$("#mode").value.startsWith("dev")) return;
  const id = Number($("#dev-project").value);
  if (!id || Date.now() - (prewarmAt.get(id) ?? 0) < 4 * 60_000) return;
  prewarmAt.set(id, Date.now());
  void post("/api/dev/prewarm", { projectId: id }).catch(() => prewarmAt.delete(id));
}
$("#dev-project").addEventListener("change", prewarm);
input.addEventListener("input", () => {
  if (input.value.length > 8) prewarm();
});

function setMode(mode) {
  $("#mode").value = mode;
  $("#dev-project").hidden = !mode.startsWith("dev");
  $("#dev-variant").hidden = !mode.startsWith("dev");
  if (mode.startsWith("dev")) $("#dev-variant").value = mode;
  $("#compare-pair").hidden = mode !== "dev-compare";
  // Pilote automatique : pour une tâche de code, du code en parallèle ou un binôme (pas une comparaison, où tu choisis).
  $("#autopilot-chip").hidden = !mode.startsWith("dev") || mode === "dev-compare";
  $("#mode-chip").hidden = mode === "chat";
  $("#mode-chip-label").textContent = MODE_NAMES[mode] ?? "";
  input.placeholder = mode === "dev-binome" ? "Une tâche à deux : Claude et Codex font un plan commun, puis codent chacun leur tour dans la même copie" : mode.startsWith("dev") ? "Consigne pour l'agent de code, ou #12 pour une issue GitHub" : mode === "goal" ? "L'objectif à atteindre" : `Écrire à ${state ? contactOf(threadAgent).name : "Clark"}`;
}
$("#dev-variant").addEventListener("change", (e) => setMode(e.target.value));
$("#mode-menu").addEventListener("action", (e) => {
  const value = String(e.detail.value);
  if (value === "attach-file" || value === "attach-folder") return void attachFromMac(value === "attach-folder" ? "folder" : "file");
  setMode(value);
  setTimeout(() => input.focus(), 0);
});

// ── Pièces jointes : un fichier ou un dossier du Mac, choisi dans la fenêtre du Finder ──
/**
 * Lancer une tâche dev, sauf si la mission a déjà sa tâche, son résultat ou sa PR : on propose alors
 * d'ouvrir l'existant ou de lancer quand même. null : rien de lancé (l'existant est ouvert, ou abandon).
 */
async function postDevTask(body) {
  const res = await fetch("/api/dev/tasks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const x = data.existing;
  if (res.status !== 409 || !x) throw new Error(data.error || `Erreur ${res.status}`);
  if (x.kind === "ask") throw new Error(x.text);
  if (x.kind === "report") {
    if (!x.id) {
      if (await ask("Où en sont les tâches", x.text, "Ouvrir Dev", "Fermer")) location.hash = "#dev";
      return null;
    }
    if (await ask(`Où en est la tâche #${x.id}`, x.text, `Ouvrir la tâche #${x.id}`, "Fermer")) location.hash = `#dev/${x.id}`;
    return null;
  }
  // Plusieurs tâches à égalité : rien n'est choisi à ta place.
  if (x.kind === "several") {
    const launch = await ask("Plusieurs tâches ressemblent à cette mission", x.text, "Lancer une nouvelle tâche", "Ne rien lancer");
    return launch ? post("/api/dev/tasks", { ...body, force: true }) : null;
  }
  if (x.kind === "pr") {
    const open = await ask(`La PR #${x.number} est déjà ouverte`, x.text, "Lancer quand même", "Ne rien lancer");
    return open ? post("/api/dev/tasks", { ...body, force: true }) : null;
  }
  // Annuler (ou Échap) ne lance jamais rien : on ouvre la tâche existante.
  const launch = await ask(`La tâche #${x.id} porte déjà cette mission`, `« ${x.title} » — ${x.verdict}. ${x.text}`, "Lancer quand même", `Ouvrir la tâche #${x.id}`);
  if (launch) return post("/api/dev/tasks", { ...body, force: true });
  location.hash = `#dev/${x.id}`;
  return null;
}

let attachments = [];
const baseName = (p) => p.replace(/\/$/, "").split("/").pop() || p;

function renderAttachments() {
  const row = $("#attach-row");
  row.hidden = !attachments.length;
  row.innerHTML = attachments
    .map(
      (a, i) => `<span class="attach-chip${a.thumb ? " is-image" : ""}" title="${esc(a.path)}">
        ${a.thumb ? `<img class="attach-thumb" src="${esc(a.thumb)}" alt="" />` : `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">${a.kind === "folder" ? '<path d="M2 4.5h4l1.3 1.5H14v6.5H2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" fill="none" />' : '<path d="M4 2h5l3 3v9H4zM9 2v3h3" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" fill="none" />'}</svg>`}
        <span class="attach-name">${a.kind === "image" ? "Image collée" : esc(baseName(a.path))}</span>
        <button type="button" class="attach-x" data-attach-remove="${i}" aria-label="Retirer ${esc(baseName(a.path))}"><svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" /></svg></button>
      </span>`,
    )
    .join("");
}

async function attachFromMac(kind) {
  sendError.hidden = true;
  if (attachments.length >= 5) {
    sendError.textContent = "5 pièces jointes au plus.";
    sendError.hidden = false;
    return;
  }
  try {
    const r = await post("/api/pick", { kind });
    if (r.path && !attachments.some((a) => a.path === r.path)) attachments.push({ path: r.path, kind });
    renderAttachments();
  } catch (err) {
    sendError.textContent = err.message;
    sendError.hidden = false;
  }
  input.focus();
}

// Coller ou déposer une image dans le champ : elle est enregistrée par Clark, puis jointe comme un fichier.
const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Image illisible"));
    r.readAsDataURL(file);
  });

async function attachImages(files) {
  sendError.hidden = true;
  for (const file of files) {
    if (attachments.length >= 5) {
      sendError.textContent = "5 pièces jointes au plus.";
      sendError.hidden = false;
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      sendError.textContent = "Image trop lourde (10 Mo au plus).";
      sendError.hidden = false;
      continue;
    }
    try {
      const data = await readAsDataUrl(file);
      const r = await post("/api/images", { data });
      attachments.push({ path: r.path, kind: "image", thumb: data });
      renderAttachments();
    } catch (err) {
      sendError.textContent = err.message;
      sendError.hidden = false;
    }
  }
}

const imageFiles = (list) => [...(list ?? [])].filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type));
input.addEventListener("paste", (e) => {
  const files = imageFiles([...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean));
  if (!files.length) return;
  e.preventDefault();
  void attachImages(files);
});
$("#composer").addEventListener("dragover", (e) => {
  if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === "file" && i.type.startsWith("image/"))) e.preventDefault();
});
$("#composer").addEventListener("drop", (e) => {
  const files = imageFiles(e.dataTransfer?.files);
  if (!files.length) return;
  e.preventDefault();
  void attachImages(files);
});

$("#attach-row").addEventListener("click", (e) => {
  const x = e.target.closest("[data-attach-remove]");
  if (!x) return;
  attachments.splice(Number(x.dataset.attachRemove), 1);
  renderAttachments();
  input.focus();
});
$("#mode-chip-x").addEventListener("click", () => {
  setMode("chat");
  input.focus();
});

// « Nouvelle tâche de code » (vue Code) : une conversation vierge, prête pour la consigne, sans écrire dans
// celle où tu parles déjà. La conversation en cours est déjà vide : on s'en sert telle quelle.
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-new-code-task]");
  if (!b) return;
  b.disabled = true;
  try {
    if (pastId || (state?.messages ?? []).length) {
      if (pastId) location.hash = "#conversation";
      await post("/api/conversation/new", {});
    }
    location.hash = "#conversation";
    setMode("dev");
    // Le changement de vue se fait au hashchange, juste après : le focus va au champ une fois la vue affichée.
    setTimeout(() => input.focus(), 50);
  } catch (err) {
    sendError.textContent = `Nouvelle tâche de code impossible : ${err.message}`;
    sendError.hidden = false;
    location.hash = "#conversation";
  } finally {
    b.disabled = false;
  }
});

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-start-mode]");
  if (!b) return;
  setMode(b.dataset.startMode);
  input.focus();
});



/** Hors Mac (un VPS) : pas de fenêtre de choix de fichier, ses entrées disparaissent. */
function renderMacOnly() {
  const mac = state?.system?.mac !== false;
  for (const el of document.querySelectorAll('[value="attach-file"], [value="attach-folder"], [data-pick-folder]')) el.hidden = !mac;
}
