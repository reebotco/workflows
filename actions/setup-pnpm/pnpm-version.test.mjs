import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { pnpmVersion } from "./pnpm-version.mjs";

describe("pnpmVersion", () => {
  test("reads packageManager without its integrity hash", () => {
    assert.equal(pnpmVersion({ packageManager: "pnpm@10.33.0" }), "10.33.0");
    assert.equal(pnpmVersion({ packageManager: "pnpm@10.1.0+sha512.abc" }), "10.1.0");
  });

  test("falls back to engines.pnpm", () => {
    assert.equal(pnpmVersion({ engines: { pnpm: ">=10" } }), ">=10");
  });

  test("the forced version wins", () => {
    assert.equal(pnpmVersion({ packageManager: "pnpm@9.0.0" }, "10.2.0"), "10.2.0");
  });

  test("rejects a missing, foreign or unsafe version", () => {
    assert.throws(() => pnpmVersion({}), /No pnpm version/);
    assert.throws(() => pnpmVersion({ packageManager: "yarn@4.0.0" }), /use pnpm/);
    assert.throws(() => pnpmVersion({}, "https://example.test/x.tgz"), /Invalid pnpm version/);
  });
});
