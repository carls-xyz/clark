// ── Plugins : moteurs, connexions, serveurs MCP ──

function plugin(name, state_, what, how = "") {
  const tag = { on: ["branché", "on"], off: ["pas branché", "off"], built: ["intégré", "built"] }[state_];
  return `<div class="plugin">
    <div class="plugin-head"><h3 class="plugin-name">${name}</h3><span class="tag plugin-${tag[1]}">${tag[0]}</span></div>
    <p class="plugin-what">${what}</p>
    ${how}
  </div>`;
}

// ── Identifiants et adresses de .env, réglés par des boutons (Clark écrit .env lui-même) ──

// Message laissé sous un formulaire après l'envoi, gardé d'un rendu à l'autre.
const envNotes = new Map(); // id du formulaire → { text, error }
// Dépliants « Changer… » ouverts : rouverts à chaque rendu de la page.
const envMoreOpen = new Set();
side.addEventListener(
  "toggle",
  (e) => {
    const d = e.target;
    if (!d.matches?.("[data-env-more]")) return;
    if (d.open) envMoreOpen.add(d.dataset.envMore);
    else envMoreOpen.delete(d.dataset.envMore);
  },
  true,
);

/**
 * Un formulaire pour une ou plusieurs variables de .env. Un secret n'est jamais réaffiché : le champ
 * reste vide et le garder vide conserve la valeur enregistrée.
 * fields : [nom, libellé, { placeholder, hint }]
 */
function envForm(id, fields, { submit = "Enregistrer", intro = "" } = {}) {
  const env = state.env ?? {};
  const note = envNotes.get(id);
  return `<form class="env-form" data-env-form="${id}" novalidate>
    ${intro}
    ${fields
      .map(([name, label, o = {}]) => {
        const v = env[name] ?? { set: false, value: null, secret: true };
        const fid = `env-${id}-${name}`;
        return `<div class="env-field">
          <label for="${fid}">${label}</label>
          <input id="${fid}" name="${name}" type="${v.secret ? "password" : "text"}" autocomplete="off" spellcheck="false"${v.secret ? ` data-secret${v.set ? " data-was-set" : ""}` : ""}
            placeholder="${esc(v.secret && v.set ? "Déjà enregistrée : laisse vide pour la garder" : (o.placeholder ?? ""))}" value="${!v.secret && v.value ? esc(v.value) : ""}" />
          ${o.hint ? `<p class="quiet field-hint">${o.hint}</p>` : ""}
        </div>`;
      })
      .join("")}
    <div class="card-actions"><button type="submit" class="btn primary">${submit}</button></div>
    ${note ? `<p class="${note.error ? "inline-error" : "quiet"}" role="${note.error ? "alert" : "status"}">${esc(note.text)}</p>` : ""}
  </form>`;
}

/** Un bouton qui efface des variables (Déconnecter, Retirer la clé), avec une confirmation. */
function envClearButton(names, label, confirmText) {
  return `<button type="button" class="btn ghost" data-env-clear="${names.join(",")}" data-env-confirm="${esc(confirmText)}">${label}</button>`;
}

/** Enregistrer, puis redémarrer Clark si c'est nécessaire pour que ça prenne effet. */
async function envSave(id, values) {
  envNotes.set(id, { text: "Enregistrement…" });
  renderView();
  try {
    const r = await post("/api/env", { values });
    if (!r.restart) {
      envNotes.set(id, { text: "Enregistré." });
    } else {
      try {
        await post("/api/restart", {});
        envNotes.set(id, { text: "Enregistré. Clark redémarre, la page se met à jour dans quelques secondes." });
      } catch {
        envNotes.set(id, { text: "Enregistré. Redémarre Clark pour que ce soit pris en compte." });
      }
    }
  } catch (err) {
    envNotes.set(id, { text: err.message, error: true });
  }
  renderView();
  if (id === "browser-block") void loadBrowserJournal(true);
}

side.addEventListener("submit", (e) => {
  const form = e.target.closest("[data-env-form]");
  if (!form) return;
  e.preventDefault();
  document.activeElement?.blur();
  const values = {};
  for (const input of form.querySelectorAll("input[name]")) {
    const v = input.value.trim();
    // Secret laissé vide alors qu'il est déjà enregistré : on n'y touche pas.
    if (input.hasAttribute("data-secret") && !v && input.hasAttribute("data-was-set")) continue;
    values[input.name] = v || null;
  }
  if (!Object.keys(values).length) {
    envNotes.set(form.dataset.envForm, { text: "Rien de changé." });
    return renderView();
  }
  delete form.dataset.dirty;
  void envSave(form.dataset.envForm, values);
});

side.addEventListener("input", (e) => {
  const form = e.target.closest?.("[data-env-form]");
  if (form) form.dataset.dirty = "1";
});

side.addEventListener("click", async (e) => {
  const clear = e.target.closest("[data-env-clear]");
  const set = e.target.closest("[data-env-set]");
  const gLogin = e.target.closest("[data-google-login]");
  const gOut = e.target.closest("[data-google-disconnect]");
  if (clear) {
    if (!(await ask(clear.textContent.trim() + " ?", clear.dataset.envConfirm, clear.textContent.trim()))) return;
    const values = Object.fromEntries(clear.dataset.envClear.split(",").map((n) => [n, null]));
    return void envSave(clear.closest("[data-env-box]")?.dataset.envBox ?? "clear", values);
  }
  if (set) return void envSave(set.dataset.envId ?? set.closest("[data-env-box]")?.dataset.envBox ?? "set", JSON.parse(set.dataset.envSet));
  if (gLogin) {
    gLogin.disabled = true;
    try {
      const { url } = await post("/api/google/login", {});
      window.open(url, "_blank", "noopener");
      envNotes.set("google", { text: "La page de Google s'est ouverte : choisis ton compte et accepte, puis reviens ici." });
    } catch (err) {
      envNotes.set("google", { text: err.message, error: true });
    }
    return renderView();
  }
  if (gOut) {
    if (!(await ask("Déconnecter Google ?", "Clark ne lira plus tes mails ni ton agenda. Tu pourras le reconnecter d'un clic.", "Déconnecter"))) return;
    try {
      await post("/api/google/disconnect", {});
      envNotes.delete("google");
    } catch (err) {
      envNotes.set("google", { text: err.message, error: true });
    }
    renderView();
  }
});

