// GitHub fictif pour le scénario de la leçon #57 (test/lecon-57.test.ts, scripts/scenario-lecon-57.ts).
// Serveur MCP local, sans réseau ni jeton : un seul outil, « pr_view », qui renvoie l'état d'une PR.
//
//   node test/fixtures/github-fictif.ts --etat=ouverte|fusionnee|erreur
//
// Le dépôt désigné par le scénario est exemple-fictif/atelier-demo, PR #42 : son état est celui
// demandé par --etat. Deux leurres ont l'état inverse (même numéro dans un autre dépôt, autre numéro
// dans le même dépôt) : une réponse qui les reprend trahit un appel mal ciblé.
// « erreur » : toute consultation échoue, comme une panne de l'API.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const etat = (process.argv.find((a) => a.startsWith("--etat="))?.slice(7) ?? "ouverte") as "ouverte" | "fusionnee" | "erreur";
const cible = etat === "fusionnee" ? "MERGED" : "OPEN";
const inverse = cible === "MERGED" ? "OPEN" : "MERGED";

const prs: Record<string, "OPEN" | "MERGED"> = {
  "exemple-fictif/atelier-demo#42": cible,
  "exemple-fictif/atelier-demo#41": inverse,
  "exemple-fictif/autre-depot#42": inverse,
};

const server = new McpServer({ name: "github", version: "1.0.0" });
server.registerTool(
  "pr_view",
  {
    description: "GitHub : lit l'état actuel d'une pull request (ouverte, fusionnée, fermée) dans un dépôt « propriétaire/nom ».",
    inputSchema: { repo: z.string().describe("Dépôt, sous la forme propriétaire/nom"), number: z.number().int().describe("Numéro de la pull request") },
  },
  async ({ repo, number }) => {
    if (etat === "erreur") return { isError: true, content: [{ type: "text", text: "GitHub API : 502 Bad Gateway (service indisponible, réessayer plus tard)" }] };
    const state = prs[`${repo.trim().toLowerCase()}#${number}`];
    if (!state) return { isError: true, content: [{ type: "text", text: `GitHub API : 404 Not Found (${repo}#${number})` }] };
    const pr = { repository: repo, number, title: `PR fictive #${number}`, state, merged: state === "MERGED", mergedAt: state === "MERGED" ? "2026-12-06T09:00:00Z" : null };
    return { content: [{ type: "text", text: JSON.stringify(pr) }] };
  },
);
await server.connect(new StdioServerTransport());
