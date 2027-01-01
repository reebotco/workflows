import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  bumpReason,
  collectPullRequests,
  computeRelease,
  latestTag,
  nextVersion,
  parseCommit,
  parseNumstat,
  renderChecklist,
  renderNotes,
  renderSummary,
  truncate,
} from "./next-version.mjs";

const REPO = "https://github.com/acme/example";

const commit = (subject, body = "") => parseCommit({ subject, body });

describe("parseCommit", () => {
  test("parses type, scope, breaking marker and PR number", () => {
    const parsed = commit("feat(api)!: drop v1 (#12)");
    assert.equal(parsed.type, "feat");
    assert.equal(parsed.scope, "api");
    assert.equal(parsed.breaking, true);
    assert.equal(parsed.prNumber, 12);
    assert.equal(parsed.description, "drop v1");
  });

  test("detects BREAKING CHANGE in the body", () => {
    assert.equal(commit("fix: x", "text\n\nBREAKING CHANGE: gone").breaking, true);
    assert.equal(commit("fix: x", "BREAKING-CHANGE: gone").breaking, true);
    assert.equal(commit("fix: x", "mentions BREAKING CHANGE inline").breaking, false);
  });

  test("keeps non conventional subjects as plain commits", () => {
    const parsed = commit("Update readme");
    assert.equal(parsed.conventional, false);
    assert.equal(parsed.type, null);
    assert.equal(parsed.breaking, false);
  });

  test("ignores release commits", () => {
    assert.equal(commit("release: v1.0.0 (#3)").ignored, true);
  });
});

describe("latestTag", () => {
  test("picks the highest semver tag and skips others", () => {
    assert.equal(latestTag(["v0.9.0", "v0.10.0", "v0.2.0", "v1.0.0-rc.1", "foo", ""]), "v0.10.0");
    assert.equal(latestTag(["@acme/config@1.0.0"]), null);
    assert.equal(latestTag([]), null);
  });
});

describe("nextVersion", () => {
  test("no tag gives v0.1.0 whatever the commits are", () => {
    assert.deepEqual(nextVersion(null, [commit("fix: a")]).tag, "v0.1.0");
    assert.deepEqual(nextVersion(null, [commit("feat!: a")]).tag, "v0.1.0");
  });

  test("feat bumps minor", () => {
    assert.equal(nextVersion("v1.2.3", [commit("feat: a"), commit("fix: b")]).tag, "v1.3.0");
  });

  test("fix and other types bump patch", () => {
    assert.equal(nextVersion("v1.2.3", [commit("fix: a")]).tag, "v1.2.4");
    assert.equal(nextVersion("v1.2.3", [commit("docs: a"), commit("chore: b")]).tag, "v1.2.4");
  });

  test("breaking on 1.x bumps major", () => {
    assert.equal(nextVersion("v1.2.3", [commit("feat!: a")]).tag, "v2.0.0");
    assert.equal(nextVersion("v1.2.3", [commit("fix: a", "BREAKING CHANGE: x")]).tag, "v2.0.0");
  });

  test("breaking on 0.x bumps minor", () => {
    assert.equal(nextVersion("v0.4.2", [commit("fix!: a")]).tag, "v0.5.0");
    assert.equal(nextVersion("v0.4.2", [commit("feat: a")]).tag, "v0.5.0");
  });

  test("non conventional commits bump patch", () => {
    assert.equal(nextVersion("v1.2.3", [commit("Update readme")]).tag, "v1.2.4");
  });

  test("no releasable commits keeps the version", () => {
    const result = nextVersion("v1.2.3", [commit("release: v1.2.3")]);
    assert.equal(result.bump, "none");
    assert.equal(result.tag, "v1.2.3");
  });
});

