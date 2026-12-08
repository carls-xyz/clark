import assert from "node:assert/strict";
import { test } from "node:test";
import { REMOTE_MAX_TRIES, REMOTE_RETRY_MS, remoteDue, remoteSlot } from "../src/core/backup.ts";

// Heure de Paris en hiver : UTC + 1.
const paris = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+01:00`);
const none = { slot: "", count: 0, last: 0 };

test("sauvegarde distante : rattrapée au réveil après 3 h 30, une fois réussie elle attend le créneau suivant", () => {
  assert.equal(remoteSlot(paris("2026-12-08", "03:10")), "2026-12-07", "avant 3 h 30 : le créneau d'hier");
  assert.equal(remoteSlot(paris("2026-12-08", "09:00")), "2026-12-08");

  // Le Mac dormait à 3 h 30, se réveille à 9 h : la sauvegarde d'hier (3 h 31) ne compte pas pour aujourd'hui.
  const yesterday = paris("2026-12-07", "03:31").toISOString();
  assert.equal(remoteDue(paris("2026-12-08", "09:00"), yesterday, none), true);
  // Faite à 9 h 02 : plus rien jusqu'au prochain créneau, même tard le soir.
  const today = paris("2026-12-08", "09:02").toISOString();
  assert.equal(remoteDue(paris("2026-12-08", "23:50"), today, none), false);
  assert.equal(remoteDue(paris("2026-12-09", "03:20"), today, none), false, "avant 3 h 30 le lendemain : le créneau d'hier est fait");
  assert.equal(remoteDue(paris("2026-12-09", "03:30"), today, none), true);
});

test("sauvegarde distante : après un échec, nouvel essai au bout de 30 min, 4 essais au plus par créneau", () => {
  const now = paris("2026-12-08", "09:00");
  const tried = { slot: "2026-12-08", count: 1, last: now.getTime() };
  assert.equal(remoteDue(new Date(now.getTime() + 10 * 60_000), null, tried), false, "coupée il y a 10 min : on attend");
  assert.equal(remoteDue(new Date(now.getTime() + REMOTE_RETRY_MS), null, tried), true);
  assert.equal(remoteDue(new Date(now.getTime() + 5 * REMOTE_RETRY_MS), null, { ...tried, count: REMOTE_MAX_TRIES }), false, "4 essais : on arrête jusqu'au créneau suivant");
  assert.equal(remoteDue(paris("2026-12-09", "03:40"), null, { ...tried, count: REMOTE_MAX_TRIES }), true, "nouveau créneau : les essais repartent");
});

test("sauvegarde distante : créneau à 3 h 30 heure de Paris, aussi en été", () => {
  const summer = (hhmm: string) => new Date(`2026-07-10T${hhmm}:00+02:00`);
  assert.equal(remoteDue(summer("03:25"), new Date("2026-07-09T03:40:00+02:00").toISOString(), none), false, "faite hier à 3 h 40 : rien avant 3 h 30");
  assert.equal(remoteDue(summer("03:30"), null, none), true);
});
