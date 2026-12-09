import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { buildSystemPrompt } from "../src/core/prompt.ts";
import { SETTINGS, validate } from "../src/core/settings.ts";
import { systemTimeZone, tzLabel, userTimeZone, validTimeZone } from "../src/core/timezone.ts";
import { Store } from "../src/memory/store.ts";
import { localToUtc, memoryTools } from "../src/memory/tools.ts";
import { dueSlot, localParts, type Automation } from "../src/scheduler/automations.ts";

afterEach(() => {
  delete process.env.CLARK_TZ;
});

const NOON_UTC = new Date("2026-07-01T12:00:00Z");

test("fuseau : sans réglage, celui du système ; un réglage valide le remplace tout de suite, un réglage faux est ignoré", () => {
  assert.equal(userTimeZone(), systemTimeZone());
  process.env.CLARK_TZ = "America/New_York";
  assert.equal(userTimeZone(), "America/New_York");
  process.env.CLARK_TZ = "Mars/Olympus";
  assert.equal(userTimeZone(), systemTimeZone(), "un fuseau inconnu ne casse rien");
  assert.equal(validTimeZone("Asia/Tokyo"), true);
  assert.equal(validTimeZone(""), false);
});

test("fuseau : les heures murales, et leur conversion, suivent le fuseau réglé", () => {
  process.env.CLARK_TZ = "Europe/Paris";
  assert.deepEqual(localParts(NOON_UTC), { date: "2026-07-01", hour: 14, minute: 0, weekday: 3 });
  assert.equal(localToUtc("2026-07-01T09:00")?.toISOString(), "2026-07-01T07:00:00.000Z");
  process.env.CLARK_TZ = "America/New_York";
  assert.deepEqual(localParts(NOON_UTC), { date: "2026-07-01", hour: 8, minute: 0, weekday: 3 });
  assert.equal(localToUtc("2026-07-01T09:00")?.toISOString(), "2026-07-01T13:00:00.000Z");
  process.env.CLARK_TZ = "Asia/Tokyo";
  assert.equal(localParts(new Date("2026-07-01T20:00:00Z")).date, "2026-07-02", "le jour aussi");
});

test("fuseau : une routine de 9 h part à 9 h dans le fuseau réglé", () => {
  process.env.CLARK_TZ = "America/New_York";
  const a = { id: 1, enabled: true, frequency: "daily", time: "09:00", weekday: null, last_slot: null } as unknown as Automation;
  assert.equal(dueSlot(a, new Date("2026-07-01T13:05:00Z")), "2026-07-01T09:00", "9 h 05 à New York");
  assert.equal(dueSlot(a, new Date("2026-07-01T07:05:00Z")), null, "9 h 05 à Paris, mais 3 h 05 à New York");
});

test("fuseau : les consignes et les outils disent l'heure de quel endroit", () => {
  process.env.CLARK_TZ = "America/New_York";
  assert.equal(tzLabel(), "heure de New York");
  assert.match(buildSystemPrompt(new Store(":memory:"), "/nope"), /## Maintenant\n\n.*\(heure de New York\)\.$/);
  const tools = memoryTools(new Store(":memory:"), { taskId: () => 1, writeRefusal: () => null });
  assert.match(tools.create_event.description, /heure de New York/);
  assert.equal(tzLabel("Etc/UTC"), "heure UTC");
});

test("réglage « Fuseau horaire » : un fuseau connu, ou vide pour celui du Mac", () => {
  const d = SETTINGS.find((x) => x.key === "timeZone")!;
  assert.equal(d.env, "CLARK_TZ");
  for (const ok of ["", "Europe/Paris", "America/New_York", "UTC"]) assert.equal(validate(d, ok), null, ok);
  for (const bad of ["Paris", "Europe/Nulle-part", "<b>"]) assert.notEqual(validate(d, bad), null, bad);
});