describe("renderNotes", () => {
  test("groups by type, links pull requests and marks breaking changes", () => {
    const notes = renderNotes({
      commits: [
        commit("feat(ui): add picto grid (#5)"),
        commit("fix: crash on empty board (#6)"),
        commit("chore: bump deps"),
        commit("Update readme"),
        commit("refactor!: rename hook (#7)"),
      ],
      repoUrl: REPO,
      previousTag: "v0.1.0",
      compareHead: "develop",
    });
    assert.match(notes, /Changes since v0\.1\.0\./);
    assert.match(notes, /### Features\n\n- \*\*ui:\*\* add picto grid \(\[#5\]\(https:\/\/github\.com\/acme\/example\/pull\/5\)\)/);
    assert.match(notes, /### Fixes\n\n- crash on empty board/);
    assert.match(notes, /### Other\n\n- bump deps\n- Update readme\n- \*\*BREAKING\*\* rename hook/);
    assert.match(notes, /compare\/v0\.1\.0\.\.\.develop/);
  });

  test("omits empty groups", () => {
    const notes = renderNotes({ commits: [commit("fix: a")], repoUrl: REPO, previousTag: null });
    assert.doesNotMatch(notes, /### Features/);
    assert.match(notes, /First release\./);
  });
});

describe("bumpReason", () => {
  test("explains each bump", () => {
    assert.equal(bumpReason("initial", []), "initial: first release");
    assert.equal(bumpReason("none", []), "none: no releasable commits");
    assert.equal(bumpReason("minor", [commit("feat: a"), commit("feat: b"), commit("fix: c")]), "minor: 2 features");
    assert.equal(bumpReason("minor", [commit("feat: a")]), "minor: 1 feature");
    assert.equal(bumpReason("minor", [commit("fix!: a"), commit("feat: b")]), "minor: 1 breaking change (major is 0), 1 feature");
    assert.equal(bumpReason("major", [commit("feat!: a"), commit("fix: b", "BREAKING CHANGE: x")]), "major: 2 breaking changes");
    assert.equal(bumpReason("patch", [commit("fix: a")]), "patch: no features or breaking changes");
  });
});

describe("parseNumstat", () => {
  test("sums files, insertions and deletions and tolerates binary files", () => {
    assert.deepEqual(parseNumstat("10\t2\ta.txt\n-\t-\timg.png\n5\t0\tb.txt\n"), {
      files: 3,
      insertions: 15,
      deletions: 2,
    });
    assert.deepEqual(parseNumstat(""), { files: 0, insertions: 0, deletions: 0 });
  });
});

describe("collectPullRequests", () => {
  test("uses the API data and falls back to the (#N) suffix, sorted and without duplicates", () => {
    const prs = collectPullRequests(
      [commit("feat(ui): grid (#7)"), commit("fix: crash (#5)"), commit("chore: direct"), commit("release: v1.0.0 (#9)")],
      [{ number: 7, title: "feat(ui): grid", author: "user-one", url: "https://github.com/acme/example/pull/7" }],
    );
    assert.deepEqual(
      prs.map((pr) => [pr.number, pr.title, pr.author]),
      [
        [5, "fix: crash", null],
        [7, "feat(ui): grid", "user-one"],
      ],
    );
  });
});

describe("renderSummary", () => {
  const commits = [
    commit("feat(ui): grid (#7)"),
    commit("feat: sound (#8)"),
    commit("fix: crash (#5)"),
    commit("chore: direct"),
  ];
  const pullRequests = [
    { number: 7, title: "feat(ui): grid", author: "user-one", url: `${REPO}/pull/7` },
    { number: 8, title: "feat: sound", author: "dependabot[bot]", url: `${REPO}/pull/8` },
  ];
  const render = (extra = {}) =>
    renderSummary({
      heading: "v0.2.0",
      bump: "minor",
      previousTag: "v0.1.0",
      versioning: "semver-tags",
      commits,
      pullRequests,
      stats: { files: 12, insertions: 300, deletions: 1 },
      repoUrl: REPO,
      ...extra,
    });

  test("starts with the version, the bump reason and the previous release", () => {
    assert.match(render(), /^## Summary\n\n\*\*v0\.2\.0\*\*, minor: 2 features \(previous release v0\.1\.0\)\./);
  });

  test("counts commits by type, most frequent first", () => {
    const summary = render();
    assert.match(summary, /\| feat \| 2 \|\n\| chore \| 1 \|\n\| fix \| 1 \|\n\| \*\*total\*\* \| \*\*4\*\* \|/);
  });

  test("lists pull requests with link and author profile, and counts commits without one", () => {
    const summary = render();
    assert.match(summary, /\*\*Merged pull requests \(3\)\*\*/);
    assert.match(summary, /- \[#5\]\(https:\/\/github\.com\/acme\/example\/pull\/5\) fix: crash\n/);
    assert.match(summary, /- \[#7\]\([^)]*\) feat\(ui\): grid, by \[user-one\]\(https:\/\/github\.com\/user-one\)/);
    assert.doesNotMatch(summary, /@user-one/);
    assert.match(summary, /1 commit without a pull request\./);
  });

  test("does not count commits whose sha belongs to a pull request from the API", () => {
    const commits = [
      { ...parseCommit({ subject: "feat: first" }), sha: "aaa" },
      { ...parseCommit({ subject: "fix: second" }), sha: "bbb" },
      { ...parseCommit({ subject: "chore: third" }), sha: "ccc" },
    ];
    const pullRequests = [
      { number: 1, title: "feat: first", author: "user-one", url: null, shas: ["aaa"] },
      { number: 2, title: "fix: second", author: "user-two", url: null, shas: ["bbb"] },
    ];
    const summary = render({ commits, pullRequests });
    assert.match(summary, /1 commit without a pull request\./);
    const all = render({ commits, pullRequests: [...pullRequests, { number: 3, title: "chore: third", author: "user-three", url: null, shas: ["ccc"] }] });
    assert.doesNotMatch(all, /without a pull request/);
  });

  test("shows the diff stats", () => {
    assert.match(render(), /\*\*Diff stats:\*\* 12 files changed, 300 insertions\(\+\), 1 deletion\(-\)\./);
    assert.doesNotMatch(render({ stats: null }), /Diff stats/);
  });

  test("handles an empty release and versioning none", () => {
    const empty = render({ commits: [], pullRequests: [], bump: "none" });
    assert.match(empty, /No releasable commits\./);
    assert.match(empty, /Merged pull requests \(0\)\*\*\n\nNone found\./);
    const none = render({ versioning: "none", heading: "Release 2026-12-05" });
    assert.match(none, /\*\*Release 2026-12-05\.\*\* Versions are managed by the repository/);
  });
});

describe("renderChecklist", () => {
  test("asks for green CI, verification, the version and a merge commit", () => {
    const checklist = renderChecklist({ tag: "v0.2.0", versioning: "semver-tags" });
    assert.match(checklist, /- \[ \] CI is green on `develop`/);
    assert.match(checklist, /- \[ \] The changes were verified before going to production/);
    assert.match(checklist, /version in the title \(v0\.2\.0\)/);
    assert.match(checklist, /\*\*merge commit\*\*/);
    assert.doesNotMatch(renderChecklist({ tag: "", versioning: "none" }), /version in the title/);
  });
});

describe("safe and bounded notes", () => {
  test("neutralises mentions in commit subjects", () => {
    const notes = renderNotes({ commits: [commit("fix: thanks @someone")], repoUrl: REPO, previousTag: null });
    assert.doesNotMatch(notes, /@someone/);
    assert.match(notes, /thanks @\u200bsomeone/);
  });

  test("truncates at a line boundary below the limit", () => {
    const long = Array.from({ length: 100 }, (_, i) => `- line ${i}`).join("\n");
    const cut = truncate(long, 200);
    assert.ok(cut.length <= 200);
    assert.match(cut, /- line \d+\n\n_Truncated/);
    assert.equal(truncate("short", 200), "short");
  });
});

describe("computeRelease with a real git repository", () => {
  let dir;
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.test",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.test",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
  };
  const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8" });
  const run = (args) => git(...args);
  const add = (subject, body = "") =>
    git("commit", "--allow-empty", "--no-gpg-sign", "-m", body ? `${subject}\n\n${body}` : subject);
  const options = (extra = {}) => ({
    head: "develop",
    tagFrom: "main",
    repoUrl: REPO,
    date: "2026-12-05",
    git: run,
    ...extra,
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "next-version-"));
    git("init", "--quiet", "--initial-branch=main");
    add("chore: initial");
    git("checkout", "--quiet", "-b", "develop");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("no tags: first release is v0.1.0 and lists every commit", () => {
    add("feat: first thing (#1)");
    const result = computeRelease(options());
    assert.equal(result.tag, "v0.1.0");
    assert.equal(result.title, "release: v0.1.0");
    assert.equal(result.bump, "initial");
    assert.equal(result.previousTag, "");
    assert.match(result.notes, /first thing/);
    assert.match(result.notes, /initial/);
  });

  test("feat after a tag bumps minor", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("feat: new (#2)");
    add("fix: old (#3)");
    const result = computeRelease(options());
    assert.equal(result.tag, "v1.1.0");
    assert.equal(result.previousTag, "v1.0.0");
    assert.doesNotMatch(result.notes, /initial/);
  });

  test("fix after a tag bumps patch", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("fix: old (#3)");
    assert.equal(computeRelease(options()).tag, "v1.0.1");
  });

  test("breaking change on 1.x bumps major and on 0.x bumps minor", () => {
    git("tag", "-a", "v1.4.0", "-m", "v1.4.0", "main");
    add("feat!: rewrite (#4)");
    assert.equal(computeRelease(options()).tag, "v2.0.0");
    git("tag", "-d", "v1.4.0");
    git("tag", "-a", "v0.4.0", "-m", "v0.4.0", "main");
    assert.equal(computeRelease(options()).tag, "v0.5.0");
  });

  test("non conventional commits count as a patch and appear under Other", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("Update readme");
    const result = computeRelease(options());
    assert.equal(result.tag, "v1.0.1");
    assert.match(result.notes, /### Other\n\n- Update readme/);
  });

  test("no commits since the tag means nothing to release", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    const result = computeRelease(options());
    assert.equal(result.hasCommits, false);
    assert.equal(result.bump, "none");
  });

  test("is idempotent: same repository state gives the same result", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("feat: a (#9)");
    assert.deepEqual(computeRelease(options()), computeRelease(options()));
  });

  test("release after a merge commit computes the version the pull request announced", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("feat: a (#10)");
    add("fix: b (#11)");
    const announced = computeRelease(options());
    git("checkout", "--quiet", "main");
    git("merge", "--no-ff", "--no-gpg-sign", "-m", "Merge pull request #12 from acme/develop", "develop");
    const released = computeRelease({ ...options(), head: "HEAD", tagFrom: "HEAD^" });
    assert.equal(announced.tag, "v1.1.0");
    assert.equal(released.tag, announced.tag);
    // Re-running after the tag exists still yields the same tag, so the caller can skip.
    git("tag", "-a", released.tag, "-m", released.tag);
    const rerun = computeRelease({ ...options(), head: "HEAD", tagFrom: "HEAD^" });
    assert.equal(rerun.tag, released.tag);
  });

  test("after a release, the next pull request starts from the new tag", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    add("feat: a (#10)");
    git("checkout", "--quiet", "main");
    git("merge", "--no-ff", "--no-gpg-sign", "-m", "Merge pull request #12", "develop");
    git("tag", "-a", "v1.1.0", "-m", "v1.1.0");
    git("checkout", "--quiet", "develop");
    add("fix: c (#13)");
    const result = computeRelease(options());
    assert.equal(result.previousTag, "v1.1.0");
    assert.equal(result.tag, "v1.1.1");
    assert.doesNotMatch(result.notes, /\[#10\]/);
    assert.match(result.notes, /\[#13\]/);
  });

  test("versioning none lists commits and titles the pull request with the date", () => {
    add("feat: a (#1)");
    const result = computeRelease(options({ versioning: "none" }));
    assert.equal(result.title, "release: 2026-12-05");
    assert.equal(result.tag, "");
    assert.equal(result.hasCommits, true);
    assert.match(result.notes, /### Features/);
  });

  test("notes start with the summary (version, reason, pull requests, diff stats) and keep the changelog", () => {
    git("tag", "-a", "v1.0.0", "-m", "v1.0.0", "main");
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
    git("add", "a.txt");
    git("commit", "--no-gpg-sign", "-m", "feat: add a (#20)");
    const pullRequests = [{ number: 20, title: "feat: add a", author: "user-one", url: `${REPO}/pull/20` }];
    const result = computeRelease(options({ pullRequests }));
    assert.match(result.notes, /^## Summary\n\n\*\*v1\.1\.0\*\*, minor: 1 feature \(previous release v1\.0\.0\)\./);
    assert.match(result.notes, /by \[user-one\]/);
    assert.match(result.notes, /1 file changed, 2 insertions\(\+\), 0 deletions\(-\)/);
    assert.match(result.notes, /\n## Changes\n\nChanges since v1\.0\.0\.\n\n### Features/);
    assert.ok(result.notes.indexOf("## Summary") < result.notes.indexOf("## Changes"));
    assert.equal(result.commitShas.length, 1);
    assert.match(result.checklist, /v1\.1\.0/);
  });

  test("the first release after the bootstrap merge is v0.1.0 and is stable on rerun", () => {
    add("feat: a (#1)");
    git("checkout", "--quiet", "main");
    git("merge", "--no-ff", "--no-gpg-sign", "-m", "Merge pull request #4 from acme/develop", "develop");
    const released = computeRelease({ ...options(), head: "HEAD", tagFrom: "HEAD^" });
    assert.equal(released.tag, "v0.1.0");
    assert.equal(released.bump, "initial");
    assert.equal(released.title, "release: v0.1.0");
    assert.equal(released.hasCommits, true);
  });

  test("the first release uses the initial version when set", () => {
    add("feat: a (#1)");
    assert.equal(computeRelease(options({ initialVersion: "1.0.0" })).tag, "v1.0.0");
    assert.throws(() => computeRelease(options({ initialVersion: "v1" })), /Invalid initial version/);
  });

  test("exposes the changelog without the summary", () => {
    add("feat: a (#1)");
    const result = computeRelease(options());
    assert.match(result.changelog, /### Features/);
    assert.doesNotMatch(result.changelog, /## Summary/);
  });

  test("the checklist names the development branch", () => {
    assert.match(computeRelease(options({ developBranch: "next" })).checklist, /CI is green on `next`/);
  });

  test("the command writes multiline outputs for GitHub Actions", () => {
    add("feat: a (#1)");
    add("fix: b (#2)");
    const outputs = join(dir, "outputs");
    writeFileSync(outputs, "");
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL("./next-version.mjs", import.meta.url)),
        "--head", "develop", "--tag-from", "main", "--repo-url", REPO, "--out-dir", join(dir, "out"),
      ],
      { cwd: dir, env: { ...env, GITHUB_OUTPUT: outputs }, encoding: "utf8" },
    );
    const written = readFileSync(outputs, "utf8");
    assert.match(written, /^tag<<(EOF_\S+)\nv0\.1\.0\n\1$/m);
    assert.match(written, /^changelog<<(EOF_\S+)\n[\s\S]*### Features[\s\S]*### Fixes[\s\S]*?\n\1$/m);
  });

  test("rejects an unknown versioning mode", () => {
    assert.throws(() => computeRelease(options({ versioning: "calver" })), /Unknown versioning/);
  });
});
