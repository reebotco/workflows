// The action is pure YAML: these tests run its shell step and check the wiring.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const action = readFileSync(new URL("./action.yml", import.meta.url), "utf8");
const warning = action.slice(action.indexOf("- name: Warn about the fallback"));
const script = warning.slice(warning.indexOf("run: |") + "run: |".length);

describe("bot-token", () => {
  test("the fallback step warns with a workflow annotation naming both secrets", () => {
    const output = execFileSync("bash", ["-c", script], { encoding: "utf8" });
    assert.match(output, /^::warning title=GitHub App not configured::/);
    assert.match(output, /APP_ID or APP_PRIVATE_KEY/);
  });

  test("creates the App token only with both credentials and warns otherwise", () => {
    assert.match(action, /if: \$\{\{ inputs\.app-id != '' && inputs\.private-key != '' \}\}/);
    assert.match(warning, /if: \$\{\{ inputs\.app-id == '' \|\| inputs\.private-key == '' \}\}/);
  });

  test("falls back to the given token", () => {
    assert.match(action, /value: \$\{\{ steps\.app\.outputs\.token \|\| inputs\.fallback-token \}\}/);
  });
});
