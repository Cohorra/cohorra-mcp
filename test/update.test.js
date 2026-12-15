import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CohorraClient,
  NPM_LATEST_URL,
  PACKAGE_VERSION,
  SERVER_INFO,
  SERVER_VERSION,
  UpdateNotifier,
  callTool,
  compareSemver,
  isNewerVersion,
  isUpdateCheckDisabled,
  serveStdio,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(PKG_ROOT, "fixtures");
const BIN_PATH = path.join(PKG_ROOT, "bin", "cohorra-mcp.js");

function captureStream() {
  const chunks = [];
  return {
    write(s) {
      chunks.push(String(s));
      return true;
    },
    text() {
      return chunks.join("");
    },
    lines() {
      return chunks.join("").split("\n").filter(Boolean);
    },
  };
}

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN_PATH, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("compareSemver strictly compares X.Y.Z and ignores prerelease/malformed strings", () => {
  assert.equal(compareSemver("0.2.6", "0.2.6"), 0);
  assert.equal(compareSemver("0.2.7", "0.2.6"), 1);
  assert.equal(compareSemver("0.2.6", "0.2.7"), -1);
  assert.equal(compareSemver("0.2.10", "0.2.9"), 1);
  assert.equal(compareSemver("0.3.0", "0.2.99"), 1);
  assert.equal(compareSemver("1.0.0", "0.99.99"), 1);
  assert.equal(compareSemver(" 0.2.7 ", "0.2.6"), 1);

  for (const invalid of [
    "0.2.7-alpha.1",
    "0.2.7-rc.0",
    "0.2.7+build.1",
    "v0.2.7",
    "01.2.3",
    "0.02.3",
    "0.2",
    "0.2.6.1",
    "latest",
    "",
    null,
    undefined,
    123,
    {},
  ]) {
    assert.equal(compareSemver(invalid, "0.2.6"), null, `expected null for ${String(invalid)}`);
    assert.equal(isNewerVersion(invalid, "0.2.6"), false, `expected false for ${String(invalid)}`);
  }
});

test("X-Cohorra-Mcp-Latest header notifies stderr once and appends footer once without mutating structuredContent", async () => {
  const stderr = captureStream();
  let calls = 0;
  const mockFetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", call: calls, models: {} }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-cohorra-mcp-latest": calls === 1 ? "0.2.7" : "0.2.8",
      },
    });
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    checkUpdates: false,
    currentVersion: "0.2.6",
    stderr,
  });

  const first = await callTool(client, "cohorra_scorecard", {});
  const expectedFooter =
    "Note: @cohorra/mcp 0.2.7 is available (you have 0.2.6). " +
    "Run `npx -y @cohorra/mcp@latest` or use hosted https://edge.cohorra.com/v1/data/mcp for instant updates.";

  // Footer appended to text on first tool call after detection.
  assert.ok(first.content[0].text.endsWith(`\n\n${expectedFooter}`));
  // Embedded compact JSON segment remains valid and structuredContent is untouched.
  const segments = first.content[0].text.split("\n\n");
  assert.deepEqual(JSON.parse(segments[1]), first.structuredContent);
  assert.deepEqual(first.structuredContent, { product: "cohorra_scorecard", status: "ok", call: 1, models: {} });

  // Stderr notified exactly once.
  assert.equal(stderr.lines().length, 1);
  assert.match(stderr.text(), /cohorra-mcp: update available 0\.2\.6 -> 0\.2\.7/);

  // Second tool call never repeats footer and never repeats stderr notice (even if a higher version arrives).
  const second = await callTool(client, "cohorra_scorecard", {});
  assert.ok(!second.content[0].text.includes("Note: @cohorra/mcp"));
  assert.equal(second.content[0].text.split("\n\n").length, 2);
  assert.deepEqual(second.structuredContent, { product: "cohorra_scorecard", status: "ok", call: 2, models: {} });
  assert.equal(stderr.lines().length, 1);
});

test("X-Cohorra-Mcp-Latest ignores equal, older, prerelease, or malformed versions", async () => {
  const stderr = captureStream();
  const headersToTest = ["0.2.6", "0.2.5", "0.2.7-beta.1", "v0.3.0", "0.3.0; injected"];
  let idx = 0;

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () =>
      new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", models: {} }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-cohorra-mcp-latest": headersToTest[idx++],
        },
      }),
    cacheEnabled: false,
    checkUpdates: false,
    currentVersion: "0.2.6",
    stderr,
  });

  for (let i = 0; i < headersToTest.length; i++) {
    const res = await callTool(client, "cohorra_scorecard", {});
    assert.ok(!res.content[0].text.includes("Note: @cohorra/mcp"));
  }
  assert.equal(client.updateNotifier.recordLatest("0.3.0\nINJECTED"), false);
  assert.equal(stderr.text(), "");
});