/** Le message laissé par une action sans formulaire (connexion Google, déconnexion). */
const envNoteLine = (id) => {
  const n = envNotes.get(id);
  return n ? `<p class="${n.error ? "inline-error" : "quiet"}" role="${n.error ? "alert" : "status"}">${esc(n.text)}</p>` : "";
};

const TOOLS = [
  ["Mémoire", "recall, propose_memory, propose_correction, forget"],
  ["Questions et avancement", "ask_user, report_progress"],
  ["Propositions", "propose_initiative"],
  ["Idées", "note_idea, idea_report"],
  ["Vidéos", "prepare_social_post"],
  ["Mail et agenda", "mail_search, mail_read, send_mail, calendar_events, create_event"],
  ["iMessage", "messages_recent, messages_read, send_imessage"],
  ["Navigateur", "browser_open, browser_read, browser_scroll, browser_back, browser_click, browser_type, browser_select"],
  ["Obsidian", "vault_search, vault_read, vault_write, vault_update_block"],
  ["Terminal", "run_command"],
];

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

// « Écrire le journal du jour » : gardés ici, car render() reconstruit la page à chaque hub.touch().
let journalBusy = false;
let journalMsg = null; // { text, error }

/** Le jour (AAAA-MM-JJ) en toutes lettres : « 21 novembre ». */
const journalDayLabel = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: userTz() });

/** Obsidian : la mémoire de Clark en notes liées dans ton coffre, et sa recherche par le sens. */
function renderObsidianPlugin() {
  const o = state.obsidian ?? {};
  if (!o.vault)
    return plugin(
      "Obsidian",
      "off",
      "La mémoire de Clark en notes liées dans ton coffre : tu la vois en graphe, tu la corriges, il suit.",
      `<div data-env-box="obsidian">${envForm("obsidian", [["CLARK_OBSIDIAN_VAULT", "Dossier de ton coffre", { placeholder: "/Users/toi/Documents/Mon coffre", hint: "Dans le Finder, clic droit sur le dossier du coffre en tenant Option › Copier « … » comme chemin d'accès, puis colle-le ici." }]], { submit: "Utiliser ce coffre", intro: `<p class="quiet">Aucun coffre trouvé tout seul.</p>` })}</div>`,
    );
  const when = o.lastSync ? new Date(o.lastSync).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : null;
  return plugin(
    "Obsidian",
    o.error ? "off" : "on",
    "La mémoire de Clark en notes liées dans ton coffre, dossier « Clark/Mémoire » : corrige une note, il reprend ton texte ; supprime-la, il oublie ; écris-en une, il l'apprend. Il cherche aussi dans tes notes, par mots et par le sens, et n'écrit que dans « Clark/ ».",
    `<p class="quiet">${esc(o.vault)} · ${o.notes} souvenir${o.notes > 1 ? "s" : ""} en notes${when ? ` · synchro à ${when}` : ""}</p>
     ${o.error ? `<p class="inline-error" role="alert">${esc(o.error)}</p>` : ""}
     <div class="card-actions">
       <button type="button" class="btn secondary" data-obsidian-sync>Synchroniser maintenant</button>
       <button type="button" class="btn secondary" data-obsidian-journal${journalBusy ? " disabled" : ""}>${journalBusy ? "Écriture…" : "Écrire le journal du jour"}</button>
     </div>
     <details class="env-more" data-env-more="obsidian" data-env-box="obsidian"${envMoreOpen.has("obsidian") || envNotes.has("obsidian") ? " open" : ""}><summary>Changer de coffre</summary>${envForm("obsidian", [["CLARK_OBSIDIAN_VAULT", "Dossier du coffre", { placeholder: o.vault }]], { submit: "Utiliser ce coffre" })}</details>
     ${journalMsg ? (journalMsg.error ? `<p class="inline-error" role="alert">${esc(journalMsg.text)}</p>` : `<p class="quiet" role="status">${esc(journalMsg.text)}</p>`) : ""}`,
  );
}

side.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-obsidian-sync]");
  if (!btn) return;
  btn.disabled = true;
  btn.textContent = "Synchro…";
  try {
    await post("/api/obsidian/sync", {});
  } catch (err) {
    btn.insertAdjacentHTML("afterend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Synchroniser maintenant";
  }
});

side.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-obsidian-journal]");
  if (!btn || journalBusy) return;
  journalBusy = true;
  journalMsg = null;
  renderSettings();
  try {
    const r = await post("/api/obsidian/journal", {});
    journalMsg = r.empty ? { text: "Rien à écrire aujourd'hui : la journée est presque vide." } : { text: `Journal du ${journalDayLabel(r.day)} écrit` };
  } catch (err) {
    journalMsg = { text: err.message, error: true };
  } finally {
    journalBusy = false;
    renderSettings();
  }
});

/**
 * Accès depuis le téléphone : Tailscale publie l'interface sur ton réseau privé (tes appareils
 * seulement, en HTTPS). Clark doit connaître cette adresse (CLARK_WEB_HOSTS) pour accepter ce qu'on y envoie.
 */
