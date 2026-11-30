import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import { CohorraClient, parseInitArgs, runInit } from "../src/index.js";

const VALID_KEY = "ck_live_unit_test_0123456789abcdef0123456789abcdef";

function makeTempHome() {
  return mkdtempSync(path.join(os.tmpdir(), "cohorra-mcp-init-"));
}

function captureOut() {
  const chunks = [];
  const stream = {
    write(s) {
      chunks.push(String(s));
      return true;
    },
    text() {
      return chunks.join("");
    },
  };
  return stream;
}

test("init configures all 5 clients, creates backups, enforces 0600 perms, and is idempotent", async () => {
  const home = makeTempHome();
  try {
    // Seed existing configs for all 5 clients on Linux layout.
    mkdirSync(path.join(home, ".config", "Claude"), { recursive: true });
    writeFileSync(
      path.join(home, ".config", "Claude", "claude_desktop_config.json"),
      JSON.stringify({ mcpServers: { existing: { command: "echo" } } }, null, 2) + "\n",
    );
    writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ theme: "dark" }, null, 2) + "\n");
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    mkdirSync(path.join(home, ".omp", "agent"), { recursive: true });
    mkdirSync(path.join(home, ".codex"), { recursive: true });
    writeFileSync(path.join(home, ".codex", "config.toml"), 'model = "gpt-5"\n\n[profiles.fast]\ntemp = 0.2\n');

    const seenUrls = [];
    const mockFetch = async (url, init) => {
      seenUrls.push({ url, auth: init.headers.authorization });
      return new Response(JSON.stringify({ status: "ok", coin: "BTC" }), {
        status: 200,
        headers: { "content-type": "application/json", "x-cohorra-tier": "builder", "x-cohorra-delay-hours": "0" },
      });
    };

    const out = captureOut();
    const res = await runInit(["--key", VALID_KEY, "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: out,
      fetchImpl: mockFetch,
      now: new Date("2026-11-29T21:00:00Z"),
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.results.length, 5);
    assert.equal(res.verification.ok, true);
    assert.equal(res.verification.tier, "builder");
    assert.match(out.text(), /Connected to Cohorra live data/);
    assert.ok(!out.text().includes(VALID_KEY), "raw key must never be printed");

    // 1. Claude Desktop preserves existing server and writes stdio npx entry with key + backup + 0600.
    const desktopPath = path.join(home, ".config", "Claude", "claude_desktop_config.json");
    const desktop = JSON.parse(readFileSync(desktopPath, "utf8"));
    assert.deepEqual(desktop.mcpServers.existing, { command: "echo" });
    assert.deepEqual(desktop.mcpServers.cohorra, {
      command: "npx",
      args: ["-y", "@cohorra/mcp"],
      env: { COHORRA_API_KEY: VALID_KEY },
    });
    assert.equal(statSync(desktopPath).mode & 0o777, 0o600);
    const desktopRes = res.results.find((r) => r.id === "claude-desktop");
    assert.ok(desktopRes.backupPath && desktopRes.backupPath.includes(".bak-20261129T210000Z"));
    assert.equal(statSync(desktopRes.backupPath).mode & 0o777, 0o600);

    // 2. Claude Code uses Remote HTTP MCP with Bearer header and preserves existing keys.
    const cc = JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(cc.theme, "dark");
    assert.deepEqual(cc.mcpServers.cohorra, {
      type: "http",
      url: "https://edge.cohorra.com/v1/data/mcp",
      headers: { Authorization: `Bearer ${VALID_KEY}` },
    });
    assert.equal(statSync(path.join(home, ".claude.json")).mode & 0o777, 0o600);

    // 3. Cursor & 4. omp
    const cur = JSON.parse(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.equal(cur.mcpServers.cohorra.url, "https://edge.cohorra.com/v1/data/mcp");
    const omp = JSON.parse(readFileSync(path.join(home, ".omp", "agent", "mcp.json"), "utf8"));
    assert.equal(omp.mcpServers.cohorra.type, "http");
    assert.equal(omp.mcpServers.cohorra.headers.Authorization, `Bearer ${VALID_KEY}`);

    // 5. Codex TOML preserves existing config & appends [mcp_servers.cohorra].
    const codexToml = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(codexToml, /model = "gpt-5"/);
    assert.match(codexToml, /\[profiles\.fast\]/);
    assert.match(codexToml, /\[mcp_servers\.cohorra\]/);
    assert.match(codexToml, /url = "https:\/\/edge\.cohorra\.com\/v1\/data\/mcp"/);
    assert.match(codexToml, /\[mcp_servers\.cohorra\.http_headers\]/);
    assert.equal(statSync(path.join(home, ".codex", "config.toml")).mode & 0o777, 0o600);

    // Idempotent re-run reports unchanged and creates no extra backups.
    const out2 = captureOut();
    const res2 = await runInit(["--key", VALID_KEY, "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: out2,
    });
    assert.ok(res2.results.every((r) => r.changed === false && r.backupPath === null));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("init supports keyless mode, dry-run, macOS/Windows paths, and interactive Enter", async () => {
  const home = makeTempHome();
  try {
    // Dry-run does not create files.
    const outDry = captureOut();
    const dry = await runInit(["--client", "cursor", "--dry-run", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "darwin",
      env: {},
      output: outDry,
    });
    assert.equal(dry.results.length, 1);
    assert.equal(dry.results[0].changed, true);
    assert.match(outDry.text(), /would update/);

    // Interactive Enter (non-TTY PassThrough) configures keyless Claude Desktop on macOS & verifies /v1/data/scorecard.
    const input = new PassThrough();
    input.end("\n");
    const out = captureOut();
    let verifiedUrl = "";
    const res = await runInit(["--client", "claude-desktop"], {
      homeDir: home,
      platform: "darwin",
      env: {},
      input,
      output: out,
      fetchImpl: async (url) => {
        verifiedUrl = url;
        return new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json", "x-cohorra-tier": "free", "x-cohorra-delay-hours": "24" },
        });
      },
    });
    assert.equal(res.exitCode, 0);
    assert.equal(verifiedUrl, "https://edge.cohorra.com/v1/data/scorecard");
    const macFile = path.join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
    const parsed = JSON.parse(readFileSync(macFile, "utf8"));
    assert.deepEqual(parsed.mcpServers.cohorra, { command: "npx", args: ["-y", "@cohorra/mcp"] });
    assert.match(out.text(), /keyless 24h-delayed Free tier/);

    // Codex keyless update strips any old Authorization block cleanly.
    const codexOut = captureOut();
    await runInit(["--client", "codex", "--key", VALID_KEY, "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: codexOut,
    });
    await runInit(["--client", "codex", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: codexOut,
    });
    const toml = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(toml, /\[mcp_servers\.cohorra\]/);
    assert.ok(!toml.includes("http_headers"));
    assert.ok(!toml.includes(VALID_KEY));
    // Atomic rename leaves zero leftover temp files in config directory.
    const codexFiles = readdirSync(path.join(home, ".codex"));
    assert.ok(codexFiles.every((f) => !f.includes(".tmp-")));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("API URL validation requires https:// for remote hosts and allows http:// only on loopback", () => {
  // Reject non-loopback plain HTTP in both CohorraClient and init CLI.
  assert.throws(
    () => new CohorraClient({ mode: "api", apiUrl: "http://evil.example", apiKey: VALID_KEY }),
    /Insecure Cohorra API URL/,
  );
  assert.throws(
    () => parseInitArgs(["--url", "http://evil.example", "--non-interactive"]),
    /Insecure Cohorra API URL/,
  );
  assert.throws(
    () => parseInitArgs(["--url", "ftp://edge.cohorra.com", "--non-interactive"]),
    /Insecure Cohorra API URL/,
  );

  // Accept HTTPS remote and HTTP loopback URLs.
  for (const goodUrl of [
    "https://edge.cohorra.com",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "http://[::1]:8787",
  ]) {
    const client = new CohorraClient({ mode: "api", apiUrl: goodUrl });
    assert.equal(client.apiUrl, goodUrl);
    const parsed = parseInitArgs(["--url", goodUrl, "--non-interactive"]);
    assert.equal(parsed.url, goodUrl);
  }
});
