/**
 * Scripts exécutés dans la page, partagés par les deux pilotes (le Chrome de Clark par Playwright, et le
 * Chrome de l'utilisateur par l'extension). Ce sont des chaînes : elles tournent dans le navigateur, pas dans Node.
 */

/** Plafond d'éléments relevés : au-delà, la lecture le dit (jamais de perte silencieuse). */
export const MAX_ELEMENTS = 250;

/**
 * Relevé de la page : les éléments visibles avec lesquels on peut agir reçoivent une référence
 * (data-clark-ref), et le texte visible est relevé.
 * - Une modale ouverte (role=dialog, aria-modal, <dialog open>) passe seule : le fond qu'elle masque
 *   n'est ni listé ni lu, comme pour une personne qui la regarde.
 * - Un élément sous inert ou aria-hidden=true n'est pas listé.
 * - États lus : coché, déplié, choisi, désactivé (y compris aria-disabled), valeur d'une liste ou d'une combobox.
 * - Les éléments au-delà du plafond sont comptés et signalés.
 */
export const SNAPSHOT = `(() => {
  const MAX = ${MAX_ELEMENTS};
  const sel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=combobox], [role=listbox], [role=textbox], [role=searchbox], [role=slider], [role=spinbutton], [role=treeitem], [aria-haspopup]:not([aria-haspopup=false]), [contenteditable=""], [contenteditable=true]';
  document.querySelectorAll('[data-clark-ref]').forEach((e) => e.removeAttribute('data-clark-ref'));
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
  };
  // La modale du dessus : la dernière ouverte et visible.
  // Une simple bulle (role=dialog non modal) ne compte pas. Modale : aria-modal, <dialog> modal, alerte, ou le
  // reste de la page rendu inerte (Radix, Headless UI cachent le fond par aria-hidden ou inert).
  const backdrop = [...(document.body ? document.body.children : [])].some((c) => c.hasAttribute('inert') || c.getAttribute('aria-hidden') === 'true');
  const dialogs = [...document.querySelectorAll('[role=dialog], [role=alertdialog], dialog[open]')].filter((d) => shown(d) && (d.getAttribute('aria-modal') === 'true' || d.getAttribute('role') === 'alertdialog' || (d.tagName === 'DIALOG' && d.matches(':modal')) || (backdrop && !d.closest('[inert], [aria-hidden=true]'))));
  const modal = dialogs.at(-1) || null;
  // Menus et listes déroulantes ouverts hors de la modale (portails) : on les garde, ils viennent d'elle.
  const popups = modal ? [...document.querySelectorAll('[role=listbox], [role=menu], [data-radix-popper-content-wrapper]')].filter((p) => shown(p) && !modal.contains(p)) : [];
  const roots = modal ? [modal, ...popups] : [document];
  const hidden = (el) => !!el.closest('[inert], [aria-hidden=true]') && !(modal && modal.contains(el)) && !popups.some((p) => p.contains(el));
  const out = [];
  let n = 0;
  let more = 0;
  const seen = new Set();
  for (const root of roots) for (const el of root.querySelectorAll(sel)) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (!shown(el) || hidden(el)) continue;
    if (n >= MAX) { more++; continue; }
    const ref = 'e' + ++n;
    el.setAttribute('data-clark-ref', ref);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || '';
    const type = (el.getAttribute('type') || '').toLowerCase();
    const labels = el.labels ? [...el.labels].map((l) => l.innerText).join(' ') : '';
    const lb = el.getAttribute('aria-labelledby');
    const labelled = lb ? lb.split(/\\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ') : '';
    const own = tag === 'input' ? (['submit', 'button', 'reset'].includes(type) ? el.value : '') : tag === 'select' || tag === 'textarea' || role === 'combobox' ? '' : el.innerText;
    const name = (el.getAttribute('aria-label') || labelled || labels || own || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '')
      .replace(/\\s+/g, ' ').trim().slice(0, 120);
    const form = el.form || el.closest('form');
    const submits = (tag === 'button' && (type === '' || type === 'submit') && !!form) || (tag === 'input' && (type === 'submit' || type === 'image'));
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    const secret = type === 'password' || /cc-|password|one-time-code/.test(ac);
    let value;
    if ((tag === 'input' || tag === 'textarea') && !secret && !['submit', 'button', 'reset', 'checkbox', 'radio'].includes(type)) value = String(el.value || '');
    else if (tag === 'select') value = [...el.selectedOptions].map((o) => o.text).join(', ');
    else if (role === 'combobox' || role === 'spinbutton' || role === 'slider') value = el.getAttribute('aria-valuetext') || ('value' in el ? String(el.value || '') : '') || el.innerText || el.getAttribute('aria-valuenow') || '';
    else if (el.isContentEditable) value = el.innerText;
    if (value !== undefined) value = value.replace(/\\s+/g, ' ').trim().slice(0, 300) || undefined;
    const aria = (k) => el.getAttribute(k);
    const checked = type === 'checkbox' || type === 'radio' ? !!el.checked : aria('aria-checked') === 'true' ? true : aria('aria-checked') === 'false' ? false : undefined;
    const expanded = aria('aria-expanded') === 'true' ? true : aria('aria-expanded') === 'false' ? false : undefined;
    const selected = aria('aria-selected') === 'true' || (tag === 'option' && el.selected) ? true : undefined;
    const disabled = !!el.disabled || aria('aria-disabled') === 'true';
    out.push({ ref, tag, role, name, type, href: tag === 'a' ? el.href : null, submits, secret, value, disabled, checked, expanded, selected });
  }
  const textRoot = modal || document.body;
  const text = (textRoot ? textRoot.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 8000);
  const modalName = modal ? (modal.getAttribute('aria-label') || (modal.getAttribute('aria-labelledby') && document.getElementById(modal.getAttribute('aria-labelledby'))?.innerText) || modal.querySelector('h1,h2,h3')?.innerText || 'sans titre').replace(/\\s+/g, ' ').trim().slice(0, 120) : undefined;
  return { url: location.href, title: document.title, text, elements: out, modal: modalName, more: more || undefined };
})()`;

