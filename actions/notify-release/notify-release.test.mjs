import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { afterEach, beforeEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  buildPayload,
  MAX_CHANGELOG_LENGTH,
  releasesEndpoint,
  sendRelease,
  truncateChangelog,
} from "./notify-release.mjs";

const run = promisify(execFile);
const SCRIPT = fileURLToPath(new URL("./notify-release.mjs", import.meta.url));
const KEY = "test-key-not-a-real-secret";

describe("releasesEndpoint", () => {
  test("appends the API path to https URLs and localhost", () => {
    assert.equal(releasesEndpoint("https://example.com"), "https://example.com/api/v1/releases");
    assert.equal(releasesEndpoint("https://example.com/center/"), "https://example.com/center/api/v1/releases");
    assert.equal(releasesEndpoint("http://localhost:3000"), "http://localhost:3000/api/v1/releases");
  });

  test("rejects other protocols, hosts over http, credentials and queries", () => {
    for (const url of ["http://example.com", "http://localhost.example.com", "ftp://example.com"]) {
      assert.throws(() => releasesEndpoint(url), /must use https/);
    }
    assert.throws(() => releasesEndpoint("example.com"), /not a valid URL/);
    assert.throws(() => releasesEndpoint("https://user:pass@example.com"), /credentials/);
    assert.throws(() => releasesEndpoint("https://example.com?a=1"), /query/);
  });
});

describe("buildPayload", () => {
  const base = { version: "1.2.0", commitSha: "abc", repository: "acme/example" };

  test("derives tag and version, sets releasedAt and omits empty values", () => {
    const payload = buildPayload(base);
    assert.equal(payload.tag, "v1.2.0");
    assert.equal(payload.environment, "production");
    assert.ok(!Number.isNaN(Date.parse(payload.releasedAt)));
    assert.deepEqual(Object.keys(payload), ["version", "tag", "commitSha", "repository", "environment", "releasedAt"]);
    assert.equal(buildPayload({ ...base, version: "", tag: "v2.0.0" }).version, "2.0.0");
  });

  test("validates the required values and the environment", () => {
    assert.throws(() => buildPayload({ ...base, version: "" }), /version or tag/);
    assert.throws(() => buildPayload({ ...base, commitSha: "" }), /commit-sha/);
    assert.throws(() => buildPayload({ ...base, repository: "" }), /repository/);
    assert.throws(() => buildPayload({ ...base, environment: "qa" }), /environment must be one of/);
  });

  test("truncates the changelog without splitting a character", () => {
    const payload = buildPayload({ ...base, changelog: "a".repeat(MAX_CHANGELOG_LENGTH + 10) });
    assert.equal(payload.changelog.length, MAX_CHANGELOG_LENGTH);
    assert.equal(truncateChangelog("ab\u{1F600}", 3), "ab");
  });
});