function renderRemotePlugin() {
  const r = state.remote;
  if (!r) return "";
  const ts = r.tailscale;
  const name = ts?.dnsName ?? null;
  const known = name && r.hosts.includes(name.toLowerCase());
  const what = "Ouvre Clark depuis ton iPhone, où que tu sois, sans rien exposer sur Internet : Tailscale le publie seulement pour tes appareils, en HTTPS.";
  const steps = [];
  if (!ts) steps.push(`Installe Tailscale sur ce Mac et sur ton iPhone (tailscale.com), avec le même compte.`);
  else if (!ts.online) steps.push(`Connecte Tailscale sur ce Mac (il est installé mais pas connecté).`);
  steps.push(`Publie l'interface sur ton réseau Tailscale : <code>tailscale serve --bg ${r.port}</code>${ts && !name ? "" : ""}.`);
  if (!known)
    steps.push(
      name
        ? `Autorise cette adresse : <button type="button" class="btn secondary" data-env-id="remote" data-env-set="${esc(JSON.stringify({ CLARK_WEB_HOSTS: [...r.hosts, name.toLowerCase()].join(",") }))}">Autoriser ${esc(name)}</button> (Clark redémarre).`
        : `Une fois Tailscale connecté, clique sur « Vérifier Tailscale » : un bouton apparaîtra ici pour autoriser l'adresse.`,
    );
  steps.push(`Sur l'iPhone, ouvre <code>https://${esc(name ?? "ton-mac.ton-reseau.ts.net")}</code>, puis Partager › Sur l'écran d'accueil.`);
  const on = r.hosts.length > 0;
  return plugin(
    "Accès depuis le téléphone",
    on ? "on" : "off",
    what,
    `${on ? `<p class="quiet">Adresses acceptées : ${r.hosts.map((h) => `<code>${esc(h)}</code>`).join(", ")}${r.users.length ? ` · comptes : ${r.users.map(esc).join(", ")}` : " · tous les appareils de ton réseau Tailscale"}.</p>` : ""}
    ${on && known && r.users.length ? "" : `<ol class="how-steps">${steps.map((x) => `<li>${x}</li>`).join("")}</ol>`}
    <p class="quiet">Jamais <code>tailscale funnel</code> : il publierait Clark sur Internet. <button type="button" class="link" data-remote-check>Vérifier Tailscale</button></p>
    <details class="env-more" data-env-more="remote-users"${envMoreOpen.has("remote-users") || envNotes.has("remote-users") ? " open" : ""}><summary>Limiter à ton compte Tailscale</summary>${envForm("remote-users", [["CLARK_TAILSCALE_USERS", "Adresse de ton compte Tailscale", { placeholder: "toi@exemple.com", hint: "Seuls les appareils de ce compte pourront ouvrir Clark. Vide : tous les appareils de ton réseau Tailscale." }]])}</details>
    ${on ? `<div class="card-actions" data-env-box="remote">${envClearButton(["CLARK_WEB_HOSTS"], "Couper l'accès depuis le téléphone", "Clark n'acceptera plus que ce Mac. Il redémarre.")}</div>` : ""}
    <div data-env-box="remote">${envNoteLine("remote")}</div>`,
  );
}

side.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-remote-check]");
  if (!btn) return;
  btn.disabled = true;
  try {
    const res = await fetch("/api/remote");
    if (res.ok) state.remote = await res.json();
    renderView();
  } finally {
    btn.disabled = false;
  }
});

/** iMessage : l'accès à la base de Messages, puis le canal (ta conversation avec toi-même). */
/** Slack : ses outils pour lire tes canaux, chercher et poster avec ton accord (jeton d'utilisateur). */
const SLACK_SCOPES = "channels:read, groups:read, im:read, mpim:read, channels:history, groups:history, im:history, mpim:history, search:read, users:read, chat:write";
function renderSlackPlugin() {
  const s = state.slack;
  if (!s) return "";
  const what = "Clark lit tes canaux et tes messages privés, cherche dedans et te résume ce qui t'attend. Pour poster, il te montre le texte exact et attend ton accord.";
  const form = (submit) =>
    `<div data-env-box="slack">${envForm("slack", [["SLACK_USER_TOKEN", "Jeton Slack", { placeholder: "xoxp-…" }]], { submit })}</div>`;
  if (s.connected)
    return plugin(
      "Slack",
      "on",
      what,
      `<p class="quiet">Connecté : ${esc(s.user ?? "")}${s.team ? ` · ${esc(s.team)}` : ""}</p>
       <div class="card-actions" data-env-box="slack">${envClearButton(["SLACK_USER_TOKEN"], "Déconnecter", "Clark ne lira plus ton Slack.")}</div>${envNoteLine("slack")}`,
    );
  if (s.configured)
    return plugin("Slack", "off", what, `<p class="inline-error" role="alert">Le jeton ne marche pas : ${esc(s.problem ?? "inconnu")}.</p>${form("Remplacer le jeton")}`);
  return plugin(
    "Slack",
    "off",
    what,
    `<p class="quiet">Une fois, il faut une petite app Slack à toi (5 minutes) :</p>
     <ol class="how-steps">
       <li>Sur <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a> : <strong>Create New App</strong> › From scratch, puis choisis ton espace de travail.</li>
       <li><strong>OAuth &amp; Permissions</strong> › User Token Scopes : ajoute <code>${SLACK_SCOPES}</code>.</li>
       <li><strong>Install to Workspace</strong>, puis copie le <strong>User OAuth Token</strong> (il commence par <code>xoxp-</code>) et colle-le ici :</li>
     </ol>
     ${form("Connecter Slack")}`,
  );
}

