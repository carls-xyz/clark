// ── Menus déroulants : tous dessinés par Clark (ui-sdk Select), aucun menu natif du Mac ──
// Chaque <select> reste dans la page, invisible, et garde son rôle (valeur, événement « change »,
// formulaires) : le menu de Clark est posé par-dessus, dans la même case, et lui renvoie le choix.
// Ainsi rien ne change pour le code qui lit ou règle ces menus, et ils se ressemblent tous.

const SKIN_EMPTY = "__vide"; // un ui-select ne garde pas une valeur vide : elle passe sous ce nom

function skinItemsHtml(select) {
  const item = (o) =>
    `<ui-select-item value="${esc(o.value === "" ? SKIN_EMPTY : o.value)}"${o.disabled ? " disabled" : ""}><ui-select-item-text>${esc(o.textContent.trim())}</ui-select-item-text><ui-select-item-indicator>${CHECK_ICON}</ui-select-item-indicator></ui-select-item>`;
  let html = "";
  let groups = 0;
  for (const c of select.children) {
    if (c.tagName === "OPTGROUP") {
      const opts = [...c.children].filter((o) => o.tagName === "OPTION" && !o.hidden);
      html += `${groups++ || html ? "<ui-select-separator></ui-select-separator>" : ""}<ui-select-group><ui-select-group-label>${esc(c.label)}</ui-select-group-label>${opts.map(item).join("")}</ui-select-group>`;
    } else if (c.tagName === "OPTION" && !c.hidden) html += item(c);
  }
  return html;
}

/** Le nom du menu : son <label for>, son aria-label, ou le <label> qui l'entoure. */
function skinName(select) {
  const byFor = select.id ? document.querySelector(`label[for="${CSS.escape(select.id)}"]`) : null;
  const around = select.closest("label");
  const text = select.getAttribute("aria-label") || byFor?.textContent || around?.firstChild?.textContent || "";
  return text.replace(/\s+/g, " ").trim();
}

function skinSync(select) {
  const skin = select.skin;
  if (!skin) return;
  const v = select.value === "" ? SKIN_EMPTY : select.value;
  if (skin.value !== v) skin.value = v;
  skin.disabled = select.disabled;
  select.parentElement.hidden = select.hidden;
}

function skinRebuild(select) {
  const content = select.skin?.querySelector("ui-select-content");
  if (!content) return;
  content.innerHTML = skinItemsHtml(select);
  skinSync(select);
}

function skinSelect(select) {
  select.dataset.skin = "1";
  const cs = getComputedStyle(select);
  const wrap = document.createElement("span");
  // Un menu qui prend toute la largeur reste en bloc ; un petit menu (puce, tri) reste dans la ligne.
  const full = cs.width.endsWith("%") || (select.offsetWidth > 0 && select.parentElement && select.offsetWidth >= select.parentElement.clientWidth - 2);
  wrap.className = `skin${full ? " is-block" : ""}`;
  // Ses marges passent à l'enveloppe : le menu de Clark couvre exactement la boîte du menu natif.
  for (const side of ["Top", "Right", "Bottom", "Left"]) wrap.style[`margin${side}`] = cs[`margin${side}`];
  select.style.margin = "0";
  select.parentElement.insertBefore(wrap, select);
  wrap.append(select);
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const extra = [...select.classList].filter((c) => c === "chip-select" || c === "conv-sort").join(" ");
  const name = skinName(select);
  wrap.insertAdjacentHTML(
    "beforeend",
    `<ui-select class="skin-select" default-value="${esc(select.value === "" ? SKIN_EMPTY : select.value)}">
      <ui-select-trigger><button type="button" class="skin-trigger${extra ? ` ${extra}` : ""}"${name ? ` aria-label="${esc(name)}"` : ""}><ui-select-value></ui-select-value>${CHEVRON_ICON}</button></ui-select-trigger>
      <ui-select-content class="model-menu skin-menu" align="start" side-offset="6">${skinItemsHtml(select)}</ui-select-content>
    </ui-select>`,
  );
  const skin = wrap.querySelector("ui-select");
  select.skin = skin;
  skin.native = select;

  // Le code qui règle la valeur du menu natif (retour en arrière après une erreur) met aussi à jour celui de Clark.
  for (const prop of ["value", "selectedIndex"]) {
    const d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    Object.defineProperty(select, prop, {
      configurable: true,
      get() {
        return d.get.call(this);
      },
      set(v) {
        d.set.call(this, v);
        skinSync(this);
      },
    });
  }
  // Options qui changent, menu désactivé ou masqué : le menu de Clark suit.
  new MutationObserver((records) => {
    if (records.some((r) => r.type === "childList" || r.target !== select)) skinRebuild(select);
    else skinSync(select);
  }).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "label", "selected"] });
  skinSync(select);
}

function skinSelects(root = document) {
  for (const s of root.querySelectorAll("select:not([data-skin])")) {
    // Un menu interne (masqué aux lecteurs d'écran dès le départ) ou à choix multiple garde sa forme.
    if (s.multiple || s.size > 1 || s.getAttribute("aria-hidden") === "true") continue;
    skinSelect(s);
  }
}

// Choix dans le menu de Clark : la valeur part dans le menu natif, avec ses événements habituels.
// L'événement du composant ne remonte pas : écouté sur le document, en capture.
document.addEventListener(
  "valuechange",
  (e) => {
    const skin = e.target.closest?.("ui-select.skin-select");
    const select = skin?.native;
    if (!select) return;
    const value = e.detail?.value === SKIN_EMPTY ? "" : (e.detail?.value ?? "");
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, value);
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  },
  true,
);

// Le composant lance aussi ses propres « input » et « change » : seuls ceux du menu natif comptent,
// sinon un même choix serait enregistré deux fois.
for (const type of ["input", "change"])
  document.addEventListener(
    type,
    (e) => {
      if (e.target instanceof Element && e.target.matches("ui-select.skin-select")) e.stopImmediatePropagation();
    },
    true,
  );

// Un clic sur l'étiquette d'un menu ouvre le menu de Clark (pas le menu natif, invisible).
document.addEventListener("click", (e) => {
  const label = e.target.closest?.("label[for]");
  const select = label ? document.getElementById(label.htmlFor) : null;
  if (!select?.skin) return;
  e.preventDefault();
  select.skin.querySelector(".skin-trigger")?.focus();
});

// Les pages se redessinent souvent : chaque nouveau menu natif reçoit le sien.
let skinQueued = false;
new MutationObserver(() => {
  if (skinQueued) return;
  skinQueued = true;
  queueMicrotask(() => {
    skinQueued = false;
    skinSelects();
  });
}).observe(document.body, { childList: true, subtree: true });
skinSelects();
