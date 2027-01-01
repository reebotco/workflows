#!/usr/bin/env node
// Computes the next release version and the changelog from Conventional Commits.
// Dependency free (Node 24). Used by release-pr.yml and release.yml through
// actions/next-version/action.yml. Tests: next-version.test.mjs (node --test).

import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

export const SEMVER_TAG = /^v(\d+)\.(\d+)\.(\d+)$/;
const CONVENTIONAL = /^(\w+)(?:\(([^)]*)\))?(!)?:\s+(.+)$/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;
const PR_SUFFIX = /\s*\(#(\d+)\)\s*$/;
const IGNORED = /^release(\([^)]*\))?!?:/;
const DEFAULT_INITIAL_VERSION = "0.1.0";
// GitHub rejects pull request and release bodies over 65,536 characters.
export const MAX_NOTES_LENGTH = 60_000;

/** Commit and pull request titles must not notify the people they mention. */
function quiet(text) {
  return text.replaceAll("@", "@\u200b");
}

/** Cuts long Markdown at a line boundary and says so. */
export function truncate(text, limit = MAX_NOTES_LENGTH) {
  if (text.length <= limit) return text;
  const footer = "\n\n_Truncated: see the full comparison on GitHub._\n";
  const cut = text.slice(0, limit - footer.length);
  const end = cut.lastIndexOf("\n");
  return `${end > 0 ? cut.slice(0, end) : cut}${footer}`;
}

/** Parses "v1.2.3" into numbers, or returns null when it is not a plain semver tag. */
export function parseTag(tag) {
  const match = SEMVER_TAG.exec(tag);
  return match ? { major: +match[1], minor: +match[2], patch: +match[3] } : null;
}

/** Highest plain semver tag of a list, or null. */
export function latestTag(tags) {
  const parsed = tags
    .map((tag) => ({ tag, v: parseTag(tag.trim()) }))
    .filter((entry) => entry.v !== null);
  parsed.sort(
    (a, b) => a.v.major - b.v.major || a.v.minor - b.v.minor || a.v.patch - b.v.patch,
  );
  return parsed.length > 0 ? parsed[parsed.length - 1].tag.trim() : null;
}

/** Turns a raw commit ({ subject, body }) into a structured one. */
export function parseCommit({ subject, body = "" }) {
  const prMatch = PR_SUFFIX.exec(subject);
  const prNumber = prMatch ? Number(prMatch[1]) : null;
  const cleanSubject = prMatch ? subject.replace(PR_SUFFIX, "") : subject;
  const match = CONVENTIONAL.exec(cleanSubject);
  const breakingFooter = BREAKING_FOOTER.test(body);
  if (!match) {
    return {
      conventional: false,
      type: null,
      scope: null,
      description: cleanSubject,
      breaking: breakingFooter,
      prNumber,
      ignored: false,
    };
  }
  return {
    conventional: true,
    type: match[1].toLowerCase(),
    scope: match[2] || null,
    description: match[4],
    breaking: match[3] === "!" || breakingFooter,
    prNumber,
    ignored: IGNORED.test(cleanSubject),
  };
}

/**
 * Next version from the previous tag and the parsed commits.
 * No previous tag: the initial version (0.1.0 unless set). While major is 0, breaking changes bump minor.
 * No commits: nothing to release (bump "none", version unchanged).
 */
export function nextVersion(previousTag, commits, initialVersion = DEFAULT_INITIAL_VERSION) {
  const relevant = commits.filter((commit) => !commit.ignored);
  const previous = previousTag ? parseTag(previousTag) : null;
  if (!previous) {
    if (!parseTag(`v${initialVersion}`)) {
      throw new Error(`Invalid initial version "${initialVersion}". Use X.Y.Z.`);
    }
    return { bump: "initial", version: initialVersion, tag: `v${initialVersion}` };
  }
  if (relevant.length === 0) {
    const version = `${previous.major}.${previous.minor}.${previous.patch}`;
    return { bump: "none", version, tag: `v${version}` };
  }
  const breaking = relevant.some((commit) => commit.breaking);
  const feature = relevant.some((commit) => commit.type === "feat");
  let { major, minor, patch } = previous;
  let bump;
  if (breaking && major > 0) {
    bump = "major";
    major += 1;
    minor = 0;
    patch = 0;
  } else if (breaking || feature) {
    bump = "minor";
    minor += 1;
    patch = 0;
  } else {
    bump = "patch";
    patch += 1;
  }
  const version = `${major}.${minor}.${patch}`;
  return { bump, version, tag: `v${version}` };
}

