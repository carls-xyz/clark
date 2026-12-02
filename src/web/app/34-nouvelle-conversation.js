// ── Fenêtre « Nouvelle conversation » : titre, interlocuteur, dossier, objectif, modèle ──
// Tout est facultatif. La conversation en cours n'est pas perdue : elle reste dans la barre de gauche.

const NC_NEW_FOLDER = "__nouveau";

function ncOption(value, label, selected = false) {
  return `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
}

/** Les menus de la fenêtre, remplis à l'ouverture avec l'état du moment. */
function ncFill() {
  const contacts = (state?.contacts ?? []).filter((c) => c.role !== null);
  $("#nc-agent").innerHTML = ncOption("", "Clark") + contacts.map((c) => ncOption(c.role, c.name)).join("");

  const folders = state?.folders ?? [];
  // Rangée par défaut dans le dossier affiché dans la barre, s'il y en a un.
  $("#nc-folder").innerHTML =
    ncOption("", "Aucun") + folders.map((f) => ncOption(f, f, f === convFolder)).join("") + ncOption(NC_NEW_FOLDER, "Nouveau dossier…");

  // « Celui de Clark » suit le sélecteur de la barre ; un modèle choisi ici reste propre à cette conversation.
  const engines = (state?.engines ?? []).filter((e) => e.ready !== false && (e.models ?? []).length);
  const main = engines.find((e) => e.main) ?? engines[0];
  const mainLabel = main ? `${ENGINE_NAMES[main.name] ?? main.name}${main.choice?.model ? ` · ${(main.models.find((m) => m.id === main.choice.model) ?? { name: main.choice.model }).name}` : ""}` : "";
  $("#nc-model").innerHTML =
    ncOption("", main ? `Celui de Clark (${mainLabel})` : "Celui de Clark") +
    engines
      .map(
        (e) =>
          `<optgroup label="${esc(ENGINE_NAMES[e.name] ?? e.name)}">${ncOption(`${e.name}|`, `${ENGINE_NAMES[e.name] ?? e.name} · par défaut`)}${e.models
            .map((m) => ncOption(`${e.name}|${m.id}`, `${ENGINE_NAMES[e.name] ?? e.name} · ${m.name}`))
            .join("")}</optgroup>`,
      )
      .join("");
}

function openNewConversation() {
  const form = $("#new-conv-form");
  form.reset();
  ncFill();
  $("#nc-folder-new").hidden = true;
  $("#nc-error").hidden = true;
  form.querySelector('button[type="submit"]').disabled = false;
  $("#new-conv").showModal();
  $("#nc-title").focus();
}

$("#new-conv").addEventListener("change", (e) => {
  if (e.target.id !== "nc-folder") return;
  const fresh = e.target.value === NC_NEW_FOLDER;
  $("#nc-folder-new").hidden = !fresh;
  if (fresh) $("#nc-folder-new").focus();
});

$("#new-conv").addEventListener("click", (e) => {
  if (e.target.closest("[data-new-conv-close]") || e.target === e.currentTarget) $("#new-conv").close();
});

// Entrée dans un champ d'une ligne ouvre la conversation (dans l'objectif, Entrée va à la ligne).
$("#new-conv-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget.elements;
  const folder = f.folder.value === NC_NEW_FOLDER ? f.folderNew.value.trim() : f.folder.value;
  if (f.folder.value === NC_NEW_FOLDER && !folder) {
    f.folderNew.setAttribute("aria-invalid", "true");
    return f.folderNew.focus();
  }
  f.folderNew.removeAttribute("aria-invalid");
  const [engine, model] = f.model.value ? f.model.value.split("|") : [null, null];
  const btn = e.currentTarget.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    if (pastId) location.hash = "#conversation";
    await post("/api/conversation/new", {
      agent: f.agent.value || null,
      title: f.title.value,
      folder,
      goal: f.goal.value,
      engine,
      model: model || null,
    });
    $("#new-conv").close();
    location.hash = "#conversation";
    input.focus();
  } catch (err) {
    btn.disabled = false;
    $("#nc-error").textContent = `Nouvelle conversation impossible : ${err.message}`;
    $("#nc-error").hidden = false;
  }
});
