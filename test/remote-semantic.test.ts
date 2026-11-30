import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Store } from "../src/memory/store.ts";
import { remoteSemantic } from "../src/memory/remote-semantic.ts";

/** Lance le vrai serveur d'outils, comme Codex le fait, appelle recall, et regarde ses processus enfants. */
async function recallThroughMcp(env: Record<string, string>, query: string): Promise<{ text: string; children: string[] }> {
  const child = spawn(process.execPath, [resolve(import.meta.dirname, "../src/memory/mcp-server.ts")], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  const lines: string[] = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d.toString();
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  });
  const send = (m: unknown) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const reply = async (id: number) => {
    for (let k = 0; k < 400; k++) {
      const l = lines.find((x) => x.includes(`"id":${id}`));
      if (l) return JSON.parse(l);
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`pas de réponse ${id}`);
  };
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
  await reply(1);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recall", arguments: { query } } });
  const r = await reply(2);
  // Les processus lancés par le serveur d'outils pendant l'appel (un calcul d'embeddings y apparaîtrait).
  const ps = spawnSync("pgrep", ["-P", String(child.pid)], { encoding: "utf8" });
  const children = ps.stdout.split("\n").filter(Boolean);
  child.kill();
  return { text: r.result.content.map((c: { text: string }) => c.text).join("\n"), children };
}

function dbWith(...contents: string[]) {
  const file = join(mkdtempSync(join(tmpdir(), "clark-remote-sem-")), "c.db");
  const store = new Store(file);
  const ids = contents.map((content) => store.remember({ kind: "fact", content }));
  store.db.close();
  return { file, ids };
}

test("Codex : sans réponse de Clark, recall retombe sur les mots, et aucun processus de calcul ne démarre", async () => {
  const { file } = dbWith("Le portfolio est déployé sur Vercel.");
  const { text, children } = await recallThroughMcp({ CLARK_DB: file, CLARK_INTERNAL_URL: "http://127.0.0.1:9", CLARK_INTERNAL_TOKEN: "x" }, "portfolio");
  assert.match(text, /Vercel/, "trouvé par les mots");
  assert.deepEqual(children, [], "aucun second processus d'embeddings");
});

test("Codex : la recherche par le sens est demandée à Clark, qui seul calcule", async () => {
  const { file, ids } = dbWith("Le portfolio est déployé sur Vercel.");
  const asked: unknown[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      asked.push({ path: req.url, token: req.headers["x-clark-internal"], body: JSON.parse(body) });
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ hits: [{ ref: `memory:${ids[0]}`, kind: "memory", title: "portfolio", score: 0.8 }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const { text, children } = await recallThroughMcp({ CLARK_DB: file, CLARK_INTERNAL_URL: `http://127.0.0.1:${port}`, CLARK_INTERNAL_TOKEN: "jeton" }, "mon site perso");
    assert.match(text, /Vercel/, "trouvé par le sens, sans un mot en commun");
    assert.deepEqual(asked, [{ path: "/internal/semantic", token: "jeton", body: { query: "mon site perso", kind: "memory", limit: 8 } }]);
    assert.deepEqual(children, []);
  } finally {
    server.close();
  }
});

test("recherche à distance : adresse inconnue ou erreur → échec, que recall rattrape", async () => {
  await assert.rejects(() => remoteSemantic({})("x", {}), /adresse interne/);
  const failing = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(() => remoteSemantic({ CLARK_INTERNAL_URL: "http://x", CLARK_INTERNAL_TOKEN: "t" }, failing)("x", {}), /erreur 500/);
});