function line(commit, repoUrl) {
  const scope = commit.scope ? `**${commit.scope}:** ` : "";
  const breaking = commit.breaking ? "**BREAKING** " : "";
  const link =
    commit.prNumber !== null
      ? ` ([#${commit.prNumber}](${repoUrl}/pull/${commit.prNumber}))`
      : "";
  return `- ${breaking}${quiet(scope)}${quiet(commit.description)}${link}`;
}

/** Markdown changelog grouped by Features, Fixes and Other. */
export function renderNotes({ commits, repoUrl, previousTag, compareHead }) {
  const relevant = commits.filter((commit) => !commit.ignored);
  const groups = [
    ["Features", relevant.filter((c) => c.type === "feat")],
    ["Fixes", relevant.filter((c) => c.type === "fix")],
    ["Other", relevant.filter((c) => c.type !== "feat" && c.type !== "fix")],
  ];
  const out = [];
  out.push(previousTag ? `Changes since ${previousTag}.` : "First release.", "");
  for (const [title, items] of groups) {
    if (items.length === 0) continue;
    out.push(`### ${title}`, "", ...items.map((commit) => line(commit, repoUrl)), "");
  }
  if (relevant.length === 0) out.push("No changes.", "");
  if (previousTag && compareHead) {
    out.push(
      `**Full changelog:** [${previousTag}...${compareHead}](${repoUrl}/compare/${previousTag}...${compareHead})`,
      "",
    );
  }
  return out.join("\n");
}

function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Short reason for the bump, for example "minor: 2 features". */
export function bumpReason(bump, commits) {
  const relevant = commits.filter((commit) => !commit.ignored);
  const breaking = relevant.filter((commit) => commit.breaking).length;
  const features = relevant.filter((commit) => commit.type === "feat").length;
  if (bump === "initial") return "initial: first release";
  if (bump === "none") return "none: no releasable commits";
  if (bump === "major") return `major: ${plural(breaking, "breaking change")}`;
  if (bump === "minor") {
    const parts = [];
    if (breaking > 0) parts.push(`${plural(breaking, "breaking change")} (major is 0)`);
    if (features > 0) parts.push(plural(features, "feature"));
    return `minor: ${parts.join(", ")}`;
  }
  return "patch: no features or breaking changes";
}

/** Totals of `git diff --numstat` output (binary files count as changed, without lines). */
export function parseNumstat(output) {
  const stats = { files: 0, insertions: 0, deletions: 0 };
  for (const row of output.split("\n")) {
    if (row.trim() === "") continue;
    const [added, removed] = row.split("\t");
    stats.files += 1;
    stats.insertions += Number(added) || 0;
    stats.deletions += Number(removed) || 0;
  }
  return stats;
}

/** Files changed, insertions and deletions between two refs (three dot: since the merge base). */
export function readDiffStats(base, head, git = defaultGit) {
  try {
    return parseNumstat(git(["diff", "--numstat", `${base}...${head}`]));
  } catch {
    return null;
  }
}

/**
 * Pull requests to list: the ones passed in (from the GitHub API) plus a fallback
 * built from the `(#N)` suffix of commits that the API did not return.
 */
