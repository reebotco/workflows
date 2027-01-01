#!/usr/bin/env node
// Branch and title policy of a two-branch git flow. Dependency free (Node 24).
// Tests: branch-policy.test.mjs (node --test).

import { pathToFileURL } from "node:url";

export const DEFAULT_WORK_PREFIXES = [
  "feat/", "fix/", "chore/", "docs/", "test/", "refactor/", "ci/", "perf/", "build/", "style/", "revert/",
];
// Bots that open pull requests with their own branch names.
export const BOT_PREFIXES = ["changeset-release/", "dependabot/", "renovate/"];
export const HOTFIX_PREFIX = "hotfix/";
export const TITLE_PATTERN =
  /^(feat|fix|chore|docs|test|refactor|ci|perf|build|style|revert|release)(\([^)]+\))?!?: \S.*$/;

/** Splits a comma or newline separated input. */
export function parseList(value = "") {
  return value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Returns the list of problems (empty when the pull request is allowed).
 * Production only takes the development branch and hotfixes. The development branch
 * and the extra integration branches take work branches, bots and each other.
 * Other base branches are not policed.
 */
export function checkBranchPolicy({
  base,
  head,
  title = "",
  checkTitle = true,
  developmentBranch = "develop",
  productionBranch = "main",
  integrationBranches = [],
  prefixes = DEFAULT_WORK_PREFIXES,
}) {
  const errors = [];
  const integration = [developmentBranch, ...integrationBranches];
  const toProduction = base === productionBranch;
  const toIntegration = !toProduction && integration.includes(base);
  if (toProduction) {
    if (head !== developmentBranch && !head.startsWith(HOTFIX_PREFIX)) {
      errors.push(
        `Pull requests into ${productionBranch} must come from ${developmentBranch} (release) ` +
          `or ${HOTFIX_PREFIX}* branches, not "${head}".`,
      );
    }
  } else if (toIntegration) {
    const branches = [productionBranch, ...integration];
    const allowed = [...prefixes, ...BOT_PREFIXES];
    if (!branches.includes(head) && !allowed.some((prefix) => head.startsWith(prefix))) {
      errors.push(
        `Pull requests into ${base} must come from a branch starting with ${prefixes.join(", ")} ` +
          `(or ${branches.filter((branch) => branch !== base).join(", ")}, or a bot branch). "${head}" is not allowed.`,
      );
    }
  }
  if (checkTitle && (toProduction || toIntegration) && !TITLE_PATTERN.test(title)) {
    errors.push(
      `The pull request title must follow Conventional Commits, for example "feat(scope): add thing". ` +
        `It becomes the squash commit message. Got: "${title}".`,
    );
  }
  return errors;
}

/** Keeps untrusted text from starting another workflow command. */
export function escapeCommand(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function main() {
  const env = process.env;
  const base = env.BASE_REF ?? "";
  const head = env.HEAD_REF ?? "";
  const prefixes = parseList(env.BRANCH_PREFIXES);
  const errors = checkBranchPolicy({
    base,
    head,
    title: env.PR_TITLE ?? "",
    checkTitle: env.CHECK_TITLE !== "false",
    developmentBranch: env.DEVELOPMENT_BRANCH || "develop",
    productionBranch: env.PRODUCTION_BRANCH || "main",
    integrationBranches: parseList(env.INTEGRATION_BRANCHES),
    prefixes: prefixes.length > 0 ? prefixes : DEFAULT_WORK_PREFIXES,
  });
  if (errors.length === 0) {
    console.log(`Branch policy ok: ${head} -> ${base}`);
    return;
  }
  for (const error of errors) console.log(`::error::${escapeCommand(error)}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