function renderIMessagePlugin() {
  const m = state.imessage;
  if (!m) return "";
  const what =
    "Clark lit tes conversations quand tu le demandes (et au tour de veille), et répond à tes contacts avec ton accord sur le texte exact. Si tu le règles, tu lui écris aussi depuis ton iPhone, dans ta conversation avec toi-même.";
  if (!m.access && m.problem === "not_mac")
    return plugin("iMessage", "off", what, `<p class="quiet">iMessage ne marche que quand Clark tourne sur un Mac : ici, il tourne sur ${esc(state.system?.name ?? "un autre système")}. Telegram reste disponible.</p>`);
  if (!m.access)
    return plugin(
      "iMessage",
      "off",
      what,
      `<ol class="how-steps">
        <li>Réglages Système › Confidentialité et sécurité › <strong>Accès complet au disque</strong> › bouton +.</li>
        <li>Cmd+Maj+G, colle <code>${esc(m.nodePath)}</code>, puis Ouvrir, et active-le.</li>
        <li>Redémarre Clark : <code>scripts/service.sh restart</code>.</li>
      </ol>
      <p class="quiet">C'est node qui lit la base de Messages. Après une mise à jour de node, son chemin change : il faudra le refaire.</p>`,
    );
  return plugin(
    "iMessage",
    "on",
    what,
    `${
      m.channel
        ? `<p class="quiet">Canal actif : écris-toi un message (ta conversation avec toi-même) depuis ton iPhone. Ses réponses commencent par « Clark : ». Pour un accord, réponds « oui A1F3 » ou « non A1F3 » ; pour une question, « R12 ta réponse ».</p>
           <div class="card-actions" data-env-box="imessage">${envClearButton(["CLARK_IMESSAGE_SELF"], "Couper le canal", "Tu ne pourras plus écrire à Clark par iMessage ; il garde la lecture de tes conversations. Il redémarre.")}</div>${envNoteLine("imessage")}`
        : `<div data-env-box="imessage">${envForm("imessage", [["CLARK_IMESSAGE_SELF", "Ton numéro ou ton adresse Apple", { placeholder: "+33 6 12 34 56 78", hint: "Celui de ta conversation avec toi-même : tu y écriras à Clark depuis ton iPhone." }]], { submit: "Activer le canal" })}</div>`
    }
    <p class="quiet">Au premier envoi, macOS te demande d'autoriser Clark à piloter Messages : accepte.</p>
    ${m.error ? `<p class="inline-error" role="alert">Dernier envoi en échec : ${esc(m.error)}</p>` : ""}`,
  );
}

