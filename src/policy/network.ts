import { execFileSync } from "node:child_process";
import { basename, isAbsolute, resolve } from "node:path";

/**
 * Réseau limité par domaine (idée reprise d'Unharnessed : le système décide de ce qui est permis).
 *
 * Les bacs à sable des moteurs n'ont PAS de réseau. Mais certaines commandes en sortent : git et gh dans une
 * tâche de code (Claude), une commande dont Codex demande de sortir de son bac à sable, toute commande quand
 * le bac à sable est coupé (CLARK_SANDBOX=off). Celles-là ne joignent que des domaines autorisés.
 * Ça s'AJOUTE à l'accord : une commande vers un domaine autorisé demande toujours l'accord comme avant ;
 * vers un autre domaine, elle est refusée sans rien demander.
 *
 * Appliqué par la politique de Clark (lecture de la commande), pas par le système : seuls les programmes
 * réseau connus sont analysés (git, gh, curl, wget, npm, pip, ssh…), avec leurs adresses écrites en clair.
 * Un script (node -e, python -c) ou une adresse dans une variable n'est pas analysé : il reste soumis à l'accord.
 */
export const DEFAULT_NET_DOMAINS = [
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "uploads.github.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
];

/** La liste en vigueur : CLARK_NET_DOMAINS (réglable dans Réglages › Sécurité), sinon celle par défaut. « *.exemple.com » couvre les sous-domaines. */
export function allowedDomains(raw = process.env.CLARK_NET_DOMAINS): string[] {
  const list = (raw ?? "")
    .split(/[,\n]+/)
    .map((d) => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter(Boolean);
  return list.length ? [...new Set(list)] : DEFAULT_NET_DOMAINS;
}

const DOMAIN = /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** Valide la liste saisie dans l'interface. null : bonne. */
export function invalidDomains(raw: string): string | null {
  const bad = raw
    .split(/[,\n]+/)
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
    .filter((d) => !DOMAIN.test(d));
  return bad.length ? `Domaine invalide : ${bad.join(", ")} (ex. github.com, *.npmjs.org).` : null;
}

export function hostAllowed(host: string, domains = allowedDomains()): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return domains.some((d) => (d.startsWith("*.") ? h === d.slice(2) || h.endsWith(d.slice(1)) : h === d));
}