export function collectPullRequests(commits, pullRequests = []) {
  const byNumber = new Map(pullRequests.map((pr) => [pr.number, pr]));
  for (const commit of commits) {
    if (commit.ignored || commit.prNumber === null || byNumber.has(commit.prNumber)) continue;
    byNumber.set(commit.prNumber, {
      number: commit.prNumber,
      title: commit.conventional
        ? `${commit.type}${commit.scope ? `(${commit.scope})` : ""}${commit.breaking ? "!" : ""}: ${commit.description}`
        : commit.description,
      author: null,
      url: null,
    });
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/** "Summary" section: version and reason, counts by type, pull requests, diff stats. */
export function renderSummary({
  heading,
  bump,
  previousTag,
  versioning,
  commits,
  pullRequests = [],
  stats = null,
  repoUrl,
}) {
  const relevant = commits.filter((commit) => !commit.ignored);
  const origin = new URL(repoUrl).origin;
  const out = ["## Summary", ""];
  if (versioning === "none") {
    out.push(`**${heading}.** Versions are managed by the repository (for example with Changesets), so this release has no version bump.`);
  } else {
    const previous = previousTag ? ` (previous release ${previousTag})` : "";
    out.push(`**${heading}**, ${bumpReason(bump, commits)}${previous}.`);
  }
  out.push("");

  const counts = new Map();
  for (const commit of relevant) {
    const key = commit.type ?? "other (not conventional)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (rows.length > 0) {
    out.push("| Type | Commits |", "| --- | ---: |");
    for (const [type, count] of rows) out.push(`| ${type} | ${count} |`);
    const breaking = relevant.filter((commit) => commit.breaking).length;
    if (breaking > 0) out.push(`| breaking | ${breaking} |`);
    out.push(`| **total** | **${relevant.length}** |`, "");
  } else {
    out.push("No releasable commits.", "");
  }

  const prs = collectPullRequests(commits, pullRequests);
  out.push(`**Merged pull requests (${prs.length})**`, "");
  if (prs.length === 0) out.push("None found.");
  for (const pr of prs) {
    const link = `[#${pr.number}](${pr.url ?? `${repoUrl}/pull/${pr.number}`})`;
    const author = pr.author ? `, by [${pr.author}](${origin}/${pr.author})` : "";
    out.push(`- ${link} ${quiet(pr.title)}${author}`);
  }
  out.push("");
  const shasWithPr = new Set(pullRequests.flatMap((pr) => pr.shas ?? []));
  const withoutPr = relevant.filter(
    (commit) => commit.prNumber === null && !shasWithPr.has(commit.sha),
  ).length;
  if (withoutPr > 0) out.push(`${plural(withoutPr, "commit")} without a pull request.`, "");

  if (stats) {
    out.push(
      `**Diff stats:** ${plural(stats.files, "file")} changed, ${plural(stats.insertions, "insertion")}(+), ${plural(stats.deletions, "deletion")}(-).`,
      "",
    );
  }
  return out.join("\n");
}

/** Checklist shown at the end of the release pull request. */
export function renderChecklist({ tag, versioning, developBranch = "develop" }) {
  const out = ["### Before merging", ""];
  out.push(`- [ ] CI is green on \`${developBranch}\`.`);
  out.push("- [ ] The changes were verified before going to production.");
  if (versioning !== "none") out.push(`- [ ] The version in the title (${tag}) is the one you expect.`);
  out.push("- [ ] Merge with a **merge commit** (not squash). Merging releases to production.", "");
  return out.join("\n");
}

function defaultGit(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Reads the non-merge commits of a git range, oldest first. */
export function readCommits(range, git = defaultGit) {
  const output = git(["log", "--no-merges", "--reverse", "--format=%H%x1f%s%x1f%b%x1e", range]);
  return output
    .split("\x1e")
    .map((record) => record.replace(/^\n+/, ""))
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const [sha = "", subject = "", body = ""] = record.split("\x1f");
      return { ...parseCommit({ subject: subject.trim(), body }), sha: sha.trim() };
    });
}

/** Highest semver tag reachable from a ref, or null (also when the ref does not exist). */
export function findPreviousTag(ref, git = defaultGit) {
  try {
    return latestTag(git(["tag", "--merged", ref, "--list", "v*"]).split("\n"));
  } catch {
    return null;
  }
}

/**
 * Computes everything a release needs.
 * head: last commit to include. tagFrom: ref where the previous tag is searched
 * (origin/<production> for the release pull request, HEAD^ for the release itself).
 */
export function computeRelease({
  head,
  tagFrom = head,
  versioning = "semver-tags",
  repoUrl,
  compareHead,
  date,
  pullRequests = [],
  initialVersion = DEFAULT_INITIAL_VERSION,
  developBranch = "develop",
  git = defaultGit,
}) {
  const stats = readDiffStats(tagFrom, head, git);
  if (versioning === "none") {
    const commits = readCommits(`${tagFrom}..${head}`, git);
    const notes = renderNotes({ commits, repoUrl, previousTag: null, compareHead: null });
    return {
      versioning,
      previousTag: "",
      version: "",
      tag: "",
      bump: "none",
      hasCommits: commits.some((commit) => !commit.ignored),
      title: `release: ${date}`,
      checklist: renderChecklist({ tag: "", versioning, developBranch }),
      changelog: truncate(notes),
      commitShas: commits.map((commit) => commit.sha),
      notes: truncate(
        `${renderSummary({
          heading: `Release ${date}`,
          bump: "none",
          previousTag: null,
          versioning,
          commits,
          pullRequests,
          stats,
          repoUrl,
        })}\n## Changes\n\n${notes}`,
      ),
    };
  }
  if (versioning !== "semver-tags") {
    throw new Error(`Unknown versioning "${versioning}". Use semver-tags or none.`);
  }
  const previousTag = findPreviousTag(tagFrom, git);
  const commits = readCommits(previousTag ? `${previousTag}..${head}` : head, git);
  const next = nextVersion(previousTag, commits, initialVersion);
  const notes = renderNotes({
    commits,
    repoUrl,
    previousTag,
    compareHead: compareHead || next.tag,
  });
  return {
    versioning,
    previousTag: previousTag ?? "",
    version: next.version,
    tag: next.tag,
    bump: next.bump,
    hasCommits: commits.some((commit) => !commit.ignored),
    title: `release: ${next.tag}`,
    checklist: renderChecklist({ tag: next.tag, versioning, developBranch }),
    changelog: truncate(notes),
    commitShas: commits.map((commit) => commit.sha),
    notes: truncate(
      `${renderSummary({
        heading: next.tag,
        bump: next.bump,
        previousTag,
        versioning,
        commits,
        pullRequests,
        stats,
        repoUrl,
      })}\n## Changes\n\n${notes}`,
    ),
  };
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) {
    console.log(`${name}=${value}`);
    return;
  }
  // Multiline values need a delimiter that no commit message can guess.
  const delimiter = `EOF_${randomUUID()}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
}

function main() {
  const { values } = parseArgs({
    options: {
      head: { type: "string", default: "HEAD" },
      "tag-from": { type: "string" },
      versioning: { type: "string", default: "semver-tags" },
      "repo-url": { type: "string" },
      "compare-head": { type: "string", default: "" },
      date: { type: "string", default: new Date().toISOString().slice(0, 10) },
      "out-dir": { type: "string" },
      "prs-file": { type: "string", default: "" },
      "shas-only": { type: "boolean", default: false },
      "initial-version": { type: "string", default: DEFAULT_INITIAL_VERSION },
      "develop-branch": { type: "string", default: "develop" },
    },
  });
  if (!values["repo-url"] || !values["out-dir"]) {
    throw new Error("--repo-url and --out-dir are required.");
  }
  const pullRequests = values["prs-file"]
    ? JSON.parse(readFileSync(values["prs-file"], "utf8"))
    : [];
  const result = computeRelease({
    head: values.head,
    tagFrom: values["tag-from"] ?? values.head,
    versioning: values.versioning,
    repoUrl: values["repo-url"].replace(/\/$/, ""),
    compareHead: values["compare-head"],
    date: values.date,
    pullRequests,
    initialVersion: values["initial-version"],
    developBranch: values["develop-branch"],
  });
  mkdirSync(values["out-dir"], { recursive: true });
  writeFileSync(join(values["out-dir"], "commit-shas.txt"), `${result.commitShas.join("\n")}\n`);
  if (values["shas-only"]) {
    console.log(`commit-shas=${result.commitShas.length}`);
    return;
  }
  const notesFile = join(values["out-dir"], "release-notes.md");
  writeFileSync(notesFile, result.notes);
  const checklistFile = join(values["out-dir"], "release-checklist.md");
  writeFileSync(checklistFile, result.checklist);
  setOutput("previous-tag", result.previousTag);
  setOutput("version", result.version);
  setOutput("tag", result.tag);
  setOutput("bump", result.bump);
  setOutput("has-commits", String(result.hasCommits));
  setOutput("title", result.title);
  setOutput("notes-file", notesFile);
  setOutput("checklist-file", checklistFile);
  setOutput("changelog", result.changelog);
  console.log(
    `versioning=${result.versioning} previous=${result.previousTag || "-"} next=${result.tag || "-"} bump=${result.bump} commits=${result.hasCommits}`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