/** Le navigateur de Clark : son état, sa dernière capture, et de quoi l'afficher pour te connecter. */
function renderBrowserPlugin() {
  const b = state.browser;
  if (!b) return "";
  if (b.mode === "perso" && !b.available) return "";
  if (!b.available) return plugin("Navigateur de Clark", "off", "Clark ouvre des pages, remplit des formulaires et utilise tes comptes, dans un Chrome à lui.", `<p class="quiet">Google Chrome est introuvable sur cette machine (sur Linux : <code>CLARK_BROWSER_EXECUTABLE</code>).</p>`);
  const where = b.running ? `${b.visible ? "Affiché" : "En arrière-plan"}${b.url && b.url !== "about:blank" ? ` · ${esc(hostOf(b.url))}` : ""}` : "Fermé (il s'ouvre quand Clark en a besoin)";
  const shot = b.running && b.shotAt ? `<img class="browser-shot" src="/api/browser/screenshot?t=${b.shotAt}" alt="Ce que voit le navigateur de Clark${b.title ? ` : ${esc(b.title)}` : ""}" />` : "";
  return plugin(
    "Navigateur de Clark",
    "built",
    "Un Chrome à lui, avec son propre profil. Lire, chercher, remplir un champ : libre. Tout ce qui envoie ou engage (formulaire, Envoyer, Payer, Se connecter…) attend ton accord. Il ne tape jamais de mot de passe ni de carte : pour qu'il utilise un compte, ouvre sa fenêtre et connecte-toi toi-même, la session reste.",
    `<p class="quiet browser-where">${where}</p>${b.locked ? `<p class="inline-error" role="status">Site sensible ouvert : ${esc(b.locked)}. Clark n'a pas la main tant que tu ne le quittes pas.</p>` : ""}${shot}
    <div class="card-actions">
      ${b.visible ? `<button type="button" class="btn secondary" data-browser="hide">Masquer la fenêtre</button>` : `<button type="button" class="btn secondary" data-browser="show">Ouvrir le navigateur</button>`}
      ${b.running ? `<button type="button" class="btn ghost" data-browser="close">Fermer</button>` : ""}
      ${b.locked ? `<button type="button" class="btn secondary" data-browser="leave">Quitter le site sensible</button>` : ""}
      <a class="btn secondary" href="#navigateur">Se connecter à un site</a>
      <a class="btn ghost" href="#ordinateur">Mode vision</a>
      <button type="button" class="btn ghost" data-browser="forget">Effacer ses connexions</button>
    </div>
    <p class="inline-error" id="browser-error" role="alert" hidden></p>`,
  );
}

/**
 * Ton Chrome, par l'extension Clark : l'état du lien, le jeton à coller, et le choix du navigateur de l'agent.
 * Le jeton n'est demandé au serveur qu'au clic (il ne part pas dans l'état poussé à l'interface).
 */
function renderExtensionPlugin() {
  const b = state.browser;
  if (!b) return "";
  const ext = b.extension;
  const perso = b.mode === "perso";
  const linked = ext?.connected;
  const steps = `<ol class="quiet">
      <li>Dans Chrome, ouvre <code>chrome://extensions</code> et active le mode développeur.</li>
      <li>« Charger l'extension non empaquetée » : choisis le dossier <code>extension</code> de Clark.</li>
      <li>Clique l'icône Clark dans la barre de Chrome et colle le jeton ci-dessous.</li>
    </ol>`;
  return plugin(
    "Ton Chrome",
    linked ? "on" : "off",
    "Clark agit dans ses propres onglets de ton Chrome (groupe « Clark »), où tu es déjà connecté : pas de profil à part, pas de blocage « robot ». Mêmes règles : accord pour tout ce qui envoie, sites sensibles fermés, jamais de mot de passe, de carte ni de code. Chrome affiche une barre « Clark a commencé à déboguer » sur ses onglets : la fermer lui retire l'onglet.",
    `<p class="quiet">${linked ? `Extension reliée${ext.version ? ` (version ${esc(ext.version)})` : ""}.` : "Extension pas reliée."} ${perso ? "L'agent utilise ton Chrome." : "L'agent utilise encore le Chrome de Clark."}</p>
    ${linked ? "" : steps}
    <p class="quiet" id="extension-token" hidden></p>
    <div class="card-actions">
      <button type="button" class="btn secondary" data-extension="token">Afficher le jeton</button>
      ${perso ? `<button type="button" class="btn ghost" data-extension="clark">Revenir au Chrome de Clark</button>` : `<button type="button" class="btn secondary" data-extension="perso">Utiliser ton Chrome</button>`}
      <button type="button" class="btn ghost" data-extension="renew">Nouveau jeton</button>
    </div>
    <p class="inline-error" id="extension-error" role="alert" hidden></p>`,
  );
}

side.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-extension]");
  if (!b) return;
  const action = b.dataset.extension;
  const error = $("#extension-error");
  if (action === "renew" && !(await ask("Nouveau jeton pour l'extension ?", "L'extension installée perd l'accès : il faudra coller le nouveau jeton dans son réglage.", "Changer"))) return;
  if (action === "perso" && !(await ask("Laisser Clark agir dans ton Chrome ?", "Il ouvre ses propres onglets dans ton Chrome, où tu es connecté à tes comptes. Il ne touche pas à tes onglets ; tout ce qui envoie attend ton accord ; banques, mots de passe et comptes Apple/Google/Microsoft lui restent fermés.", "Utiliser mon Chrome"))) return;
  b.disabled = true;
  try {
    if (action === "token" || action === "renew") {
      const data = action === "renew" ? await post("/api/extension", { action: "renew" }) : await (await fetch("/api/extension")).json();
      const box = $("#extension-token");
      box.innerHTML = `Jeton : <code>${esc(data.token)}</code>`;
      box.hidden = false;
    } else await post("/api/settings", { key: "browserMode", value: action });
    if (error) error.hidden = true;
  } catch (err) {
    if (error) {
      error.textContent = err.message;
      error.hidden = false;
    }
  } finally {
    b.disabled = false;
  }
});

// Pendant qu'une tâche navigue : sa capture en direct au-dessus du fil (reconstruite seulement si elle change).
let browserLiveKey = "";
function renderBrowserLive() {
  const box = $("#browser-live");
  const b = state.browser;
  const live = b?.running && b.taskId && (state.running ?? []).some((t) => t.id === b.taskId) ? b : null;
  const key = live ? `${live.shotAt}|${live.visible}|${live.lastAction}` : "";
  if (key === browserLiveKey) return;
  browserLiveKey = key;
  box.hidden = !live;
  box.innerHTML = live
    ? `${live.shotAt ? `<img src="/api/browser/screenshot?t=${live.shotAt}" alt="Ce que voit Clark${live.title ? ` : ${esc(live.title)}` : ""}" />` : ""}
      <div class="browser-live-text">
        <p><strong>Clark navigue</strong>${live.url ? ` · ${esc(hostOf(live.url))}` : ""}</p>
        ${live.lastAction ? `<p class="quiet">Il ${esc(live.lastAction)}</p>` : ""}
        ${live.visible ? "" : `<button type="button" class="btn secondary" data-browser="show">Afficher la fenêtre</button>`}
      </div>`
    : "";
}

side.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-browser]");
  if (!b) return;
  const action = b.dataset.browser;
  if (action === "forget" && !(await ask("Effacer les connexions du navigateur de Clark ?", "Ses cookies et sessions sont supprimés : il n'est plus connecté à aucun site. Tes autres navigateurs ne changent pas.", "Effacer"))) return;
  b.disabled = true;
  try {
    await post("/api/browser", { action });
  } catch (err) {
    const error = $("#browser-error");
    if (error) {
      error.textContent = err.message;
      error.hidden = false;
    } else {
      sendError.textContent = `Navigateur : ${err.message}`;
      sendError.hidden = false;
    }
  } finally {
    b.disabled = false;
  }
});

function buildPlugins() {
  // Le premier test d'un serveur ajouté tourne côté Clark : fini dès que son résultat est dans l'état.
  for (const id of [...mcpFirstTest]) if ((state.mcp ?? []).find((x) => x.id === id)?.check) mcpFirstTest.delete(id);
  const { clark } = state;
  const engines = state.engines ?? [];
  let html = section(
    "engines",
    "Moteurs",
    "",
    engines.length
      ? `${engines.map((e) => renderEngine(e)).join("")}<p class="quiet engines-note">Un nouveau choix vaut pour les prochaines tâches ; celles en cours gardent le leur. Plus d’effort : réponses plus réfléchies, plus lentes, et plus de quota consommé.</p>`
      : `<p class="quiet">${clark.engine.name === "demo" ? "Démo : faux agent, aucun moteur réel." : "Les moteurs n'ont pas encore été lus."}</p>`,
    engines.length ? `<button type="button" class="link" data-engines-refresh>Actualiser</button>` : "",
  );

  const g = state.google;
  const googleCreds = (submit) =>
    envForm(
      "google",
      [
        ["GOOGLE_CLIENT_ID", "ID client", { placeholder: "1234…apps.googleusercontent.com" }],
        ["GOOGLE_CLIENT_SECRET", "Code secret du client"],
      ],
      { submit },
    );
  const googleHow = !g
    ? ""
    : g.connected
      ? `<p class="quiet">Compte : ${esc(g.email ?? "connecté")}${g.missingScopes ? ". Des autorisations manquent : reconnecte-le." : ""}</p>
         <div class="card-actions">${g.missingScopes ? `<button type="button" class="btn primary" data-google-login>Reconnecter Google</button>` : ""}<button type="button" class="btn ghost" data-google-disconnect>Déconnecter</button></div>${envNoteLine("google")}`
      : g.configured
        ? `<div class="card-actions"><button type="button" class="btn primary" data-google-login>Connecter Google</button></div>${envNoteLine("google")}
           <p class="quiet">Depuis ce Mac : Google revient sur Clark une fois ton compte choisi.</p>
           <details class="env-more" data-env-more="google"${envMoreOpen.has("google") ? " open" : ""}><summary>Changer d'identifiant OAuth</summary>${googleCreds("Enregistrer")}</details>`
        : `<p class="quiet">Une fois, il faut un identifiant à toi chez Google (gratuit, 5 minutes) :</p>
           <ol class="how-steps">
             <li>Sur <a href="https://console.cloud.google.com/" target="_blank" rel="noopener noreferrer">console.cloud.google.com</a>, crée un projet, puis active <strong>Gmail API</strong> et <strong>Google Calendar API</strong>.</li>
             <li>Écran de consentement OAuth : type « Externe », ajoute ton adresse comme utilisateur test.</li>
             <li>Identifiants › Créer › ID client OAuth › <strong>Application de bureau</strong>.</li>
             <li>Colle l'ID client et le code secret ici :</li>
           </ol>
           ${googleCreds("Enregistrer")}`;
  const notify = inMacApp
    ? plugin("Notifications du Mac", "on", `L'app Mac les montre elle-même. Tu choisis lesquelles dans <a href="#reglages/toi">Réglages › Notifications</a>.`)
    : !notifySupported
    ? plugin("Notifications du navigateur", "off", "Ce navigateur ne les prend pas en charge.")
    : Notification.permission === "denied"
      ? plugin("Notifications du navigateur", "off", "Bloquées par le navigateur : autorise-les dans les réglages du site.")
      : plugin(
          "Notifications du navigateur",
          notifyOn ? "on" : "off",
          "Clark te prévient quand il répond ou attend ton accord, si cet onglet est en arrière-plan.",
          `<button type="button" class="btn secondary" id="notify-toggle">${notifyOn ? "Désactiver" : "Activer"}</button>`,
        );
  html += section(
    "connections",
    "Connexions",
    "",
    `<div class="plugins">
      ${plugin("Gmail et Google Agenda", g?.connected ? "on" : "off", "Clark lit tes mails et ton agenda. Il n'envoie un mail qu'après ton accord ; l'agenda reste en lecture seule.", googleHow)}
      ${renderRemotePlugin()}
      ${plugin(
        "Telegram",
        clark.telegram ? "on" : "off",
        "Clark sur ton téléphone : messages, accords, questions, vidéos et propositions.",
        clark.telegram
          ? `<div class="card-actions" data-env-box="telegram">${envClearButton(["TELEGRAM_BOT_TOKEN", "TELEGRAM_OWNER_ID"], "Déconnecter", "Clark ne t'écrira plus sur Telegram. Il redémarre.")}</div>${envNoteLine("telegram")}`
          : `<ol class="how-steps">
              <li>Dans Telegram, écris <code>/newbot</code> à <strong>@BotFather</strong> : il te donne un jeton.</li>
              <li>Écris à <strong>@userinfobot</strong> : il te donne ton id (des chiffres).</li>
            </ol>
            <div data-env-box="telegram">${envForm(
              "telegram",
              [
                ["TELEGRAM_BOT_TOKEN", "Jeton du bot", { placeholder: "123456:ABC…" }],
                ["TELEGRAM_OWNER_ID", "Ton id Telegram", { placeholder: "123456789" }],
              ],
              { submit: "Connecter Telegram" },
            )}</div>`,
      )}
      ${plugin(
        "Zone protégée des commandes",
        state.sandbox ? "on" : "off",
        "Les commandes shell de Clark ne lisent et n'écrivent que dans son dossier de travail, sans réseau, quel que soit le moteur. Ton dossier personnel, tes identifiants et les données de Clark restent fermés.",
        state.sandbox ? "" : `<p class="quiet">Coupé pour le moteur Claude (Réglages › Général › Sécurité). Codex garde le sien.</p>`,
      )}
      ${renderObsidianPlugin()}
      ${renderIMessagePlugin()}
      ${renderSlackPlugin()}
      ${renderBrowserPlugin()}
      ${renderExtensionPlugin()}
      ${plugin("Réseaux sociaux", "built", "Clark monte des vidéos verticales pour TikTok à partir de tes clips, sur ton Mac. Tu publies toi-même dans TikTok.")}
      ${notify}
    </div>`,
  );

  html += section(
    "mcp",
    "Outils externes (MCP)",
    "",
    `<div class="plugins">
      <div class="plugin">
        <div class="plugin-head"><h3 class="plugin-name">Outils de Clark</h3><span class="tag plugin-built">intégré</span></div>
        <p class="plugin-what">Le serveur que Clark donne à ses agents, quel que soit le moteur.</p>
        <dl class="tools">${TOOLS.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
      </div>
      ${(state.mcp ?? []).map(renderMcpServer).join("")}
    </div>
    ${mcpFormOpen ? renderMcpForm() : `<button type="button" class="btn secondary mcp-new" data-mcp-new>Ajouter un serveur MCP</button>`}`,
  );
  return html;
}

// ── Serveurs MCP ajoutés ──

let mcpFormOpen = false;
const mcpTesting = new Set(); // tests lancés depuis le bouton « Tester »
const mcpFirstTest = new Set(); // test automatique juste après l'ajout
const mcpOAuthNotes = new Map(); // id → { text, error } : où en est la connexion lancée d'ici

function renderMcpServer(m) {
  const what = m.transport === "stdio" ? [m.command, ...m.args].join(" ") : m.url;
  const vars = m.vars.length
    ? `<ul class="mcp-vars">${m.vars
        .map((v) => `<li${v.set ? "" : ` class="missing"`}><code>${esc(v.name)}</code> ${v.set ? "enregistrée" : "manquante"}${v.token ? " (jeton)" : ""}</li>`)
        .join("")}</ul>
      <details class="env-more" data-env-more="mcp-${m.id}"${envMoreOpen.has(`mcp-${m.id}`) || m.vars.some((v) => !v.set) || envNotes.has(`mcp-${m.id}`) ? " open" : ""}><summary>${m.vars.some((v) => !v.set) ? "Renseigner" : "Changer"} ${m.vars.length > 1 ? "les valeurs" : "la valeur"}</summary>${envForm(
        `mcp-${m.id}`,
        m.vars.map((v) => [v.name, `<code>${esc(v.name)}</code>`]),
      )}</details>`
    : "";
  const c = m.check;
  const check = mcpTesting.has(m.id) || mcpFirstTest.has(m.id)
    ? `<p class="quiet">Test en cours…</p>`
    : !c
      ? `<p class="quiet">Pas encore testé.</p>`
      : c.ok
        ? `<details class="mcp-tools"><summary>${c.tools.length} outil${c.tools.length > 1 ? "s" : ""} · testé à ${time(new Date(c.at))}</summary><ul>${c.tools
            .map((t) => `<li><code>${esc(t.name)}</code>${t.description ? ` ${esc(t.description)}` : ""}</li>`)
            .join("")}</ul></details>`
        : `<p class="inline-error">Échec du test : ${esc(c.error ?? "erreur inconnue")}</p>`;
  const o = m.oauth;
  const note = o?.connected ? null : mcpOAuthNotes.get(m.id);
  const oauth = !o
    ? ""
    : `<p class="plugin-what mcp-oauth">${o.connected ? `Connecté${o.at ? ` depuis le ${new Date(o.at).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}` : ""}.` : o.expired ? "Connexion expirée : reconnecte-le." : "Pas connecté : ce service demande que tu te connectes à ton compte."}</p>${
        note ? `<p class="${note.error ? "inline-error" : "quiet"}" role="status">${esc(note.text)}</p>` : ""
      }`;
  const oauthButton = !o
    ? ""
    : o.connected
      ? `<button type="button" class="btn ghost" data-mcp-action="oauth-logout">Déconnecter</button>`
      : `<button type="button" class="btn primary" data-mcp-action="oauth-login">Connecter</button>`;
  return `<div class="plugin" data-mcp="${m.id}">
    <div class="plugin-head"><h3 class="plugin-name">${esc(m.name)}</h3><span class="tag ${m.enabled ? "plugin-on" : "plugin-off"}">${m.enabled ? "actif" : "coupé"}</span></div>
    <code class="engine-cmd">${esc(what)}</code>
    ${vars}
    ${oauth}
    <p class="plugin-what mcp-trust">${m.trust === "read" ? "Déclaré en lecture seule : ses outils passent sans te demander." : "Chaque appel de ses outils te demande ton accord."}</p>
    ${check}
    <div class="card-actions">
      ${oauthButton}
      <button type="button" class="btn secondary" data-mcp-action="test"${mcpTesting.has(m.id) ? " disabled" : ""}>Tester</button>
      <button type="button" class="btn ghost" data-mcp-action="${m.enabled ? "disable" : "enable"}">${m.enabled ? "Couper" : "Activer"}</button>
      <button type="button" class="btn ghost" data-mcp-action="${m.trust === "read" ? "trust-ask" : "trust-read"}">${m.trust === "read" ? "Demander à chaque appel" : "Passer en lecture seule"}</button>
      <button type="button" class="btn ghost" data-mcp-action="delete">Supprimer</button>
    </div>
  </div>`;
}

function renderMcpForm() {
  return `<form class="card auto-form mcp-form" id="mcp-form" novalidate>
    <p class="card-title">Nouveau serveur MCP</p>
    <label for="mcp-name">Nom</label>
    <input id="mcp-name" name="name" type="text" maxlength="32" autocomplete="off" placeholder="notion" aria-describedby="mcp-name-hint" />
    <p class="quiet field-hint" id="mcp-name-hint">Minuscules, chiffres, - ou _. Les outils s'appelleront mcp__nom__outil.</p>
    <fieldset class="mcp-type">
      <legend>Type</legend>
      <label class="radio"><input type="radio" name="transport" value="stdio" checked /> Commande lancée sur ce Mac</label>
      <label class="radio"><input type="radio" name="transport" value="http" /> Adresse web (HTTP)</label>
    </fieldset>
    <div data-mcp-for="stdio">
      <label for="mcp-command">Commande</label>
      <input id="mcp-command" name="command" type="text" autocomplete="off" placeholder="npx" />
      <label for="mcp-args">Arguments <span class="optional">(un par ligne)</span></label>
      <textarea id="mcp-args" name="args" rows="3"></textarea>
    </div>
    <div data-mcp-for="http" hidden>
      <label for="mcp-url">Adresse</label>
      <input id="mcp-url" name="url" type="url" autocomplete="off" placeholder="https://exemple.com/mcp" />
      <label for="mcp-token">Jeton <span class="optional">(nom de la variable, facultatif)</span></label>
      <input id="mcp-token" name="tokenVar" type="text" autocomplete="off" placeholder="EXEMPLE_TOKEN" />
    </div>
    <label for="mcp-env">Variables d'environnement <span class="optional">(noms séparés par des virgules, facultatif)</span></label>
    <input id="mcp-env" name="envVars" type="text" autocomplete="off" placeholder="NOTION_TOKEN" aria-describedby="mcp-env-hint" />
    <p class="quiet field-hint" id="mcp-env-hint">Seulement les noms ici. Tu renseignes leurs valeurs juste après l'ajout, sur la carte du serveur : Clark les garde sur ce Mac et ne les réaffiche jamais.</p>
    <fieldset class="mcp-type">
      <legend>Appels de ses outils</legend>
      <label class="radio"><input type="radio" name="trust" value="ask" checked /> Me demander mon accord à chaque appel</label>
      <label class="radio"><input type="radio" name="trust" value="read" /> Ses outils ne font que lire : sans demander</label>
    </fieldset>
    <p class="inline-error" id="mcp-error" role="alert" hidden></p>
    <div class="card-actions">
      <button type="submit" class="btn primary">Ajouter et tester</button>
      <button type="button" class="btn ghost" data-mcp-cancel>Annuler</button>
    </div>
  </form>`;
}

side.addEventListener("change", (e) => {
  const radio = e.target.closest('#mcp-form input[name="transport"]');
  if (!radio) return;
  const form = radio.form;
  form.querySelectorAll("[data-mcp-for]").forEach((el) => (el.hidden = el.dataset.mcpFor !== radio.value));
});

side.addEventListener("click", async (e) => {
  if (e.target.closest("[data-mcp-new]")) {
    mcpFormOpen = true;
    renderPlugins();
    $("#mcp-name")?.focus();
    return;
  }
  if (e.target.closest("[data-mcp-cancel]")) {
    mcpFormOpen = false;
    renderPlugins();
    $("[data-mcp-new]")?.focus();
    return;
  }
  const button = e.target.closest("[data-mcp-action]");
  if (!button) return;
  const card = button.closest("[data-mcp]");
  const id = Number(card.dataset.mcp);
  const action = button.dataset.mcpAction;
  const server = (state.mcp ?? []).find((m) => m.id === id);
  if (action === "delete" && !(await ask(`Supprimer le serveur MCP « ${server?.name ?? id} » ?`, "Ses outils ne seront plus proposés à Clark. Ses valeurs enregistrées restent sur ce Mac.", "Supprimer"))) return;
  if (action === "oauth-logout" && !(await ask(`Déconnecter « ${server?.name ?? id} » ?`, "Clark ne pourra plus utiliser ses outils. Tu pourras le reconnecter d'un clic.", "Déconnecter"))) return;
  if (action === "oauth-login") {
    button.disabled = true;
    try {
      const { url } = await post(`/api/mcp/${id}`, { action });
      window.open(url, "_blank", "noopener");
      mcpOAuthNotes.set(id, { text: "La page de connexion s'est ouverte : connecte-toi et accepte, puis reviens ici." });
    } catch (err) {
      mcpOAuthNotes.set(id, { text: err.message, error: true });
    }
    return renderPlugins();
  }
  if (action === "oauth-logout") mcpOAuthNotes.delete(id);
  if (action === "test") {
    mcpTesting.add(id);
    renderPlugins();
  } else card.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    await post(`/api/mcp/${id}`, { action });
    // Carte supprimée : le focus va au bouton d'ajout plutôt que de retomber en haut de la page.
    if (action === "delete") setTimeout(() => (document.activeElement === document.body || !document.body.contains(document.activeElement)) && $("[data-mcp-new]")?.focus(), 300);
  } catch (err) {
    card.querySelectorAll("button").forEach((b) => (b.disabled = false));
    card.querySelector(":scope > .inline-error")?.remove();
    card.insertAdjacentHTML("beforeend", `<p class="inline-error" role="alert">${esc(err.message)}</p>`);
  } finally {
    if (mcpTesting.delete(id)) renderPlugins();
  }
});