/** Découpe une commande en mots, guillemets compris (approximation suffisante pour lire les adresses). */
function words(segment: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const m of segment.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** L'hôte d'une adresse : https://h/…, ssh://u@h/…, git@h:o/r, h:chemin (scp). null : chemin local, pas d'hôte. */
export function hostOf(target: string): string | null {
  const t = target.trim();
  const url = t.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^:/?#]+)/i);
  if (url) return /^file:/i.test(t) ? null : url[1].toLowerCase();
  if (isAbsolute(t) || t.startsWith(".") || t.startsWith("~")) return null;
  // Forme scp : user@hôte:chemin, ou hôte.domaine:chemin (un « main:branche » de git n'est pas un hôte).
  const scp = t.match(/^(?:[^@/\s]+@([a-z0-9.-]+)|([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})):(?!\/\/)/i);
  if (scp) return (scp[1] ?? scp[2]).toLowerCase();
  return null;
}

/** Un mot qui ressemble à une adresse réseau : avec un protocole, ou user@hôte:chemin. */
const looksRemote = (w: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(w) || /^[^@/\s]+@[a-z0-9.-]+:/i.test(w);
const urlsIn = (ws: string[]) => ws.filter(looksRemote).map(hostOf).filter((h): h is string => h !== null);
const flagValue = (ws: string[], names: string[]) => {
  const out: string[] = [];
  ws.forEach((w, i) => {
    for (const n of names) {
      if (w === n && ws[i + 1]) out.push(ws[i + 1]);
      else if (w.startsWith(`${n}=`)) out.push(w.slice(n.length + 1));
    }
  });
  return out;
};

const GIT_REMOTE_SUBS = new Set(["push", "pull", "fetch", "clone", "ls-remote", "submodule", "remote"]);
const CURL_VALUE_FLAGS = new Set(["-o", "-H", "-d", "-X", "-u", "-A", "-e", "-T", "-w", "-F", "-b", "-c", "-x", "--output", "--header", "--data", "--data-raw", "--data-binary", "--user", "--user-agent", "--referer", "--upload-file", "--write-out", "--form", "--cookie", "--cookie-jar", "--proxy", "-O", "--output-dir"]);

export type GitRemoteLookup = (cwd: string, remote: string) => string | null;
/** L'adresse d'un dépôt distant (git remote get-url), lue dans la copie de la tâche. */
export const gitRemoteUrl: GitRemoteLookup = (cwd, remote) => {
  try {
    if (remote === "*") {
      const names = execFileSync("git", ["-C", cwd, "remote"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean);
      return names.map((n) => gitRemoteUrl(cwd, n)).filter(Boolean).join("\n");
    }
    return execFileSync("git", ["-C", cwd, "remote", "get-url", "--push", remote], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
};

/**
 * Les hôtes qu'une commande va joindre, et ce qu'on n'a pas pu résoudre (dépôt distant introuvable).
 * Seuls les programmes réseau connus sont lus.
 */
export function commandHosts(command: string, cwd: string, lookup: GitRemoteLookup = gitRemoteUrl): { hosts: string[]; unresolved: string[] } {
  const hosts: string[] = [];
  const unresolved: string[] = [];
  let dir = cwd;
  for (const raw of command.split(/&&|\|\||;|\||\n/)) {
    let ws = words(raw.trim());
    // Préfixes : VAR=… , env, sudo, command, exec, time, nohup.
    const envHost = ws.find((w) => /^GH_HOST=/.test(w))?.slice(8);
    while (ws.length && (/^\w+=/.test(ws[0]) || ["env", "sudo", "command", "exec", "time", "nohup"].includes(ws[0]))) ws = ws.slice(1);
    if (!ws.length) continue;
    const prog = basename(ws[0]);
    const args = ws.slice(1);
    if (prog === "cd") {
      if (args[0]) dir = resolve(dir, args[0].replace(/^~(?=\/|$)/, process.env.HOME ?? "~"));
      continue;
    }
    switch (prog) {
      case "git": {
        let gitDir = dir;
        let i = 0;
        while (i < args.length && args[i].startsWith("-")) {
          if (args[i] === "-C" && args[i + 1]) gitDir = resolve(dir, args[++i]);
          else if (args[i] === "-c") i++;
          i++;
        }
        const sub = args[i];
        if (!GIT_REMOTE_SUBS.has(sub)) break;
        const pos = args.slice(i + 1).filter((w) => !w.startsWith("-"));
        const all = args.slice(i + 1).some((w) => /^--(all|multiple)$/.test(w));
        const remoteHost = (target: string) => {
          if (looksRemote(target) || hostOf(target) !== null) {
            const h = hostOf(target);
            if (h) hosts.push(h);
            return;
          }
          if (isAbsolute(target) || target.startsWith(".")) return; // dépôt local : pas de réseau
          const url = lookup(gitDir, target);
          // Pas de dépôt distant de ce nom : git le prend pour un chemin local (pas de réseau), sauf une forme
          // « alias:chemin » (hôte SSH sans point), qu'on ne peut pas vérifier.
          if (url === null) {
            if (target.includes(":")) unresolved.push(`git ${sub} ${target}`);
          } else {
            const h = hostOf(url);
            if (h) hosts.push(h);
          }
        };
        if (sub === "clone") {
          if (pos[0]) remoteHost(pos[0]);
        } else if (sub === "remote") {
          if ((pos[0] === "add" || pos[0] === "set-url") && pos.at(-1)) {
            const h = hostOf(pos.at(-1)!);
            if (h) hosts.push(h);
          }
        } else if (sub === "submodule") {
          if (pos[0] === "add" && pos[1]) remoteHost(pos[1]);
        } else if (all) {
          // Tous les dépôts distants : chacun est vérifié.
          for (const url of (lookup(gitDir, "*") ?? "").split("\n").filter(Boolean)) {
            const h = hostOf(url);
            if (h) hosts.push(h);
          }
        } else remoteHost(pos[0] ?? "origin");
        break;
      }
      case "gh": {
        const named = flagValue(args, ["--hostname"]);
        const repo = flagValue(args, ["-R", "--repo"]).filter((r) => r.split("/").length === 3).map((r) => r.split("/")[0]);
        hosts.push(...urlsIn(args), ...named, ...repo);
        if (!named.length && !repo.length) hosts.push(envHost?.toLowerCase() || "github.com");
        break;
      }
      case "curl":
      case "wget":
      case "http":
      case "https":
      case "xh": {
        for (let k = 0; k < args.length; k++) {
          const w = args[k];
          if (CURL_VALUE_FLAGS.has(w)) {
            k++;
            continue;
          }
          if (w.startsWith("-")) continue;
          const h = hostOf(looksRemote(w) ? w : `https://${w}`);
          if (h && /[.:]/.test(w)) hosts.push(h);
        }
        break;
      }
      case "npm":
      case "npx":
      case "pnpm":
      case "yarn":
      case "bun": {
        const registries = flagValue(args, ["--registry"]).map(hostOf).filter((h): h is string => h !== null);
        hosts.push(...urlsIn(args), ...registries);
        break;
      }
      case "pip":
      case "pip3":
      case "uv":
      case "poetry":
      case "pipx": {
        hosts.push(...urlsIn(args), ...flagValue(args, ["-i", "--index-url", "--extra-index-url", "--index"]).map(hostOf).filter((h): h is string => h !== null));
        break;
      }
      case "ssh":
      case "sftp":
      case "telnet":
      case "nc":
      case "ncat": {
        const target = args.find((w, k) => !w.startsWith("-") && !(k > 0 && /^-[bcDEeFIiJLlmOoPpQRSWw]$/.test(args[k - 1])));
        if (target) hosts.push(target.replace(/^[^@]*@/, "").replace(/:.*$/, "").toLowerCase());
        break;
      }
      case "scp":
      case "rsync": {
        hosts.push(...args.filter((w) => !w.startsWith("-")).map(hostOf).filter((h): h is string => h !== null));
        break;
      }
    }
  }
  return { hosts: [...new Set(hosts)], unresolved };
}

/** Le refus à donner à l'agent pour cette commande, ou null si elle ne joint que des domaines autorisés. */
export function networkRefusal(command: string, cwd: string, lookup: GitRemoteLookup = gitRemoteUrl, domains = allowedDomains()): string | null {
  const { hosts, unresolved } = commandHosts(command, cwd, lookup);
  const outside = hosts.filter((h) => !hostAllowed(h, domains) && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(h));
  if (outside.length)
    return `Refusé : ${outside.join(", ")} n'${outside.length > 1 ? "sont" : "est"} pas dans les domaines autorisés pour le réseau (${domains.join(", ")}). Ne contourne pas ce blocage ; si ce domaine est nécessaire, demande à l'utilisateur de l'ajouter (Réglages › Sécurité › Domaines réseau).`;
  if (unresolved.length) return `Refusé : je ne sais pas vers où va « ${unresolved.join(", ")} » (dépôt distant introuvable), donc je ne peux pas vérifier le domaine. Donne l'adresse ou le nom d'un dépôt distant existant.`;
  return null;
}
