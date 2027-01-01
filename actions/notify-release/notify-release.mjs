#!/usr/bin/env node
// Tells a control center which version of a repository was published:
// POST {control-center-url}/api/v1/releases. Dependency free (Node 24). Neither the
// key nor the request body is ever printed. Tests: notify-release.test.mjs (node --test).

import { pathToFileURL } from "node:url";

export const ENVIRONMENTS = ["production", "staging", "preview"];
export const MAX_CHANGELOG_LENGTH = 60_000;
export const MAX_RETRIES = 4;
const REQUEST_TIMEOUT_MS = 15_000;

/** The releases endpoint. Only https, plus http://localhost for tests. */
export function releasesEndpoint(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("control-center-url is not a valid URL.");
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw new Error("control-center-url must use https://.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("control-center-url must not contain credentials, a query or a fragment.");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/api/v1/releases`;
  return url.href;
}

/** Cuts the changelog without splitting a surrogate pair. */
export function truncateChangelog(text, limit = MAX_CHANGELOG_LENGTH) {
  if (text.length <= limit) return text;
  return text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

/** Request body. Empty optional values are left out. */
export function buildPayload({
  version = "",
  tag = "",
  previousTag = "",
  commitSha = "",
  repository = "",
  environment = "production",
  changelog = "",
  releasedAt = "",
  url = "",
}) {
  const release = version || tag.replace(/^v/, "");
  if (!release) throw new Error("version or tag is required.");
  if (!commitSha) throw new Error("commit-sha is required.");
  if (!repository) throw new Error("repository is required.");
  if (!ENVIRONMENTS.includes(environment)) {
    throw new Error(`environment must be one of ${ENVIRONMENTS.join(", ")}.`);
  }
  return {
    version: release,
    tag: tag || `v${release}`,
    ...(previousTag && { previousTag }),
    commitSha,
    repository,
    environment,
    ...(changelog && { changelog: truncateChangelog(changelog) }),
    releasedAt: releasedAt || new Date().toISOString(),
    ...(url && { url }),
  };
}

function isTransient(status) {
  return status === 408 || status === 429 || status >= 500;
}

function rejection(status) {
  if (status === 401 || status === 403) return `HTTP ${status}. Check the control center key.`;
  if (status >= 300 && status < 400) {
    return `HTTP ${status}. Redirects are not followed, so the key stays on that host: use the final URL.`;
  }
  return `HTTP ${status}. Check control-center-url and the values sent.`;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends the release. 200 and 201 succeed. Network errors, 408, 429 and 5xx are
 * retried with a doubling delay; any other status fails at once.
 */
export async function sendRelease({
  endpoint,
  key,
  payload,
  retryDelayMs = 1000,
  timeoutMs = REQUEST_TIMEOUT_MS,
  sleep = wait,
  log = console.log,
}) {
  // Checked here because the error of an invalid header value would quote the key.
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new Error("The control center key is missing or has spaces or invalid characters.");
  }
  const body = JSON.stringify(payload);
  for (let attempt = 0; ; attempt += 1) {
    let failure;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", "x-reebot-key": key },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel();
      if (response.status === 200 || response.status === 201) return response.status;
      if (!isTransient(response.status)) {
        throw Object.assign(new Error(`The control center rejected the release: ${rejection(response.status)}`), {
          final: true,
        });
      }
      failure = `HTTP ${response.status}`;
    } catch (error) {
      if (error.final) throw error;
      failure = `network error (${error.cause?.code ?? error.name})`;
    }
    if (attempt === MAX_RETRIES) {
      throw new Error(`The control center did not accept the release after ${attempt + 1} attempts: ${failure}.`);
    }
    const delay = retryDelayMs * 2 ** attempt;
    log(`Attempt ${attempt + 1} failed with ${failure}. Retrying in ${delay} ms.`);
    await sleep(delay);
  }
}

/** Keeps untrusted text from starting another workflow command. */
function escapeCommand(text) {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

async function main() {
  const env = process.env;
  try {
    const endpoint = releasesEndpoint(env.CONTROL_CENTER_URL ?? "");
    const payload = buildPayload({
      version: env.VERSION,
      tag: env.TAG,
      previousTag: env.PREVIOUS_TAG,
      commitSha: env.COMMIT_SHA,
      repository: env.REPOSITORY,
      environment: env.RELEASE_ENVIRONMENT || "production",
      changelog: env.CHANGELOG,
      releasedAt: env.RELEASED_AT,
      url: env.RELEASE_URL,
    });
    await sendRelease({
      endpoint,
      key: (env.CONTROL_CENTER_KEY ?? "").trim(),
      payload,
      retryDelayMs: Number(env.RETRY_DELAY_MS || 1000),
    });
    console.log(escapeCommand(`Control center notified: ${payload.tag} (${payload.environment}).`));
  } catch (error) {
    const fatal = env.FAIL_ON_ERROR === "true";
    const level = fatal ? "error" : "warning";
    console.log(`::${level} title=Release not notified::${escapeCommand(error.message)}`);
    if (fatal) process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
