import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { expandHome, projectsDir } from "../src/core/projects-dir.ts";
import { SETTINGS, validate } from "../src/core/settings.ts";

afterEach(() => {
  delete process.env.CLARK_PROJECTS_DIR;
});

test("dossier des projets : le réglage s'il existe, sinon ~/Developer s'il existe, sinon le dossier personnel", () => {
  const dir = mkdtempSync(join(tmpdir(), "clark-projets-"));
  process.env.CLARK_PROJECTS_DIR = dir;
  assert.equal(projectsDir(), dir);
  process.env.CLARK_PROJECTS_DIR = join(dir, "absent");
  const fallback = projectsDir();
  assert.ok(fallback === join(homedir(), "Developer") || fallback === homedir(), "un dossier absent ne casse rien");
  assert.equal(expandHome("~/Projets"), join(homedir(), "Projets"));
});

test("réglages : dossier des projets (chemin complet ou ~) et missions d'équipe en parallèle (2 par défaut)", () => {
  const dir = SETTINGS.find((x) => x.key === "projectsDir")!;
  assert.equal(dir.env, "CLARK_PROJECTS_DIR");
  for (const ok of ["", "/Users/toi/Projets", "~/Projets"]) assert.equal(validate(dir, ok), null, ok);
  assert.notEqual(validate(dir, "Projets"), null);
  const team = SETTINGS.find((x) => x.key === "teamParallel")!;
  assert.deepEqual([team.env, team.fallback, team.min, team.max], ["CLARK_TEAM_PARALLEL", "2", 1, 6]);
});
