import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { disconnectOAuth, finishOAuth, freshAccessToken, oauthDir, oauthStatus, startOAuth, usesOAuth } from "../src/mcp/oauth.ts";
import { claudeMcpConfig, codexMcpConfig } from "../src/mcp/servers.ts";
import { Store } from "../src/memory/store.ts";

/** Un faux service : métadonnées de la ressource et du serveur d'autorisation, enregistrement, jetons. */
function fakeService() {
  const calls: { url: string; body: URLSearchParams | any }[] = [];
  let issued = 0;
  const fetchFn = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
    const body = init?.headers && new Headers(init.headers).get("content-type")?.includes("json") ? JSON.parse(raw) : new URLSearchParams(raw);
    calls.push({ url: url.href, body });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
      return json({ resource: "https://mcp.exemple.com/mcp", authorization_servers: ["https://auth.exemple.com"], scopes_supported: ["files:read"] });
    if (url.host === "auth.exemple.com" && url.pathname.startsWith("/.well-known/"))
      return json({
        issuer: "https://auth.exemple.com",
        authorization_endpoint: "https://auth.exemple.com/authorize",
        token_endpoint: "https://auth.exemple.com/token",
        registration_endpoint: "https://auth.exemple.com/register",
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    if (url.pathname === "/register") return json({ ...body, client_id: "clark-client" }, 201);
    if (url.pathname === "/token") {
      issued++;
      return json({ access_token: `acces-${issued}`, token_type: "Bearer", expires_in: body.get("grant_type") === "refresh_token" ? 3600 : 60, refresh_token: `rafraichir-${issued}` });
    }
    return new Response("introuvable", { status: 404 });
  };
  return { fetchFn: fetchFn as any, calls };
}

test("OAuth MCP : connexion complète, jetons rangés hors de la base, puis donnés aux deux moteurs", async () => {
  const s = new Store(":memory:");
  assert.ok(s.mcp.add({ name: "figma", transport: "http", url: "https://mcp.exemple.com/mcp" }).ok);
  const server = s.mcp.list()[0];
  assert.ok(usesOAuth(server));
  assert.deepEqual(oauthStatus(server), { connected: false, at: null, expired: false });

  const svc = fakeService();
  const redirect = "http://127.0.0.1:4310/oauth/mcp";
  const { url } = await startOAuth(server, redirect, svc.fetchFn);
  const auth = new URL(url);
  assert.equal(auth.origin + auth.pathname, "https://auth.exemple.com/authorize");
  assert.equal(auth.searchParams.get("client_id"), "clark-client");
  assert.equal(auth.searchParams.get("redirect_uri"), redirect);
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  assert.equal(auth.searchParams.get("resource"), "https://mcp.exemple.com/mcp");
  assert.equal(auth.searchParams.get("scope"), "files:read");
  const reg = svc.calls.find((c) => c.url.endsWith("/register"))!;
  assert.deepEqual(reg.body.redirect_uris, [redirect]);
  assert.equal(reg.body.client_name, "Clark");
  assert.equal(reg.body.token_endpoint_auth_method, "none", "sans secret quand le service l'accepte");
  assert.equal(reg.body.token_endpoint_auth_method, "none", "sans secret quand le service l'accepte");

  await assert.rejects(finishOAuth("mauvais-etat", "code", svc.fetchFn), /expirée ou inconnue/);
  assert.equal(await finishOAuth(auth.searchParams.get("state"), "le-code", svc.fetchFn), "figma");
  const exchange = svc.calls.find((c) => c.url.endsWith("/token"))!;
  assert.equal(exchange.body.get("code"), "le-code");
  assert.ok(exchange.body.get("code_verifier"));
  await assert.rejects(finishOAuth(auth.searchParams.get("state"), "le-code", svc.fetchFn), /expirée ou inconnue/, "un retour ne sert qu'une fois");

  const st = oauthStatus(server);
  assert.equal(st.connected, true);
  const file = join(oauthDir(), "figma.json");
  assert.equal(statSync(file).mode & 0o777, 0o600, "fichier lisible par l'utilisateur seul");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).tokens.access_token, "acces-1");

  assert.deepEqual(claudeMcpConfig([server]).figma, { type: "http", url: "https://mcp.exemple.com/mcp", headers: { Authorization: "Bearer acces-1" } });
  const codex = codexMcpConfig([server]);
  assert.deepEqual(codex["mcp_servers.figma.http_headers"], { Authorization: "Bearer acces-1" });
  assert.equal(codex["mcp_servers.figma.bearer_token_env_var"], undefined);

  // Le jeton expire dans 60 s (< 10 min) : rafraîchi avant la tâche, l'ancien jeton de rafraîchissement remplacé.
  assert.equal(await freshAccessToken(server, svc.fetchFn), "acces-2");
  const refresh = svc.calls.filter((c) => c.url.endsWith("/token"))[1];
  assert.equal(refresh.body.get("grant_type"), "refresh_token");
  assert.equal(refresh.body.get("refresh_token"), "rafraichir-1");
  // Valable une heure : plus de rafraîchissement.
  assert.equal(await freshAccessToken(server, svc.fetchFn), "acces-2");
  assert.equal(svc.calls.filter((c) => c.url.endsWith("/token")).length, 2);

  // Reconnexion : l'enregistrement du client est repris, pas refait.
  await startOAuth(server, redirect, svc.fetchFn);
  assert.equal(svc.calls.filter((c) => c.url.endsWith("/register")).length, 1);

  disconnectOAuth("figma");
  assert.equal(oauthStatus(server).connected, false);
  assert.equal(claudeMcpConfig([server]).figma.headers, undefined);
});