/**
 * Prépare un élément pour un geste « réel » (souris) : le fait venir au centre de l'écran, puis rend son centre
 * en pixels CSS de la fenêtre, et si un autre élément le recouvre à cet endroit.
 */
export const pointOf = (ref: string) => `(() => {
  const el = document.querySelector('[data-clark-ref="${ref.replace(/[^\w-]/g, "")}"]');
  if (!el) return { error: "Élément introuvable : la page a changé, relis-la." };
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  const top = document.elementFromPoint(x, y);
  const covered = !!top && top !== el && !el.contains(top) && !top.contains(el);
  return { x, y, covered, by: covered ? (top.getAttribute('aria-label') || top.innerText || top.tagName).toString().replace(/\\s+/g, ' ').trim().slice(0, 80) : '' };
})()`;

/** Met le focus dans un champ et sélectionne son contenu (la frappe qui suit le remplace). */
export const focusAndSelect = (ref: string) => `(() => {
  const el = document.querySelector('[data-clark-ref="${ref.replace(/[^\w-]/g, "")}"]');
  if (!el) return { error: "Élément introuvable : la page a changé, relis-la." };
  el.scrollIntoView({ block: 'center', behavior: 'instant' });
  el.focus();
  if (typeof el.select === 'function') el.select();
  else if (el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  return { ok: document.activeElement === el || el.contains(document.activeElement), empty: !('value' in el ? el.value : el.innerText) };
})()`;

/** Choisit une option d'un vrai <select> (par son texte, puis par sa valeur), comme une personne. */
export const selectOption = (ref: string, value: string) => `(() => {
  const el = document.querySelector('[data-clark-ref="${ref.replace(/[^\w-]/g, "")}"]');
  if (!el || el.tagName !== 'SELECT') return { error: "Ce n'est pas une liste <select> : clique-la pour l'ouvrir, puis clique l'option." };
  const want = ${JSON.stringify(value)};
  const opt = [...el.options].find((o) => o.text.trim() === want) || [...el.options].find((o) => o.value === want) || [...el.options].find((o) => o.text.trim().toLowerCase().includes(want.toLowerCase()));
  if (!opt) return { error: 'Option introuvable : ' + [...el.options].map((o) => o.text.trim()).slice(0, 30).join(' | ') };
  el.value = opt.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
})()`;

/** Le texte cherché est-il dans la page (ou la modale) ? Sert à attendre un élément chargé plus tard. */
export const hasText = (text: string) => `(() => {
  const want = ${JSON.stringify(text.toLowerCase())};
  return (document.body ? document.body.innerText : '').toLowerCase().includes(want);
})()`;
