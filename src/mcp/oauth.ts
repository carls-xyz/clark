import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { discoverOAuthServerInfo, exchangeAuthorization, refreshAuthorization, registerClient, selectResourceURL, startAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import type { AuthorizationServerMetadata, OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { paths } from "../config.ts";
import type { McpServer } from "./servers.ts";

/**
 * Connexion OAuth aux serveurs MCP en ligne (Figma, Notion…), comme le fait Claude Code :
 * découverte du serveur d'autorisation, enregistrement de Clark comme client, PKCE, retour sur
 * 127.0.0.1. Les jetons restent dans data/mcp-oauth/ (hors de portée du bac à sable), un
 * fichier par serveur, et sont rafraîchis avant chaque tâche.
 */

type Saved = {
  url: string;
  redirect: string;
  authServer: string;
  metadata: AuthorizationServerMetadata | null;
  resource: string | null;
  client: OAuthClientInformationMixed;
  tokens: OAuthTokens | null;
  expiresAt: number | null;
  connectedAt: number | null;
};

export type McpOAuthStatus = { connected: boolean; at: number | null; expired: boolean };

/** Rafraîchir un jeton qui expire dans moins de 10 minutes. */
const MARGIN = 10 * 60_000;
const PENDING_TTL = 10 * 60_000;

export const oauthDir = () => process.env.CLARK_MCP_OAUTH_DIR?.trim() || resolve(paths.root, "data/mcp-oauth");
const fileOf = (name: string) => join(oauthDir(), `${name}.json`);

function read(name: string): Saved | null {
  try {
    return JSON.parse(readFileSync(fileOf(name), "utf8")) as Saved;
  } catch {
    return null;
  }
}

function write(name: string, s: Saved) {
  mkdirSync(oauthDir(), { recursive: true, mode: 0o700 });
  const file = fileOf(name);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

/** Un serveur peut-il passer par OAuth ? En ligne, et sans jeton fourni à la main dans .env. */
export const usesOAuth = (s: McpServer) => s.transport === "http" && !s.tokenVar;

export function oauthStatus(s: McpServer): McpOAuthStatus {
  const saved = read(s.name);
  const ok = Boolean(saved?.tokens?.access_token) && saved!.url === s.url;
  const expired = ok && saved!.expiresAt !== null && saved!.expiresAt < Date.now() && !saved!.tokens!.refresh_token;
  return { connected: ok && !expired, at: ok ? saved!.connectedAt : null, expired };
}

export function disconnectOAuth(name: string) {
  if (existsSync(fileOf(name))) rmSync(fileOf(name));
}

/** Le jeton d'accès rangé, tel quel (lu au moment de donner la configuration aux moteurs). */
export function storedAccessToken(s: McpServer): string | null {
  if (!usesOAuth(s)) return null;
  const saved = read(s.name);
  if (!saved?.tokens?.access_token || saved.url !== s.url) return null;
  return saved.tokens.access_token;
}

const withExpiry = (t: OAuthTokens) => (t.expires_in ? Date.now() + t.expires_in * 1000 : null);

/** Rafraîchit le jeton d'un serveur s'il expire bientôt. Renvoie le jeton valable, ou null. */
export async function freshAccessToken(s: McpServer, fetchFn?: FetchLike): Promise<string | null> {
  if (!usesOAuth(s)) return null;
  const saved = read(s.name);
  if (!saved?.tokens?.access_token || saved.url !== s.url) return null;
  if (saved.expiresAt === null || saved.expiresAt - Date.now() > MARGIN) return saved.tokens.access_token;
  if (!saved.tokens.refresh_token) return saved.expiresAt > Date.now() ? saved.tokens.access_token : null;
  try {
    const tokens = await refreshAuthorization(saved.authServer, {
      ...(saved.metadata ? { metadata: saved.metadata } : {}),
      clientInformation: saved.client,
      refreshToken: saved.tokens.refresh_token,
      ...(saved.resource ? { resource: saved.resource } : {}),
      ...(fetchFn ? { fetchFn } : {}),
    });
    // Un serveur peut ne pas renvoyer de nouveau jeton de rafraîchissement : on garde l'ancien.
    const next = { ...tokens, refresh_token: tokens.refresh_token ?? saved.tokens.refresh_token };
    write(s.name, { ...saved, tokens: next, expiresAt: withExpiry(next) });
    return next.access_token;
  } catch {
    // Rafraîchissement refusé : le serveur demandera de se reconnecter (« Connecter » dans Connexions).
    return saved.expiresAt > Date.now() ? saved.tokens.access_token : null;
  }
}

/** Avant une tâche : rafraîchit les jetons des serveurs OAuth activés (en parallèle, sans bloquer sur une erreur). */
export async function refreshOAuthTokens(servers: McpServer[], fetchFn?: FetchLike): Promise<void> {
  await Promise.all(servers.filter(usesOAuth).map((s) => freshAccessToken(s, fetchFn).catch(() => null)));
}

// ── Connexion depuis l'interface ─────────────────────────────────────────

type Pending = { server: McpServer; verifier: string; redirect: string; authServer: string; metadata: AuthorizationServerMetadata | null; resource: string | null; client: OAuthClientInformationMixed; at: number };
const pending = new Map<string, Pending>();

/**
 * Prépare la connexion : trouve le serveur d'autorisation, enregistre Clark comme client si
 * besoin (ou reprend l'enregistrement déjà fait pour cette adresse de retour), puis renvoie
 * l'adresse où l'utilisateur se connecte.
 */
export async function startOAuth(s: McpServer, redirect: string, fetchFn?: FetchLike): Promise<{ url: string }> {
  if (!usesOAuth(s)) throw new Error("Ce serveur n'utilise pas OAuth.");
  const info = await discoverOAuthServerInfo(s.url!, fetchFn ? { fetchFn } : {});
  const metadata = info.authorizationServerMetadata ?? null;
  if (metadata && !metadata.authorization_endpoint) throw new Error("Ce serveur ne propose pas de connexion OAuth.");
  // La ressource visée (RFC 8707), pour un jeton limité à ce serveur MCP.
  const provider = { get redirectUrl() { return redirect; }, get clientMetadata() { return clientMetadata(redirect, metadata); }, clientInformation: () => undefined };
  const resourceUrl = await selectResourceURL(s.url!, provider as any, info.resourceMetadata);
  const resource = resourceUrl ? resourceUrl.href : null;

  const prior = read(s.name);
  let client: OAuthClientInformationMixed | null =
    prior && prior.url === s.url && prior.redirect === redirect && prior.authServer === info.authorizationServerUrl ? prior.client : null;
  if (!client) {
    if (metadata && !metadata.registration_endpoint) throw new Error("Ce serveur n'accepte pas l'enregistrement automatique d'une application : il faut un jeton à mettre dans .env.");
    try {
      client = await registerClient(info.authorizationServerUrl, { ...(metadata ? { metadata } : {}), clientMetadata: clientMetadata(redirect, metadata), ...(fetchFn ? { fetchFn } : {}) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Certains services (Figma) n'acceptent que les applications qu'ils ont validées.
      if (/\b(401|403)\b|forbidden/i.test(msg)) throw new Error("ce service refuse que Clark s'enregistre comme application : il n'accepte que certaines applications. Un jeton d'accès mis dans .env peut le remplacer, si le service en propose.");
      throw err;
    }
  }
  const scope = info.resourceMetadata?.scopes_supported?.join(" ") || undefined;
  const state = randomBytes(24).toString("base64url");
  const { authorizationUrl, codeVerifier } = await startAuthorization(info.authorizationServerUrl, {
    ...(metadata ? { metadata } : {}),
    clientInformation: client,
    redirectUrl: redirect,
    state,
    ...(scope ? { scope } : {}),
    ...(resource ? { resource } : {}),
  });
  for (const [k, p] of pending) if (Date.now() - p.at > PENDING_TTL || p.server.name === s.name) pending.delete(k);
  pending.set(state, { server: s, verifier: codeVerifier, redirect, authServer: info.authorizationServerUrl, metadata, resource, client, at: Date.now() });
  return { url: authorizationUrl.href };
}

/** Retour du serveur d'autorisation : échange le code contre les jetons et les range. Renvoie le nom du serveur. */
export async function finishOAuth(state: string | null, code: string | null, fetchFn?: FetchLike): Promise<string> {
  const p = state ? pending.get(state) : undefined;
  if (!p || Date.now() - p.at > PENDING_TTL || !code) throw new Error("Connexion expirée ou inconnue. Relance « Connecter » dans Réglages › Connexions.");
  pending.delete(state!);
  const tokens = await exchangeAuthorization(p.authServer, {
    ...(p.metadata ? { metadata: p.metadata } : {}),
    clientInformation: p.client,
    authorizationCode: code,
    codeVerifier: p.verifier,
    redirectUri: p.redirect,
    ...(p.resource ? { resource: p.resource } : {}),
    ...(fetchFn ? { fetchFn } : {}),
  });
  write(p.server.name, {
    url: p.server.url!,
    redirect: p.redirect,
    authServer: p.authServer,
    metadata: p.metadata,
    resource: p.resource,
    client: p.client,
    tokens,
    expiresAt: withExpiry(tokens),
    connectedAt: Date.now(),
  });
  return p.server.name;
}

/** Sans secret si le service l'accepte (application de bureau), sinon la méthode qu'il annonce en premier. */
function clientMetadata(redirect: string, metadata: AuthorizationServerMetadata | null = null) {
  const methods = metadata?.token_endpoint_auth_methods_supported;
  const method = !methods?.length || methods.includes("none") ? "none" : methods.includes("client_secret_basic") ? "client_secret_basic" : methods[0];
  return {
    client_name: "Clark",
    redirect_uris: [redirect],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
}