test("OAuth MCP : service qui exige un secret client (comme Figma), envoyé à l'échange du code", async () => {
  const s = new Store(":memory:");
  s.mcp.add({ name: "secret", transport: "http", url: "https://mcp.exemple.com/mcp" });
  const server = s.mcp.list()[0];
  const svc = fakeService();
  const base = svc.fetchFn;
  let tokenAuth: string | null = null;
  const fetchFn = async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "auth.exemple.com" && url.pathname.startsWith("/.well-known/")) {
      const meta = await (await base(input, init)).json();
      return new Response(JSON.stringify({ ...meta, token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"] }), { headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/register") {
      await base(input, init);
      const body = JSON.parse(String(init!.body));
      return new Response(JSON.stringify({ ...body, client_id: "cid", client_secret: "csecret" }), { status: 201, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/token") tokenAuth = new Headers(init!.headers).get("authorization");
    return base(input, init);
  };
  const { url } = await startOAuth(server, "http://127.0.0.1:4310/oauth/mcp", fetchFn as any);
  assert.equal(svc.calls.find((c) => c.url.endsWith("/register"))!.body.token_endpoint_auth_method, "client_secret_basic");
  await finishOAuth(new URL(url).searchParams.get("state"), "c", fetchFn as any);
  assert.equal(tokenAuth, `Basic ${Buffer.from("cid:csecret").toString("base64")}`);
  assert.equal(oauthStatus(server).connected, true);
  disconnectOAuth("secret");
});

test("OAuth MCP : service qui refuse l'enregistrement de Clark (Figma) : message clair, rien de rangé", async () => {
  const s = new Store(":memory:");
  s.mcp.add({ name: "ferme", transport: "http", url: "https://mcp.exemple.com/mcp" });
  const server = s.mcp.list()[0];
  const base = fakeService().fetchFn;
  const fetchFn = async (input: string | URL, init?: RequestInit) =>
    new URL(String(input)).pathname === "/register" ? new Response("Forbidden", { status: 403 }) : base(input, init);
  await assert.rejects(startOAuth(server, "http://127.0.0.1:4310/oauth/mcp", fetchFn as any), /refuse que Clark s'enregistre/);
  assert.equal(oauthStatus(server).connected, false);
});

test("OAuth MCP : un jeton de .env passe avant, et l'adresse changée invalide la connexion", async () => {
  const s = new Store(":memory:");
  s.mcp.add({ name: "notion", transport: "http", url: "https://mcp.exemple.com/mcp", tokenVar: "NOTION_TOKEN" });
  s.mcp.add({ name: "local", transport: "stdio", command: "node" });
  const [notion, local] = s.mcp.list();
  assert.equal(usesOAuth(notion), false, "jeton fourni à la main : pas de connexion OAuth");
  assert.equal(usesOAuth(local), false);
  await assert.rejects(startOAuth(notion, "http://127.0.0.1:1/oauth/mcp"), /n'utilise pas OAuth/);

  s.mcp.add({ name: "figma", transport: "http", url: "https://mcp.exemple.com/mcp" });
  const figma = s.mcp.list().find((m) => m.name === "figma")!;
  const svc = fakeService();
  const { url } = await startOAuth(figma, "http://127.0.0.1:4310/oauth/mcp", svc.fetchFn);
  await finishOAuth(new URL(url).searchParams.get("state"), "c", svc.fetchFn);
  assert.equal(oauthStatus(figma).connected, true);
  const moved = { ...figma, url: "https://autre.exemple.com/mcp" };
  assert.equal(oauthStatus(moved).connected, false, "un jeton n'est jamais envoyé à une autre adresse");
  assert.equal(claudeMcpConfig([moved]).figma.headers, undefined);
  disconnectOAuth("figma");
});
