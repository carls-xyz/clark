import { test } from "node:test";
import assert from "node:assert/strict";
import { runShutdown } from "../src/core/shutdown.ts";

test("arrêt : une étape bloquée est nommée, la suite se fait, et le processus sort", async () => {
  const done: string[] = [];
  const logs: string[] = [];
  let exited: number | null = null;
  await runShutdown(
    [
      ["avant", () => void done.push("avant")],
      ["interface web", () => new Promise(() => {})],
      ["en échec", () => { throw new Error("cassé"); }],
      ["base", () => void done.push("base")],
    ],
    { code: 75, stepMs: 30, totalMs: 1_000, exit: (c) => (exited = c), log: (l) => logs.push(l) },
  );
  assert.deepEqual(done, ["avant", "base"]);
  assert.equal(exited, 75);
  assert.ok(logs.some((l) => /« interface web » ne répond pas/.test(l)));
  assert.ok(logs.some((l) => /« en échec » a échoué : cassé/.test(l)));
});

test("arrêt : au-delà du délai total, sortie forcée même si les étapes traînent", async () => {
  let exited: number | null = null;
  const logs: string[] = [];
  void runShutdown([["lente", () => new Promise(() => {})]], { code: 0, stepMs: 10_000, totalMs: 40, exit: (c) => (exited = c), log: (l) => logs.push(l) });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(exited, 0);
  assert.ok(logs.some((l) => /sortie forcée/.test(l)));
});
