import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Le script du bandeau, évalué avec le strict nécessaire autour (pas de navigateur).
function load(state: unknown) {
  const src = readFileSync(new URL("../src/web/app/36-bandeau-accord.js", import.meta.url), "utf8");
  const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const stub = { addEventListener() {} };
  const run = new Function("state", "esc", "CSS", "thread", "document", "window", "view", "pastId", "$", `${src}; return { askBarItems, askBarHtml, askLine };`);
  return run(state, esc, { escape: (s: string) => s }, stub, stub, stub, "chat", null, () => null) as {
    askBarItems: () => { key: string; who: string; line: string }[];
    askBarHtml: (item: unknown, i: number, n: number) => string;
    askLine: (s: string) => string;
  };
}

const approval = (id: string, summary: string, extra = {}) => ({ id, taskId: 1, tool: "Bash", summary, agent: null, expiresAt: 0, devTask: null, ...extra });
const mail = { id: 7, to: "Léa <lea@x.example>", cc: null, subject: "Re: devis", body: "Bonjour Léa", reply: true };

test("bandeau : une décision, l'action en une ligne et qui la demande", () => {
  const b = load({ approvals: [approval("a1", "Commande shell :\nnpm run build")], mails: [] });
  const [item] = b.askBarItems();
  assert.equal(item.line, "Commande shell · npm run build");
  const html = b.askBarHtml(item, 0, 1);
  assert.match(html, /Clark attend ton accord/);
  assert.match(html, /data-answer="ok">Valider/);
  assert.match(html, /Voir le contexte/);
  assert.doesNotMatch(html, /data-ask-next/);
  assert.equal(b.askLine("iMessage à Julie (+33600000000) :\n\nBonjour Julie"), "iMessage à Julie (+33600000000) · Bonjour Julie");
});

test("bandeau : plusieurs décisions, « N décisions en attente », une à la fois, flèche suivante", () => {
  const b = load({ approvals: [approval("a1", "Commande shell :\nnpm test", { devTask: 28 }), approval("a2", "Commande shell :\nls")], mails: [mail] });
  const items = b.askBarItems();
  assert.equal(items.length, 3);
  const html = b.askBarHtml(items[0], 0, 3);
  assert.match(html, /3 décisions en attente/);
  assert.match(html, /1 sur 3/);
  assert.match(html, /Tâche dev #28 · Commande shell · npm test/);
  assert.match(html, /data-ask-next/);
});

test("bandeau : un mail ne part pas depuis la ligne repliée ; « Relire le mail » le déplie avec son texte et Envoyer", () => {
  const b = load({ approvals: [], mails: [mail] });
  const [item] = b.askBarItems();
  const folded = b.askBarHtml(item, 0, 1);
  assert.match(folded, /Clark veut répondre à un mail/);
  assert.match(folded, /data-ask-unfold>Relire le mail/);
  assert.doesNotMatch(folded, /data-mail-action="send"/);
});

test("bandeau : ne pas valider une seconde ligne invisible", () => {
  const b = load({ approvals: [approval("a3", "Première ligne\nDeuxième ligne")] });
  const html = b.askBarHtml(b.askBarItems()[0], 0, 1);
  assert.match(html, /Relire la demande/);
  assert.doesNotMatch(html, /data-answer="ok"/);
});
