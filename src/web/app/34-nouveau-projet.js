// ── « Nouveau projet… » dans le choix du projet d'une tâche de code : un dépôt ajouté sur place ──

let projectBefore = "";

/** Un nom de projet valable tiré du dossier : minuscules, chiffres et tirets. */
const projectNameOf = (path) =>
  path
    .split("/")
    .filter(Boolean)
    .pop()
    ?.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) ?? "";

$("#dev-project").addEventListener("change", (e) => {
  if (e.target.value !== NEW_PROJECT) {
    projectBefore = e.target.value;
    return;
  }
  // Le choix reste sur le projet d'avant tant que le nouveau n'est pas ajouté (au départ, le premier de la liste).
  e.target.value = projectBefore || ([...e.target.options].find((o) => o.value !== NEW_PROJECT)?.value ?? "");
  const form = $("#new-project-form");
  form.reset();
  $("#np-error").hidden = true;
  form.querySelector('button[type="submit"]').disabled = false;
  $("#new-project").showModal();
  $("#np-path").focus();
});

$("#new-project").addEventListener("click", async (e) => {
  if (e.target.closest("[data-new-project-close]") || e.target === e.currentTarget) return $("#new-project").close();
  const pick = e.target.closest("[data-np-pick]");
  if (!pick) return;
  pick.disabled = true;
  try {
    const r = await post("/api/pick", { kind: "folder" });
    if (r.path) {
      $("#np-path").value = r.path;
      if (!$("#np-name").value.trim()) $("#np-name").value = projectNameOf(r.path);
    }
  } catch (err) {
    $("#np-error").textContent = err.message;
    $("#np-error").hidden = false;
  } finally {
    pick.disabled = false;
  }
});

// Un chemin collé à la main : le nom suit aussi, tant que tu ne l'as pas écrit toi-même.
$("#np-path").addEventListener("change", (e) => {
  if (!$("#np-name").value.trim() && e.target.value.trim()) $("#np-name").value = projectNameOf(e.target.value.trim());
});

$("#new-project-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.currentTarget.elements;
  const btn = e.currentTarget.querySelector('button[type="submit"]');
  btn.disabled = true;
  $("#np-error").hidden = true;
  try {
    const r = await post("/api/dev/projects", { name: f.name.value.trim(), path: f.path.value.trim(), testCommand: f.testCommand.value.trim() });
    $("#new-project").close();
    // Le projet arrive avec l'état : il est choisi dès qu'il apparaît dans la liste.
    const select = $("#dev-project");
    const choose = () => {
      if (![...select.options].some((o) => o.value === String(r.id))) return false;
      select.value = String(r.id);
      projectBefore = select.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    };
    if (!choose()) {
      const started = Date.now();
      const timer = setInterval(() => (choose() || Date.now() - started > 10_000) && clearInterval(timer), 150);
    }
    input.focus();
  } catch (err) {
    btn.disabled = false;
    $("#np-error").textContent = err.message;
    $("#np-error").hidden = false;
  }
});
