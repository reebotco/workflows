#!/usr/bin/env node
// Prints the pnpm version to install. Usage: pnpm-version.mjs <package.json> [forced]

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// A version or range, never something npm could read as a URL, path or flag.
const SAFE = /^[0-9A-Za-z.^~<>=|* -]+$/;

/** Forced version, then `packageManager`, then `engines.pnpm`. */
export function pnpmVersion(packageJson, forced = "") {
  let version = forced.trim();
  if (!version) {
    const manager = packageJson.packageManager ?? "";
    if (manager && !manager.startsWith("pnpm@")) {
      throw new Error(`packageManager is "${manager}", but these workflows use pnpm.`);
    }
    // "pnpm@10.1.0+sha512.abc" -> "10.1.0"
    version = manager.slice("pnpm@".length).split("+")[0] || (packageJson.engines?.pnpm ?? "");
  }
  if (!version) {
    throw new Error("No pnpm version: set packageManager in package.json or the pnpm-version input.");
  }
  if (!SAFE.test(version)) throw new Error(`Invalid pnpm version "${version}".`);
  return version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, forced = ""] = process.argv.slice(2);
  try {
    console.log(pnpmVersion(JSON.parse(readFileSync(file, "utf8")), forced));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