describe("against a local server", () => {
  let server;
  let url;
  let requests;
  let replies;

  beforeEach(async () => {
    requests = [];
    replies = [201];
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        requests.push({ method: request.method, path: request.url, headers: request.headers, body });
        const status = replies[Math.min(requests.length - 1, replies.length - 1)];
        if (status === "drop") return request.socket.destroy();
        if (status === "hang") return;
        response.writeHead(status, status === 302 ? { location: "/elsewhere" } : {});
        // A server that echoes the key must not leak it into the log.
        response.end(`reply ${request.headers["x-reebot-key"]}`);
      });
    });
    await new Promise((resolve) => server.listen(0, "localhost", resolve));
    url = `http://localhost:${server.address().port}`;
  });

  afterEach(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });

  const action = async (extra = {}) => {
    const env = {
      PATH: process.env.PATH,
      CONTROL_CENTER_URL: url,
      CONTROL_CENTER_KEY: KEY,
      VERSION: "1.2.0",
      TAG: "v1.2.0",
      PREVIOUS_TAG: "v1.1.0",
      COMMIT_SHA: "abc123",
      REPOSITORY: "acme/example",
      CHANGELOG: "private changelog line",
      RELEASE_URL: "https://example.com/releases/v1.2.0",
      RETRY_DELAY_MS: "1",
      ...extra,
    };
    let result;
    try {
      result = { code: 0, ...(await run(process.execPath, [SCRIPT], { env })) };
    } catch (error) {
      result = error;
    }
    const output = `${result.stdout}${result.stderr}`;
    assert.doesNotMatch(output, new RegExp(KEY));
    assert.doesNotMatch(output, /private changelog line/);
    return { code: result.code, output };
  };

  test("sends the release with its headers and body", async () => {
    const { code, output } = await action({ RELEASE_ENVIRONMENT: "staging" });
    assert.equal(code, 0);
    assert.match(output, /Control center notified: v1\.2\.0 \(staging\)\./);
    assert.equal(requests.length, 1);
    const [{ method, path, headers, body }] = requests;
    assert.equal(method, "POST");
    assert.equal(path, "/api/v1/releases");
    assert.equal(headers["content-type"], "application/json");
    assert.equal(headers["x-reebot-key"], KEY);
    const { releasedAt, ...rest } = JSON.parse(body);
    assert.ok(releasedAt);
    assert.deepEqual(rest, {
      version: "1.2.0",
      tag: "v1.2.0",
      previousTag: "v1.1.0",
      commitSha: "abc123",
      repository: "acme/example",
      environment: "staging",
      changelog: "private changelog line",
      url: "https://example.com/releases/v1.2.0",
    });
  });

  test("accepts 200", async () => {
    replies = [200];
    assert.match((await action()).output, /Control center notified/);
  });

  test("retries network errors, 408, 429 and 5xx", async () => {
    replies = ["drop", 408, 429, 503, 201];
    const { code, output } = await action();
    assert.equal(code, 0);
    assert.equal(requests.length, 5);
    assert.match(output, /Control center notified/);
  });

  test("gives up after four retries with a growing delay", async () => {
    replies = [500];
    const delays = [];
    await assert.rejects(
      sendRelease({
        endpoint: releasesEndpoint(url),
        key: KEY,
        payload: {},
        retryDelayMs: 10,
        sleep: async (ms) => delays.push(ms),
        log: () => {},
      }),
      /after 5 attempts: HTTP 500/,
    );
    assert.equal(requests.length, 5);
    assert.deepEqual(delays, [10, 20, 40, 80]);
  });

  test("retries a request that times out", async () => {
    replies = ["hang", 201];
    const status = await sendRelease({
      endpoint: releasesEndpoint(url),
      key: KEY,
      payload: {},
      retryDelayMs: 1,
      timeoutMs: 200,
      log: () => {},
    });
    assert.equal(status, 201);
    assert.equal(requests.length, 2);
  });

  test("does not retry other 4xx and warns by default", async () => {
    replies = [401];
    const { code, output } = await action();
    assert.equal(code, 0);
    assert.equal(requests.length, 1);
    assert.match(output, /^::warning title=Release not notified::.*HTTP 401\. Check the control center key\./m);
  });

  test("fails on a 4xx with fail-on-error", async () => {
    replies = [422];
    const { code, output } = await action({ FAIL_ON_ERROR: "true" });
    assert.equal(code, 1);
    assert.match(output, /^::error title=Release not notified::.*HTTP 422/m);
  });

  test("does not follow redirects", async () => {
    replies = [302];
    const { output } = await action();
    assert.equal(requests.length, 1);
    assert.match(output, /Redirects are not followed/);
  });

  test("sends a truncated changelog", async () => {
    await action({ CHANGELOG: "x".repeat(MAX_CHANGELOG_LENGTH + 500) });
    assert.equal(JSON.parse(requests[0].body).changelog.length, MAX_CHANGELOG_LENGTH);
  });

  test("sends nothing to a URL that is not https", async () => {
    const { code, output } = await action({ CONTROL_CENTER_URL: "http://example.com", FAIL_ON_ERROR: "true" });
    assert.equal(code, 1);
    assert.match(output, /must use https/);
    assert.equal(requests.length, 0);
  });

  test("sends nothing without a key", async () => {
    const { code, output } = await action({ CONTROL_CENTER_KEY: "" });
    assert.equal(code, 0);
    assert.match(output, /::warning .*key is missing/);
    assert.equal(requests.length, 0);
  });

  test("does not print an invalid key", async () => {
    const { output } = await action({ CONTROL_CENTER_KEY: `${KEY}\nsecond` });
    assert.match(output, /invalid characters/);
    assert.doesNotMatch(output, /second/);
    assert.equal(requests.length, 0);
  });
});
