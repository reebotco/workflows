import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkBranchPolicy, parseList } from "./branch-policy.mjs";

const check = (base, head, title = "feat: x", options = {}) =>
  checkBranchPolicy({ base, head, title, ...options });
const ok = (...args) => assert.deepEqual(check(...args), []);
const bad = (...args) => assert.ok(check(...args).length > 0);

describe("pull requests into production", () => {
  test("allow the development branch and hotfixes", () => {
    ok("main", "develop", "release: v1.0.0");
    ok("main", "hotfix/login-crash", "fix: login crash");
  });
  test("reject everything else", () => {
    bad("main", "feat/x");
    bad("main", "fix/x");
    bad("main", "release/1.0");
  });
});

describe("pull requests into development", () => {
  test("allow work branches, back-merge and bot branches", () => {
    for (const prefix of ["feat", "fix", "chore", "docs", "test", "refactor", "ci", "perf"]) {
      ok("develop", `${prefix}/thing`);
    }
    ok("develop", "main", "chore: back-merge main into develop");
    ok("develop", "changeset-release/develop", "chore: version packages");
    ok("develop", "dependabot/github_actions/x", "chore(deps): bump x");
  });
  test("reject unknown prefixes and hotfix", () => {
    bad("develop", "wip/thing");
    bad("develop", "my-branch");
    bad("develop", "hotfix/x");
    bad("develop", "feature/x");
  });
});

describe("configuration", () => {
  const branches = { developmentBranch: "next", productionBranch: "stable" };

  test("uses the configured branch names", () => {
    ok("stable", "next", "release: v1.0.0", branches);
    bad("stable", "develop", "release: v1.0.0", branches);
    ok("next", "stable", "chore: back-merge", branches);
    bad("next", "wip/x", "feat: x", branches);
  });

  test("treats extra integration branches like the development branch", () => {
    const options = { integrationBranches: ["integration"] };
    ok("integration", "feat/a", "feat: x", options);
    ok("integration", "develop", "chore: sync", options);
    ok("integration", "main", "chore: sync", options);
    ok("develop", "integration", "feat: x", options);
    bad("integration", "wip/a", "feat: x", options);
    bad("main", "integration", "release: v1.0.0", options);
  });

  test("replaces the allowed prefixes", () => {
    const options = { prefixes: ["feature/"] };
    ok("develop", "feature/a", "feat: x", options);
    bad("develop", "feat/a", "feat: x", options);
  });

  test("splits comma and newline separated lists", () => {
    assert.deepEqual(parseList(" a, b\nc ,,"), ["a", "b", "c"]);
    assert.deepEqual(parseList(""), []);
  });
});

describe("title", () => {
  test("accepts Conventional Commits", () => {
    ok("develop", "feat/a", "feat(ui)!: break it");
    ok("develop", "fix/a", "fix: crash");
  });
  test("rejects other titles and can be disabled", () => {
    bad("develop", "feat/a", "Add a thing");
    bad("develop", "feat/a", "feat:nospace");
    ok("develop", "feat/a", "Add a thing", { checkTitle: false });
  });
  test("does not police other base branches", () => {
    ok("some-other", "anything", "whatever");
  });
});

describe("command", () => {
  const script = fileURLToPath(new URL("./branch-policy.mjs", import.meta.url));
  const run = (env) =>
    spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });

  test("reads the environment and fails with an error annotation", () => {
    const passed = run({ BASE_REF: "develop", HEAD_REF: "feat/a", PR_TITLE: "feat: a" });
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /Branch policy ok/);
    const failed = run({ BASE_REF: "main", HEAD_REF: "feat/a", PR_TITLE: "feat: a\n::warning::x" });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /^::error::/);
    assert.doesNotMatch(failed.stdout, /^::warning::/m);
  });
});
