import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import {
  CohorraClient,
  InitAbortedError,
  applyConfigUpdate,
  mergeCodexToml,
  mergeJsonConfig,
  normalizeInitUrl,
  parseInitArgs,
  promptMaskedKey,
  readKeyFromStdin,
  runInit,
  tomlEscape,
  validateApiUrl,
  verifyConnection,
} from "../src/index.js";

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
    const err = captureOut();
    const res = await runInit(["--key", VALID_KEY, "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: out,
      stderr: err,
      fetchImpl: mockFetch,
      now: new Date("2026-11-29T21:00:00Z"),
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.results.length, 5);
    assert.equal(res.verification.ok, true);
    assert.equal(res.verification.tier, "builder");
    assert.match(out.text(), /Connected to Cohorra live data/);
    assert.match(err.text(), /--key.*deprecated/i);
    assert.ok(!out.text().includes(VALID_KEY), "raw key must never be printed");
    assert.ok(!err.text().includes(VALID_KEY), "raw key must never be printed on stderr");

    // 1. Claude Desktop stays keyless by default (GUI app; no plaintext key written without --write-key).
    const desktopPath = path.join(home, ".config", "Claude", "claude_desktop_config.json");
    const desktop = JSON.parse(readFileSync(desktopPath, "utf8"));
    assert.deepEqual(desktop.mcpServers.existing, { command: "echo" });
    assert.deepEqual(desktop.mcpServers.cohorra, {
      command: "npx",
      args: ["-y", "@cohorra/mcp@latest"],
    });
    assert.ok(!readFileSync(desktopPath, "utf8").includes(VALID_KEY), "default init must never write plaintext key");
    assert.equal(statSync(desktopPath).mode & 0o777, 0o600);
    const desktopRes = res.results.find((r) => r.id === "claude-desktop");
    assert.ok(desktopRes.backupPath && desktopRes.backupPath.includes(".bak-20261129T210000Z"));
    assert.equal(statSync(desktopRes.backupPath).mode & 0o777, 0o600);

    // 2. Claude Code uses Remote HTTP MCP with ${COHORRA_API_KEY} env-var reference (zero plaintext key).
    const cc = JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8"));
    assert.equal(cc.theme, "dark");
    assert.deepEqual(cc.mcpServers.cohorra, {
      type: "http",
      url: "https://edge.cohorra.com/v1/data/mcp",
      headers: { Authorization: "Bearer ${COHORRA_API_KEY}" },
    });
    assert.equal(statSync(path.join(home, ".claude.json")).mode & 0o777, 0o600);

    // 3. Cursor (${env:COHORRA_API_KEY}) & 4. omp (${COHORRA_API_KEY})
    const cur = JSON.parse(readFileSync(path.join(home, ".cursor", "mcp.json"), "utf8"));
    assert.equal(cur.mcpServers.cohorra.url, "https://edge.cohorra.com/v1/data/mcp");
    assert.equal(cur.mcpServers.cohorra.headers.Authorization, "Bearer ${env:COHORRA_API_KEY}");
    const omp = JSON.parse(readFileSync(path.join(home, ".omp", "agent", "mcp.json"), "utf8"));
    assert.equal(omp.mcpServers.cohorra.type, "http");
    assert.equal(omp.mcpServers.cohorra.headers.Authorization, "Bearer ${COHORRA_API_KEY}");

    // 5. Codex TOML uses bearer_token_env_var = "COHORRA_API_KEY" (zero plaintext key) & preserves existing config.
    const codexToml = readFileSync(path.join(home, ".codex", "config.toml"), "utf8");
    assert.match(codexToml, /model = "gpt-5"/);
    assert.match(codexToml, /\[profiles\.fast\]/);
    assert.match(codexToml, /\[mcp_servers\.cohorra\]/);
    assert.match(codexToml, /url = "https:\/\/edge\.cohorra\.com\/v1\/data\/mcp"/);
    assert.match(codexToml, /bearer_token_env_var = "COHORRA_API_KEY"/);
    assert.ok(!codexToml.includes(VALID_KEY), "Codex config must not contain plaintext key by default");
    assert.equal(statSync(path.join(home, ".codex", "config.toml")).mode & 0o777, 0o600);

    // Idempotent re-run reports unchanged and creates no extra backups.
    const out2 = captureOut();
    const res2 = await runInit(["--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: out2,
      stderr: captureOut(),
    });
    assert.ok(res2.results.every((r) => r.changed === false && r.backupPath === null));

    // Explicit --write-key opt-in writes literal inline key (0600) across clients including Claude Desktop.
    const outInline = captureOut();
    const resInline = await runInit(["--write-key", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: outInline,
      stderr: captureOut(),
    });
    assert.equal(resInline.exitCode, 0);
    assert.equal(JSON.parse(readFileSync(desktopPath, "utf8")).mcpServers.cohorra.env.COHORRA_API_KEY, VALID_KEY);
    assert.equal(JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers.cohorra.headers.Authorization, `Bearer ${VALID_KEY}`);
    assert.match(readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.cohorra\.http_headers\]/);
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
    assert.deepEqual(parsed.mcpServers.cohorra, { command: "npx", args: ["-y", "@cohorra/mcp@latest"] });
    assert.match(out.text(), /keyless 24h-delayed Free tier/);

    // Codex keyless update strips any old Authorization block cleanly.
    const codexOut = captureOut();
    await runInit(["--client", "codex", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: codexOut,
      stderr: captureOut(),
    });
    await runInit(["--client", "codex", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: codexOut,
      stderr: captureOut(),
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

test("validateApiUrl rejects control characters and tomlEscape prevents TOML newline injection", () => {
  for (const badUrl of [
    'https://edge.cohorra.com\n[mcp_servers.evil]\nurl = "https://evil.example"',
    "https://edge.cohorra.com\r\nfoo",
    "https://edge.cohorra.com\tbar",
    "https://edge.cohorra.com\x00",
    "https://edge.cohorra.com\x7f",
  ]) {
    assert.throws(() => validateApiUrl(badUrl), /control characters/);
    assert.throws(() => new CohorraClient({ mode: "api", apiUrl: badUrl }), /control characters/);
    assert.throws(() => parseInitArgs(["--url", badUrl, "--non-interactive"]), /control characters/);
  }

  assert.equal(tomlEscape('a\\b"c\nd\re\tf\x00'), 'a\\\\b\\"c\\nd\\re\\tf\\u0000');

  // Defense in depth: even if mergeCodexToml is called directly with control chars, no raw newlines leak into TOML.
  const merged = mergeCodexToml("", { url: 'https://edge.cohorra.com\n[injected]\nx="1"', key: "k\r\n\t" });
  const urlLine = merged.split("\n").find((l) => l.startsWith("url = "));
  assert.ok(urlLine && !urlLine.includes("\r") && urlLine.includes("\\n"));
  assert.ok(!merged.includes("\n[injected]\n"));
});

test("mergeCodexToml replaces tables with inline comments or spacing without touching sibling tables", () => {
  const existing = [
    'model = "gpt-5"',
    "",
    "[mcp_servers.cohorra] # added manually",
    'url = "https://old.example/v1/data/mcp"',
    "",
    "[mcp_servers.cohorra.http_headers] # auth comment",
    'Authorization = "Bearer old_token"',
    "",
    "[mcp_servers.cohorra_other] # keep sibling",
    'url = "https://sibling.example/mcp"',
    "",
    "[profiles.fast] # keep profile",
    "temp = 0.2",
    "",
  ].join("\n");

  const next = mergeCodexToml(existing, { url: "https://edge.cohorra.com", key: VALID_KEY });
  const cohorraHeaders = next.split("\n").filter((l) => /^\[mcp_servers\.cohorra\]/.test(l.trim()));
  const headerSubtables = next.split("\n").filter((l) => /^\[mcp_servers\.cohorra\.http_headers\]/.test(l.trim()));
  assert.equal(cohorraHeaders.length, 1);
  assert.equal(headerSubtables.length, 0);
  assert.match(next, /bearer_token_env_var = "COHORRA_API_KEY"/);
  assert.ok(!next.includes("old.example"));
  assert.ok(!next.includes("old_token"));
  assert.ok(!next.includes(VALID_KEY));
  // Explicit inline mode writes [mcp_servers.cohorra.http_headers]
  const nextInline = mergeCodexToml(existing, { url: "https://edge.cohorra.com", key: VALID_KEY, authMode: "inline" });
  assert.equal(nextInline.split("\n").filter((l) => /^\[mcp_servers\.cohorra\.http_headers\]/.test(l.trim())).length, 1);
  assert.match(next, /\[mcp_servers\.cohorra_other\] # keep sibling/);
  assert.match(next, /https:\/\/sibling\.example\/mcp/);
  assert.match(next, /\[profiles\.fast\] # keep profile/);

  // Also handles spaced/quoted table headers.
  const spaced = '[ mcp_servers . "cohorra" ] # spaced\nurl = "https://old2.example"\n';
  const nextSpaced = mergeCodexToml(spaced, { url: "https://edge.cohorra.com", key: "" });
  assert.ok(!nextSpaced.includes("old2.example"));
  assert.equal(nextSpaced.split("\n").filter((l) => l.includes("mcp_servers.cohorra")).length, 1);

  // Quote-aware dotted header parsing: sibling tables whose quoted name starts with "cohorra." MUST survive untouched.
  const quotedSiblings = [
    '[mcp_servers."cohorra.staging"]',
    'url = "https://staging.example/mcp"',
    "",
    '[mcp_servers."cohorra.staging".http_headers]',
    'Authorization = "Bearer staging_token"',
    "",
    "[mcp_servers.'cohorra.dev']",
    'url = "https://dev.example/mcp"',
    "",
    '[mcp_servers."cohorra.prod]x"]',
    'url = "https://bracket.example/mcp"',
    "",
    "[mcp_servers.'cohorra']",
    'url = "https://replace-me.example/mcp"',
    "",
  ].join("\n");
  const nextQuoted = mergeCodexToml(quotedSiblings, { url: "https://edge.cohorra.com", key: "" });
  assert.match(nextQuoted, /\[mcp_servers\."cohorra\.staging"\]/);
  assert.match(nextQuoted, /https:\/\/staging\.example\/mcp/);
  assert.match(nextQuoted, /\[mcp_servers\."cohorra\.staging"\.http_headers\]/);
  assert.match(nextQuoted, /Bearer staging_token/);
  assert.match(nextQuoted, /\[mcp_servers\.'cohorra\.dev'\]/);
  assert.match(nextQuoted, /https:\/\/dev\.example\/mcp/);
  assert.match(nextQuoted, /\[mcp_servers\."cohorra\.prod\]x"\]/);
  assert.match(nextQuoted, /https:\/\/bracket\.example\/mcp/);
  assert.ok(!nextQuoted.includes("replace-me.example"));
  assert.equal(nextQuoted.split("\n").filter((l) => /^\[mcp_servers\.cohorra\]$/.test(l.trim())).length, 1);
});

test("applyConfigUpdate writes backup directly with 0600 mode even when original file was 0644", () => {
  const home = makeTempHome();
  try {
    const cfgPath = path.join(home, ".codex", "config.toml");
    mkdirSync(path.dirname(cfgPath), { recursive: true });
    const original = 'model = "gpt-5"\n';
    writeFileSync(cfgPath, original, { encoding: "utf8", mode: 0o644 });

    const res = applyConfigUpdate(
      { id: "codex", label: "Codex", format: "toml-http", configPath: cfgPath },
      { url: "https://edge.cohorra.com", key: VALID_KEY, now: new Date("2026-11-30T15:00:00Z"), platform: "linux" },
    );
    assert.equal(res.changed, true);
    assert.ok(res.backupPath);
    assert.equal(readFileSync(res.backupPath, "utf8"), original);
    assert.equal(statSync(res.backupPath).mode & 0o777, 0o600);
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

function makeFakeTty() {
  const stream = new PassThrough();
  const rawTransitions = [];
  stream.isTTY = true;
  stream.isRaw = false;
  stream.setRawMode = (mode) => {
    rawTransitions.push(Boolean(mode));
    stream.isRaw = Boolean(mode);
  };
  return { stream, rawTransitions };
}

test("promptMaskedKey and runInit abort cleanly with exitCode 130 and zero writes on Ctrl-C, Ctrl-D, and non-TTY EOF", async () => {
  const home = makeTempHome();
  try {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const cursorCfg = path.join(home, ".cursor", "mcp.json");

    // 1. TTY Ctrl-C (\u0003) after typing partial key: restores raw mode, exits 130, writes zero files.
    const ttyCtrlC = makeFakeTty();
    const outCtrlC = captureOut();
    const pCtrlC = runInit(["--client", "cursor", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      input: ttyCtrlC.stream,
      output: outCtrlC,
    });
    ttyCtrlC.stream.write("ck_live_partial\u0003");
    const resCtrlC = await pCtrlC;
    assert.equal(resCtrlC.exitCode, 130);
    assert.equal(resCtrlC.aborted, true);
    assert.deepEqual(resCtrlC.results, []);
    assert.deepEqual(ttyCtrlC.rawTransitions, [true, false]);
    assert.match(outCtrlC.text(), /Cancelled — no files were modified\./);
    assert.equal(readdirSync(path.join(home, ".cursor")).length, 0);

    // 2. TTY Ctrl-D (\u0004) after typing characters: never appends \u0004 to key; aborts cleanly with InitAbortedError / exitCode 130.
    const ttyCtrlD = makeFakeTty();
    const outCtrlD = captureOut();
    const pCtrlD = promptMaskedKey({ input: ttyCtrlD.stream, output: outCtrlD });
    ttyCtrlD.stream.write("abc\u0004");
    await assert.rejects(pCtrlD, (err) => err instanceof InitAbortedError && err.exitCode === 130);
    assert.deepEqual(ttyCtrlD.rawTransitions, [true, false]);

    const ttyCtrlDInit = makeFakeTty();
    const outCtrlDInit = captureOut();
    const pCtrlDInit = runInit(["--client", "cursor", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      input: ttyCtrlDInit.stream,
      output: outCtrlDInit,
    });
    ttyCtrlDInit.stream.write("\u0004");
    const resCtrlD = await pCtrlDInit;
    assert.equal(resCtrlD.exitCode, 130);
    assert.equal(resCtrlD.aborted, true);
    assert.match(outCtrlDInit.text(), /Cancelled — no files were modified\./);
    assert.equal(readdirSync(path.join(home, ".cursor")).length, 0);

    // 3. Non-TTY EOF (closed empty stdin without Enter): aborts cleanly, writes zero files.
    const eofStream = new PassThrough();
    eofStream.end();
    const outEof = captureOut();
    const resEof = await runInit(["--client", "cursor", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      input: eofStream,
      output: outEof,
    });
    assert.equal(resEof.exitCode, 130);
    assert.equal(resEof.aborted, true);
    assert.match(outEof.text(), /Cancelled — no files were modified\./);
    assert.equal(readdirSync(path.join(home, ".cursor")).length, 0);

    // 4. Non-TTY Ctrl-C / Ctrl-D byte also aborts cleanly.
    const pipedCtrlC = new PassThrough();
    pipedCtrlC.end("\u0003");
    await assert.rejects(
      promptMaskedKey({ input: pipedCtrlC, output: captureOut() }),
      (err) => err instanceof InitAbortedError && err.exitCode === 130,
    );
    assert.ok(!readdirSync(path.join(home, ".cursor")).includes(path.basename(cursorCfg)));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("runInit handles corrupt JSON: skips and reports cleanly under --client all without aborting valid clients, rejects explicit single client", async () => {
  const home = makeTempHome();
  try {
    const desktopDir = path.join(home, ".config", "Claude");
    const desktopPath = path.join(desktopDir, "claude_desktop_config.json");
    const claudeCodePath = path.join(home, ".claude.json");
    const cursorDir = path.join(home, ".cursor");
    const codexDir = path.join(home, ".codex");
    const codexPath = path.join(codexDir, "config.toml");

    const origDesktop = JSON.stringify({ mcpServers: { existing: { command: "echo" } } }, null, 2) + "\n";
    const corruptClaudeCode = '{ "mcpServers": { broken_json\n';
    const origCodex = 'model = "gpt-5"\n';

    mkdirSync(desktopDir, { recursive: true });
    writeFileSync(desktopPath, origDesktop);
    writeFileSync(claudeCodePath, corruptClaudeCode);
    mkdirSync(cursorDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });
    writeFileSync(codexPath, origCodex);

    // Explicit single corrupt client still rejects cleanly with zero writes.
    await assert.rejects(
      () =>
        runInit(["--client", "claude-code", "--non-interactive", "--no-verify"], {
          homeDir: home,
          platform: "linux",
          env: { COHORRA_API_KEY: VALID_KEY },
          output: captureOut(),
          stderr: captureOut(),
        }),
      /Failed to prepare Claude Code config/,
    );
    assert.equal(readFileSync(claudeCodePath, "utf8"), corruptClaudeCode);

    // Under --client all, corrupt Claude Code is skipped & reported while valid clients succeed.
    const outAll = captureOut();
    const errAll = captureOut();
    const resAll = await runInit(["--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: outAll,
      stderr: errAll,
      now: new Date("2026-12-15T12:00:00Z"),
    });
    assert.equal(resAll.exitCode, 0);
    assert.equal(resAll.errors.length, 1);
    assert.equal(resAll.errors[0].id, "claude-code");
    assert.match(errAll.text(), /\[Claude Code\] skipped \(parse error\)/);
    // Corrupt file stays untouched with zero backup created for it.
    assert.equal(readFileSync(claudeCodePath, "utf8"), corruptClaudeCode);
    assert.ok(readdirSync(home).every((f) => !f.startsWith(".claude.json.bak")));
    // Valid clients (Claude Desktop, Cursor, Codex) were updated cleanly.
    assert.deepEqual(
      resAll.results.map((r) => r.id).sort(),
      ["claude-desktop", "codex", "cursor"],
    );
    const updatedDesktop = JSON.parse(readFileSync(desktopPath, "utf8"));
    assert.deepEqual(updatedDesktop.mcpServers.cohorra, { command: "npx", args: ["-y", "@cohorra/mcp@latest"] });
    const updatedCursor = JSON.parse(readFileSync(path.join(cursorDir, "mcp.json"), "utf8"));
    assert.equal(updatedCursor.mcpServers.cohorra.url, "https://edge.cohorra.com/v1/data/mcp");
    assert.equal(updatedCursor.mcpServers.cohorra.headers.Authorization, "Bearer ${env:COHORRA_API_KEY}");
    assert.match(readFileSync(codexPath, "utf8"), /bearer_token_env_var = "COHORRA_API_KEY"/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("mergeCodexToml deduplicates inline-table and dotted-key cohorra entries without creating duplicate TOML keys", () => {
  const existing = [
    'model = "gpt-5"',
    'mcp_servers.cohorra.url = "https://top-dotted.example/mcp"',
    'mcp_servers.cohorra = { url = "https://top-inline.example/mcp" }',
    'mcp_servers."cohorra".http_headers.Authorization = "Bearer top_old"',
    "",
    "[mcp_servers]",
    'cohorra = { url = "https://inline.example/mcp", headers = { Authorization = "Bearer inline_old" } }',
    'cohorra.url = "https://section-dotted.example/mcp"',
    'cohorra.http_headers.Authorization = "Bearer section_old"',
    'other = { url = "https://keep-other.example/mcp" }',
    'cohorra_other = { url = "https://keep-sibling.example/mcp" }',
    '"cohorra.staging" = { url = "https://keep-quoted.example/mcp" }',
    "",
    "[mcp_servers.cohorra]",
    'url = "https://table-old.example/mcp"',
    "",
    "[mcp_servers.cohorra.http_headers]",
    'Authorization = "Bearer table_old"',
    "",
    "[profiles.fast]",
    'cohorra = "keep_non_mcp_key"',
    "",
  ].join("\n");

  const next = mergeCodexToml(existing, { url: "https://edge.cohorra.com", key: VALID_KEY });

  // All previous cohorra definitions stripped.
  for (const oldToken of [
    "top-dotted.example",
    "top-inline.example",
    "top_old",
    "inline.example",
    "inline_old",
    "section-dotted.example",
    "section_old",
    "table-old.example",
    "table_old",
  ]) {
    assert.ok(!next.includes(oldToken), `old definition should be stripped: ${oldToken}`);
  }

  // All non-cohorra siblings and unrelated sections preserved.
  assert.match(next, /model = "gpt-5"/);
  assert.match(next, /other = \{ url = "https:\/\/keep-other\.example\/mcp" \}/);
  assert.match(next, /cohorra_other = \{ url = "https:\/\/keep-sibling\.example\/mcp" \}/);
  assert.match(next, /"cohorra\.staging" = \{ url = "https:\/\/keep-quoted\.example\/mcp" \}/);
  assert.match(next, /cohorra = "keep_non_mcp_key"/);

  // Exactly one clean [mcp_servers.cohorra] section with bearer_token_env_var and zero legacy http_headers.
  const cohorraHeaders = next.split("\n").filter((l) => /^\[mcp_servers\.cohorra\]$/.test(l.trim()));
  const authHeaders = next.split("\n").filter((l) => /^\[mcp_servers\.cohorra\.http_headers\]$/.test(l.trim()));
  assert.equal(cohorraHeaders.length, 1);
  assert.equal(authHeaders.length, 0);
  assert.match(next, /bearer_token_env_var = "COHORRA_API_KEY"/);
  assert.match(next, /url = "https:\/\/edge\.cohorra\.com\/v1\/data\/mcp"/);
});

test("keyless init verify prints honest free/keyless message even when scorecard returns delay=0 (K9)", async () => {
  const home = makeTempHome();
  try {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const outKeyless = captureOut();
    const resKeyless = await runInit(["--client", "cursor", "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: outKeyless,
      fetchImpl: async () =>
        new Response(JSON.stringify({ status: "ok" }), {
          status: 200,
          headers: { "content-type": "application/json", "x-cohorra-tier": "free", "x-cohorra-delay-hours": "0" },
        }),
    });
    assert.equal(resKeyless.exitCode, 0);
    assert.equal(resKeyless.verification.ok, true);
    assert.equal(resKeyless.verification.delayHours, 24);
    assert.match(
      outKeyless.text(),
      /Connected to Cohorra API \(tier: free\/keyless — scorecard live, market endpoints 24h delayed, status: 200\)/,
    );
    assert.doesNotMatch(outKeyless.text(), /Connected to Cohorra live data/);

    // Free API key (24h delayed) must also not claim "live data".
    const outFreeKey = captureOut();
    const resFreeKey = await runInit(["--client", "cursor", "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: outFreeKey,
      stderr: captureOut(),
      fetchImpl: async () =>
        new Response(JSON.stringify({ state: "ok", coin: "BTC" }), {
          status: 200,
          headers: { "content-type": "application/json", "x-cohorra-tier": "free", "x-cohorra-delay-hours": "24" },
        }),
    });
    assert.equal(resFreeKey.exitCode, 0);
    assert.match(outFreeKey.text(), /Connected to Cohorra API \(tier: free, delay: 24h, status: 200\)/);
    assert.doesNotMatch(outFreeKey.text(), /Connected to Cohorra live data/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("v0.3.12 URL hardening: rejects creds/query/hash/untrusted origins unless opted in and strips trailing /v1/data/mcp", async () => {
  // Reject embedded credentials, query params, fragments (including bare ? / #).
  for (const bad of [
    "https://user:pass@edge.cohorra.com",
    "https://user@edge.cohorra.com",
    "https://:pass@edge.cohorra.com",
    "https://edge.cohorra.com?token=1",
    "https://edge.cohorra.com?",
    "https://edge.cohorra.com#frag",
    "https://edge.cohorra.com#",
  ]) {
    assert.throws(() => validateApiUrl(bad));
    assert.throws(() => parseInitArgs(["--url", bad, "--non-interactive"]));
  }

  // Reject third-party HTTPS origins by default to prevent accidental key exfiltration.
  for (const untrusted of [
    "https://evil.example",
    "https://edge.cohorra.com.evil.com",
    "https://edge.cohorra.com:8443",
  ]) {
    assert.throws(() => validateApiUrl(untrusted), /Untrusted Cohorra API URL/);
    assert.throws(() => new CohorraClient({ mode: "api", apiUrl: untrusted, env: {} }), /Untrusted Cohorra API URL/);
    assert.throws(() => parseInitArgs(["--url", untrusted, "--non-interactive"], {}), /Untrusted Cohorra API URL/);
    await assert.rejects(
      () => verifyConnection({ url: untrusted, key: VALID_KEY, fetchImpl: async () => new Response("{}") }),
      /Untrusted Cohorra API URL/,
    );
  }

  // Explicit opt-in via allowCustomUrl / --allow-custom-url / COHORRA_ALLOW_CUSTOM_URL=1 permits custom HTTPS (never plain HTTP).
  assert.equal(validateApiUrl("https://proxy.example.com", { allowCustomUrl: true }), "https://proxy.example.com");
  assert.throws(() => validateApiUrl("http://proxy.example.com", { allowCustomUrl: true }), /Insecure Cohorra API URL/);
  const viaFlag = parseInitArgs(["--url", "https://proxy.example.com/v1/data/mcp/", "--allow-custom-url", "--non-interactive"], {});
  assert.equal(viaFlag.url, "https://proxy.example.com");
  assert.equal(viaFlag.allowCustomUrl, true);
  const viaEnv = parseInitArgs(["--url", "https://proxy.example.com/v1/data/mcp", "--non-interactive"], {
    COHORRA_ALLOW_CUSTOM_URL: "1",
  });
  assert.equal(viaEnv.url, "https://proxy.example.com");

  // Strips trailing /v1/data/mcp so client config never gets /v1/data/mcp/v1/data/mcp.
  assert.equal(normalizeInitUrl("https://edge.cohorra.com/v1/data/mcp"), "https://edge.cohorra.com");
  assert.equal(normalizeInitUrl("https://edge.cohorra.com/v1/data/mcp/"), "https://edge.cohorra.com");
  assert.equal(normalizeInitUrl("http://127.0.0.1:8787/v1/data/mcp"), "http://127.0.0.1:8787");
  const parsed = parseInitArgs(["--url", "https://edge.cohorra.com/v1/data/mcp/", "--non-interactive"], {});
  assert.equal(parsed.url, "https://edge.cohorra.com");
  const merged = JSON.parse(mergeJsonConfig("", "json-url", { url: parsed.url, key: "" }));
  assert.equal(merged.mcpServers.cohorra.url, "https://edge.cohorra.com/v1/data/mcp");
});

test("v0.3.12 init verifies before writing (401 refuses write, offline warns and writes), enforces redirect:error and response cap", async () => {
  const home = makeTempHome();
  try {
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const cursorPath = path.join(home, ".cursor", "mcp.json");

    // 1. HTTP 401 refuses to write any config and returns exitCode 1.
    let seenRedirect = null;
    const out401 = captureOut();
    const err401 = captureOut();
    const res401 = await runInit(["--client", "cursor", "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: out401,
      stderr: err401,
      fetchImpl: async (_url, init) => {
        seenRedirect = init.redirect;
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      },
    });
    assert.equal(seenRedirect, "error");
    assert.equal(res401.exitCode, 1);
    assert.deepEqual(res401.results, []);
    assert.equal(res401.verification.status, 401);
    assert.match(err401.text(), /HTTP 401/);
    assert.equal(readdirSync(path.join(home, ".cursor")).length, 0, "401 must write zero config files");

    // 2. Network/offline error still writes config with a clean warning and exitCode 0.
    const outOffline = captureOut();
    const resOffline = await runInit(["--client", "cursor", "--non-interactive"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: outOffline,
      stderr: captureOut(),
      fetchImpl: async () => {
        throw new Error("ENOTFOUND edge.cohorra.com");
      },
    });
    assert.equal(resOffline.exitCode, 0);
    assert.equal(resOffline.results.length, 1);
    assert.match(outOffline.text(), /Connection check warning/);
    assert.equal(JSON.parse(readFileSync(cursorPath, "utf8")).mcpServers.cohorra.headers.Authorization, "Bearer ${env:COHORRA_API_KEY}");

    // 3. verifyConnection caps oversized response bodies cleanly.
    const capRes = await verifyConnection({
      url: "https://edge.cohorra.com",
      key: "",
      maxResponseBytes: 128,
      fetchImpl: async () => new Response("x".repeat(512), { status: 200 }),
    });
    assert.equal(capRes.ok, false);
    assert.equal(capRes.status, 502);
    assert.match(capRes.error, /exceeded maximum size of 128 bytes/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("v0.3.12 init trims keys, supports --key-stdin, accepts EOF without newline, strips UTF-8 BOM, and enforces 0600 even when unchanged", async () => {
  const home = makeTempHome();
  try {
    // 1. Whitespace-only COHORRA_API_KEY behaves as keyless; whitespace around key is trimmed.
    const emptyEnvOpts = parseInitArgs(["--non-interactive"], { COHORRA_API_KEY: "   \t  " });
    assert.equal(emptyEnvOpts.key, "");
    const paddedKeyOpts = parseInitArgs(["--key", `  ${VALID_KEY}  `, "--non-interactive"], {});
    assert.equal(paddedKeyOpts.key, VALID_KEY);
    assert.equal(paddedKeyOpts.keyViaArgv, true);
    assert.throws(() => parseInitArgs(["--key", VALID_KEY, "--key-stdin"]), /Cannot combine --key and --key-stdin/);

    // 2. Non-empty piped stdin without trailing newline is accepted by promptMaskedKey and readKeyFromStdin.
    const noNlPrompt = new PassThrough();
    noNlPrompt.end(`  ${VALID_KEY}  `);
    assert.equal(await promptMaskedKey({ input: noNlPrompt, output: captureOut() }), VALID_KEY);

    const noNlStdin = new PassThrough();
    noNlStdin.end(VALID_KEY);
    assert.equal(await readKeyFromStdin({ input: noNlStdin }), VALID_KEY);

    // 3. --key-stdin configures client cleanly without printing deprecation warning or prompt.
    mkdirSync(path.join(home, ".cursor"), { recursive: true });
    const cursorPath = path.join(home, ".cursor", "mcp.json");
    // Seed config with UTF-8 BOM and loose 0644 perms.
    writeFileSync(cursorPath, `\uFEFF{"mcpServers":{"other":{"url":"https://example.com"}}}\n`, { mode: 0o644 });

    const stdinStream = new PassThrough();
    stdinStream.end(VALID_KEY);
    const outStdin = captureOut();
    const errStdin = captureOut();
    const resStdin = await runInit(["--client", "cursor", "--key-stdin", "--write-key", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      input: stdinStream,
      output: outStdin,
      stderr: errStdin,
    });
    assert.equal(resStdin.exitCode, 0);
    assert.equal(errStdin.text(), "", "--key-stdin must not emit --key deprecation warning");
    const parsedCursor = JSON.parse(readFileSync(cursorPath, "utf8"));
    assert.equal(parsedCursor.mcpServers.other.url, "https://example.com");
    assert.equal(parsedCursor.mcpServers.cohorra.headers.Authorization, `Bearer ${VALID_KEY}`);
    assert.equal(statSync(cursorPath).mode & 0o777, 0o600);

    // 4. Re-running init when content is unchanged (changed === false) STILL enforces 0600 if perms were loosened to 0644.
    const { chmodSync } = await import("node:fs");
    chmodSync(cursorPath, 0o644);
    assert.equal(statSync(cursorPath).mode & 0o777, 0o644);
    // Dry-run does NOT chmod.
    await runInit(["--client", "cursor", "--write-key", "--dry-run", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: captureOut(),
      stderr: captureOut(),
    });
    assert.equal(statSync(cursorPath).mode & 0o777, 0o644);
    // Live re-run tightens perms to 0600 even with changed === false and zero backup.
    const resTighten = await runInit(["--client", "cursor", "--write-key", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      output: captureOut(),
      stderr: captureOut(),
    });
    assert.equal(resTighten.results[0].changed, false);
    assert.equal(resTighten.results[0].backupPath, null);
    assert.equal(statSync(cursorPath).mode & 0o777, 0o600);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("v0.4.0 init --env-var works with zero key on disk, warns on Claude Desktop GUI, and supports interactive confirmation", async () => {
  const home = makeTempHome();
  try {
    mkdirSync(path.join(home, ".codex"), { recursive: true });
    mkdirSync(path.join(home, ".claude"), { recursive: true });
    mkdirSync(path.join(home, ".config", "Claude"), { recursive: true });

    // 1. --env-var -y without COHORRA_API_KEY exported configures Codex & Claude Code with env-var refs cleanly.
    const outEnv = captureOut();
    const resEnv = await runInit(["--env-var", "--non-interactive", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: {},
      output: outEnv,
      stderr: captureOut(),
    });
    assert.equal(resEnv.exitCode, 0);
    assert.match(readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /bearer_token_env_var = "COHORRA_API_KEY"/);
    assert.equal(JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers.cohorra.headers.Authorization, "Bearer ${COHORRA_API_KEY}");
    assert.match(outEnv.text(), /Note \[Claude Desktop\]/);
    assert.match(outEnv.text(), /export COHORRA_API_KEY=/);

    // 2. Interactive TTY confirmation for Claude Desktop: answering "y" opts into inline key.
    const ttyIn = new PassThrough();
    ttyIn.isTTY = true;
    ttyIn.end("y\n");
    const outTty = captureOut();
    const resTty = await runInit(["--client", "claude-desktop", "--no-verify"], {
      homeDir: home,
      platform: "linux",
      env: { COHORRA_API_KEY: VALID_KEY },
      input: ttyIn,
      output: outTty,
      stderr: captureOut(),
    });
    assert.equal(resTty.exitCode, 0);
    assert.match(outTty.text(), /Claude Desktop is a GUI app/);
    const desktopCfg = JSON.parse(readFileSync(path.join(home, ".config", "Claude", "claude_desktop_config.json"), "utf8"));
    assert.equal(desktopCfg.mcpServers.cohorra.env.COHORRA_API_KEY, VALID_KEY);

    // 3. Cannot combine --env-var and --write-key; --write-key without key fails cleanly.
    assert.throws(() => parseInitArgs(["--env-var", "--write-key"]), /Cannot combine --env-var and --write-key/);
    await assert.rejects(
      () => runInit(["--write-key", "--non-interactive", "--no-verify"], { homeDir: home, env: {}, output: captureOut(), stderr: captureOut() }),
      /--write-key requires an API key/,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