test("background npm update check detects newer version via serveStdio and delivers once per session", async () => {
  const seenUrls = [];
  const stderr = captureStream();
  const mockFetch = async (url) => {
    seenUrls.push(url);
    if (url === NPM_LATEST_URL) {
      return new Response(JSON.stringify({ name: "@cohorra/mcp", version: "0.3.0" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", models: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    currentVersion: "0.2.6",
    stderr,
    env: {},
  });

  const input = new PassThrough();
  const output = captureStream();
  serveStdio(client, { input, output });

  // Wait for the background npm check promise to settle before calling tools.
  const found = await client.startBackgroundUpdateCheck();
  assert.equal(found, "0.3.0");
  assert.deepEqual(seenUrls, [NPM_LATEST_URL]);
  assert.equal(stderr.lines().length, 1);
  assert.match(stderr.text(), /0\.2\.6 -> 0\.3\.0/);

  const first = await callTool(client, "cohorra_scorecard", {});
  assert.match(
    first.content[0].text,
    /Note: @cohorra\/mcp 0\.3\.0 is available \(you have 0\.2\.6\)\. Run `npx -y @cohorra\/mcp@latest` or use hosted https:\/\/edge\.cohorra\.com\/v1\/data\/mcp for instant updates\.$/,
  );
  assert.deepEqual(first.structuredContent, { product: "cohorra_scorecard", status: "ok", models: {} });

  const second = await callTool(client, "cohorra_scorecard", {});
  assert.ok(!second.content[0].text.includes("Note: @cohorra/mcp"));
  assert.equal(stderr.lines().length, 1);

  input.end();
});

test("background npm check swallows network errors, HTTP errors, and timeouts cleanly", async () => {
  const stderr = captureStream();
  const failing = new UpdateNotifier({
    currentVersion: "0.2.6",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
    stderr,
    env: {},
  });
  assert.equal(await failing.checkNpmInBackground(), null);
  assert.equal(failing.latestVersion, null);
  assert.equal(stderr.text(), "");

  const non200 = new UpdateNotifier({
    currentVersion: "0.2.6",
    fetchImpl: async () => new Response("unavailable", { status: 503 }),
    stderr,
    env: {},
  });
  assert.equal(await non200.checkNpmInBackground(), null);
  assert.equal(stderr.text(), "");

  const slowAbort = new UpdateNotifier({
    currentVersion: "0.2.6",
    timeoutMs: 25,
    fetchImpl: (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    stderr,
    env: {},
  });
  assert.equal(await slowAbort.checkNpmInBackground(), null);
  assert.equal(stderr.text(), "");
});

test("COHORRA_NO_UPDATE_CHECK=1, checkUpdates: false, and fixtures mode skip background npm check", async () => {
  assert.equal(isUpdateCheckDisabled({}), false);
  assert.equal(isUpdateCheckDisabled({ COHORRA_NO_UPDATE_CHECK: "0" }), false);
  assert.equal(isUpdateCheckDisabled({ COHORRA_NO_UPDATE_CHECK: "1" }), true);
  assert.equal(isUpdateCheckDisabled({ COHORRA_NO_UPDATE_CHECK: "true" }), true);

  let fetchCalls = 0;
  const countingFetch = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
  };

  // 1. COHORRA_NO_UPDATE_CHECK=1
  const envOptOut = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: countingFetch,
    env: { COHORRA_NO_UPDATE_CHECK: "1" },
  });
  assert.equal(await envOptOut.startBackgroundUpdateCheck(), null);

  // 2. checkUpdates: false
  const injectedOptOut = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: countingFetch,
    checkUpdates: false,
    env: {},
  });
  assert.equal(await injectedOptOut.startBackgroundUpdateCheck(), null);

  // 3. fixtures mode
  const fixturesClient = new CohorraClient({
    mode: "fixtures",
    fixturesDir: FIXTURES_DIR,
    fetchImpl: countingFetch,
    env: {},
  });
  assert.equal(await fixturesClient.startBackgroundUpdateCheck(), null);

  assert.equal(fetchCalls, 0);

  // COHORRA_NO_UPDATE_CHECK=1 also suppresses header-triggered nags via recordLatest().
  const suppressedStderr = captureStream();
  const suppressedClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () =>
      new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", models: {} }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-cohorra-mcp-latest": "9.9.9",
        },
      }),
    cacheEnabled: false,
    currentVersion: "0.3.12",
    stderr: suppressedStderr,
    env: { COHORRA_NO_UPDATE_CHECK: "1" },
  });
  assert.equal(suppressedClient.updateNotifier.recordLatest("9.9.9"), false);
  const res = await callTool(suppressedClient, "cohorra_scorecard", {});
  assert.ok(!res.content[0].text.includes("Note: @cohorra/mcp"));
  assert.equal(suppressedStderr.text(), "");
});

test("version metadata matches across package.json, server.json, SERVER_INFO, and bare --version output", async () => {
  const pkg = JSON.parse(readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));
  const srv = JSON.parse(readFileSync(path.join(PKG_ROOT, "server.json"), "utf8"));

  assert.equal(PACKAGE_VERSION, "0.3.12");
  assert.equal(SERVER_VERSION, PACKAGE_VERSION);
  assert.equal(SERVER_INFO.version, PACKAGE_VERSION);
  assert.equal(pkg.version, PACKAGE_VERSION);
  assert.equal(srv.version, PACKAGE_VERSION);
  assert.equal(srv.packages[0].version, PACKAGE_VERSION);

  const ver = await runCli(["--version"]);
  assert.equal(ver.code, 0);
  assert.equal(ver.stdout, `${PACKAGE_VERSION}\n`);
  assert.equal(ver.stderr, "");

  const help = await runCli(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /cohorra-mcp v0\.3\.12/);
  assert.equal(help.stderr, "");
});