side.addEventListener("submit", async (e) => {
  const form = e.target.closest("#mcp-form");
  if (!form) return;
  e.preventDefault();
  if (form.dataset.busy) return;
  const f = form.elements;
  const list = (v) => v.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
  const body = {
    name: f.name.value.trim(),
    transport: form.querySelector('input[name="transport"]:checked').value,
    command: f.command.value.trim(),
    args: f.args.value.split("\n").map((x) => x.trim()).filter(Boolean),
    url: f.url.value.trim(),
    tokenVar: f.tokenVar.value.trim(),
    envVars: list(f.envVars.value),
    trust: form.querySelector('input[name="trust"]:checked').value,
  };
  const error = form.querySelector("#mcp-error");
  form.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
  form.dataset.busy = "1";
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const res = await fetch("/api/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      error.textContent = data.error || `Erreur ${res.status}`;
      error.hidden = false;
      const field = data.field && f[data.field];
      if (field && field.focus) {
        // Le message se place juste sous le champ concerné.
        field.insertAdjacentElement("afterend", error);
        field.setAttribute("aria-invalid", "true");
        field.setAttribute("aria-describedby", "mcp-error");
        field.focus();
      }
      return;
    }
    mcpFormOpen = false;
    mcpFirstTest.add(data.id);
    renderPlugins();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  } finally {
    delete form.dataset.busy;
    submit.disabled = false;
  }
});



