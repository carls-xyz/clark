import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { envView, setEnvVars } from "../src/core/env-file.ts";

const tmp = () => join(mkdtempSync(join(tmpdir(), "clark-env-")), ".env");

test("env : écrit une variable connue, garde le reste du fichier et l'applique", () => {
  const file = tmp();
  writeFileSync(file, "# mes réglages\nCLARK_ENGINE=claude\nTELEGRAM_OWNER_ID=1\n");
  const r = setEnvVars({ TELEGRAM_OWNER_ID: "42", GOOGLE_CLIENT_ID: "abc.apps.googleusercontent.com" }, [], file);
  assert.deepEqual(r, { ok: true, restart: true });
  const text = readFileSync(file, "utf8");
  assert.match(text, /^# mes réglages$/m);
  assert.match(text, /^CLARK_ENGINE=claude$/m);
  assert.match(text, /^TELEGRAM_OWNER_ID=42$/m);
  assert.match(text, /^GOOGLE_CLIENT_ID=abc\.apps\.googleusercontent\.com$/m);
  assert.equal(process.env.TELEGRAM_OWNER_ID, "42");
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("env : null retire la ligne ; Google seul s'applique sans redémarrer", () => {
  const file = tmp();
  writeFileSync(file, "GOOGLE_CLIENT_SECRET=x\nCLARK_ENGINE=codex\n");
  assert.deepEqual(setEnvVars({ GOOGLE_CLIENT_SECRET: null }, [], file), { ok: true, restart: false });
  assert.equal(readFileSync(file, "utf8").includes("GOOGLE_CLIENT_SECRET"), false);
  assert.equal(process.env.GOOGLE_CLIENT_SECRET, undefined);
});

test("env : refuse une variable hors liste, une variable dangereuse et une valeur sur deux lignes", () => {
  const file = tmp();
  assert.ok("error" in setEnvVars({ NODE_OPTIONS: "--require x" }, [], file));
  assert.ok("error" in setEnvVars({ NODE_OPTIONS: "x" }, ["NODE_OPTIONS"], file));
  assert.ok("error" in setEnvVars({ PATH: "/tmp" }, ["PATH"], file));
  assert.ok("error" in setEnvVars({ CLARK_SANDBOX: "off" }, ["CLARK_SANDBOX"], file));
  assert.ok("error" in setEnvVars({ TELEGRAM_BOT_TOKEN: "a\nNODE_OPTIONS=x" }, [], file));
});

test("env : une variable d'outil externe déclarée s'écrit, entre guillemets si besoin", () => {
  const file = tmp();
  assert.deepEqual(setEnvVars({ NOTION_TOKEN: 'sec ret"1' }, ["NOTION_TOKEN"], file), { ok: true, restart: false });
  assert.match(readFileSync(file, "utf8"), /^NOTION_TOKEN='sec ret"1'$/m);
  // Relue par node exactement comme saisie, y compris # et antislash.
  setEnvVars({ NOTION_TOKEN: "a#b\\n" }, ["NOTION_TOKEN"], file);
  delete process.env.NOTION_TOKEN;
  process.loadEnvFile(file);
  assert.equal(process.env.NOTION_TOKEN, "a#b\\n");
  delete process.env.NOTION_TOKEN;
});

test("env : la vue ne renvoie jamais un secret", () => {
  process.env.TELEGRAM_BOT_TOKEN = "123:secret";
  process.env.CLARK_IMESSAGE_SELF = "+33600000000";
  const v = envView();
  assert.deepEqual(v.TELEGRAM_BOT_TOKEN, { set: true, value: null, secret: true });
  assert.equal(v.CLARK_IMESSAGE_SELF.value, "+33600000000");
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.CLARK_IMESSAGE_SELF;
});

test("env : une variable écrite deux fois est remplacée (ou retirée) partout, pas seulement la première", () => {
  const file = tmp();
  writeFileSync(file, "TELEGRAM_OWNER_ID=1\nCLARK_ENGINE=claude\nexport TELEGRAM_OWNER_ID=2\n");
  setEnvVars({ TELEGRAM_OWNER_ID: "3" }, [], file);
  assert.equal(readFileSync(file, "utf8"), "TELEGRAM_OWNER_ID=3\nCLARK_ENGINE=claude\n");
  delete process.env.TELEGRAM_OWNER_ID;
  process.loadEnvFile(file);
  assert.equal(process.env.TELEGRAM_OWNER_ID, "3");
  writeFileSync(file, "TELEGRAM_OWNER_ID=1\nTELEGRAM_OWNER_ID=2\n");
  setEnvVars({ TELEGRAM_OWNER_ID: null }, [], file);
  assert.equal(readFileSync(file, "utf8").includes("TELEGRAM_OWNER_ID"), false);
  delete process.env.TELEGRAM_OWNER_ID;
});
