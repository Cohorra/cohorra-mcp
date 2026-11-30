// One-command setup wizard (`npx -y @cohorra/mcp@latest init`) for Claude Desktop, Claude Code,
// Cursor, omp, and Codex. Zero external dependencies (Node stdlib only).

import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateApiUrl } from "./client.js";
import { PACKAGE_VERSION } from "./update.js";

export const DEFAULT_API_URL = "https://edge.cohorra.com";
export const VALID_CLIENTS = ["all", "claude-desktop", "claude-code", "cursor", "codex", "omp"];
const API_KEY_SHAPE = /^ck_live_[A-Za-z0-9_-]{32,64}$/;

export function parseInitArgs(argv, env = process.env) {
  const opts = {
    key: env.COHORRA_API_KEY || "",
    keyExplicit: false,
    client: "all",
    url: env.COHORRA_API_URL || DEFAULT_API_URL,
    dryRun: false,
    nonInteractive: false,
    skipVerify: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--non-interactive" || a === "-y") opts.nonInteractive = true;
    else if (a === "--no-verify") opts.skipVerify = true;
    else if (a === "--key") {
      opts.key = argv[++i] ?? "";
      opts.keyExplicit = true;
    } else if (a === "--client") {
      opts.client = (argv[++i] ?? "").trim().toLowerCase();
    } else if (a === "--url") {
      opts.url = argv[++i] ?? DEFAULT_API_URL;
    } else {
      throw new Error(`Unknown init argument: ${a}`);
    }
  }
  if (!VALID_CLIENTS.includes(opts.client)) {
    throw new Error(`--client must be one of: ${VALID_CLIENTS.join(", ")}`);
  }
  opts.url = validateApiUrl(opts.url);
  if (opts.key && !API_KEY_SHAPE.test(opts.key)) {
    throw new Error("Invalid API key format (expected ck_live_... or empty for keyless 24h-delayed Free tier)");
  }
  return opts;
}

export function clientTargets({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const claudeDesktopFile =
    platform === "darwin"
      ? path.join(homeDir, "Library", "Application Support", "Claude", "claude_desktop_config.json")
      : platform === "win32"
        ? path.join(env.APPDATA || path.join(homeDir, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
        : path.join(homeDir, ".config", "Claude", "claude_desktop_config.json");

  return [
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      format: "json-stdio",
      configPath: claudeDesktopFile,
      detectPaths: [claudeDesktopFile, path.dirname(claudeDesktopFile)],
    },
    {
      id: "claude-code",
      label: "Claude Code",
      format: "json-http",
      configPath: path.join(homeDir, ".claude.json"),
      detectPaths: [path.join(homeDir, ".claude.json"), path.join(homeDir, ".claude")],
    },
    {
      id: "cursor",
      label: "Cursor",
      format: "json-url",
      configPath: path.join(homeDir, ".cursor", "mcp.json"),
      detectPaths: [path.join(homeDir, ".cursor", "mcp.json"), path.join(homeDir, ".cursor")],
    },
    {
      id: "omp",
      label: "omp",
      format: "json-http",
      configPath: path.join(homeDir, ".omp", "agent", "mcp.json"),
      detectPaths: [path.join(homeDir, ".omp", "agent", "mcp.json"), path.join(homeDir, ".omp")],
    },
    {
      id: "codex",
      label: "Codex",
      format: "toml-http",
      configPath: path.join(homeDir, ".codex", "config.toml"),
      detectPaths: [path.join(homeDir, ".codex", "config.toml"), path.join(homeDir, ".codex")],
    },
  ];
}

export function selectTargets(targets, requestedClient) {
  if (requestedClient !== "all") {
    return targets.filter((t) => t.id === requestedClient);
  }
  return targets.filter((t) => t.detectPaths.some((p) => existsSync(p)));
}

function buildJsonEntry(format, { url, key }) {
  const mcpUrl = `${url}/v1/data/mcp`;
  if (format === "json-stdio") {
    const envObj = {};
    if (url !== DEFAULT_API_URL) envObj.COHORRA_API_URL = url;
    if (key) envObj.COHORRA_API_KEY = key;
    const entry = { command: "npx", args: ["-y", "@cohorra/mcp@latest"] };
    if (Object.keys(envObj).length > 0) entry.env = envObj;
    return entry;
  }
  const entry = format === "json-http" ? { type: "http", url: mcpUrl } : { url: mcpUrl };
  if (key) {
    entry.headers = { Authorization: `Bearer ${key}` };
  }
  return entry;
}

export function mergeJsonConfig(existingText, format, { url, key }) {
  let parsed = {};
  if (existingText && existingText.trim().length > 0) {
    const raw = JSON.parse(existingText);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Existing JSON config must be a JSON object");
    }
    parsed = raw;
  }
  const existingServers =
    parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers)
      ? parsed.mcpServers
      : {};
  const next = {
    ...parsed,
    mcpServers: {
      ...existingServers,
      cohorra: buildJsonEntry(format, { url, key }),
    },
  };
  return `${JSON.stringify(next, null, 2)}\n`;
}

export function tomlEscape(str) {
  return String(str)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\x08/g, "\\b")
    .replace(/\f/g, "\\f")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    .replace(/[\x00-\x1f\x7f]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function parseTomlTablePath(trimmed) {
  if (!trimmed.startsWith("[")) return null;
  const isArrayTable = trimmed.startsWith("[[");
  let i = isArrayTable ? 2 : 1;
  const len = trimmed.length;
  const segments = [];

  const skipWs = () => {
    while (i < len && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
  };

  skipWs();
  while (i < len) {
    let seg;
    const ch = trimmed[i];
    if (ch === '"') {
      i++;
      let out = "";
      let closed = false;
      while (i < len) {
        if (trimmed[i] === "\\" && i + 1 < len) {
          out += trimmed[i + 1];
          i += 2;
        } else if (trimmed[i] === '"') {
          i++;
          closed = true;
          break;
        } else {
          out += trimmed[i++];
        }
      }
      if (!closed) return null;
      seg = out;
    } else if (ch === "'") {
      i++;
      const start = i;
      while (i < len && trimmed[i] !== "'") i++;
      if (i >= len) return null;
      seg = trimmed.slice(start, i);
      i++;
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(trimmed[i])) i++;
      if (i === start) return null;
      seg = trimmed.slice(start, i);
    }
    segments.push(seg);
    skipWs();
    if (i < len && trimmed[i] === ".") {
      i++;
      skipWs();
      if (i >= len) return null;
      continue;
    }
    break;
  }

  if (segments.length === 0) return null;
  const close = isArrayTable ? "]]" : "]";
  if (!trimmed.startsWith(close, i)) return null;
  i += close.length;
  skipWs();
  if (i < len && trimmed[i] !== "#") return null;
  return segments;
}

export function mergeCodexToml(existingText, { url, key }) {
  const mcpUrl = `${url}/v1/data/mcp`;
  const lines = (existingText || "").replace(/\r\n/g, "\n").split("\n");
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const headerPath = parseTomlTablePath(trimmed);
    if (headerPath) {
      skipping =
        headerPath.length >= 2 &&
        headerPath[0] === "mcp_servers" &&
        headerPath[1] === "cohorra";
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === "") kept.pop();

  const block = ["[mcp_servers.cohorra]", `url = "${tomlEscape(mcpUrl)}"`];
  if (key) {
    block.push("", "[mcp_servers.cohorra.http_headers]", `Authorization = "Bearer ${tomlEscape(key)}"`);
  }
  if (kept.length > 0) kept.push("");
  return `${[...kept, ...block].join("\n")}\n`;
}

function stampUtc(now = new Date()) {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

function ensurePrivateMode(filePath, platform) {
  if (platform !== "win32") {
    chmodSync(filePath, 0o600);
  }
}

export function applyConfigUpdate(target, { url, key, dryRun = false, now = new Date(), platform = process.platform }) {
  const existed = existsSync(target.configPath);
  const existingText = existed ? readFileSync(target.configPath, "utf8") : "";
  const nextText =
    target.format === "toml-http"
      ? mergeCodexToml(existingText, { url, key })
      : mergeJsonConfig(existingText, target.format, { url, key });
  const changed = nextText !== existingText;
  let backupPath = null;

  if (!dryRun && changed) {
    const dir = path.dirname(target.configPath);
    mkdirSync(dir, { recursive: true });
    if (existed) {
      backupPath = `${target.configPath}.bak-${stampUtc(now)}`;
      writeFileSync(backupPath, existingText, { encoding: "utf8", mode: 0o600 });
      ensurePrivateMode(backupPath, platform);
    }
    const tmpPath = path.join(dir, `.${path.basename(target.configPath)}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
    try {
      writeFileSync(tmpPath, nextText, { encoding: "utf8", mode: 0o600 });
      ensurePrivateMode(tmpPath, platform);
      renameSync(tmpPath, target.configPath);
    } catch (err) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors on failed write
      }
      throw err;
    }
  }

  return {
    id: target.id,
    label: target.label,
    configPath: target.configPath,
    existed,
    changed,
    backupPath,
    dryRun,
  };
}

export async function promptMaskedKey({ input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve) => {
    output.write("Enter COHORRA_API_KEY (or press Enter for keyless 24h-delayed Free tier): ");
    if (!input.isTTY) {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl !== -1) {
          input.off("data", onData);
          input.pause();
          resolve(buf.slice(0, nl).trim());
        }
      };
      input.on("data", onData);
      input.once("end", () => resolve(buf.trim()));
      input.resume();
      return;
    }

    let value = "";
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    const finish = (val) => {
      input.off("data", onKey);
      input.setRawMode(Boolean(wasRaw));
      input.pause();
      output.write("\n");
      resolve(val.trim());
    };
    const onKey = (buf) => {
      const ch = buf.toString("utf8");
      if (ch === "\r" || ch === "\n") {
        finish(value);
      } else if (ch === "\u0003") {
        finish("");
      } else if (ch === "\u007f" || ch === "\b") {
        if (value.length > 0) {
          value = value.slice(0, -1);
          output.write("\b \b");
        }
      } else {
        value += ch;
        output.write("*".repeat(ch.length));
      }
    };
    input.on("data", onKey);
  });
}

export async function verifyConnection({ url, key, fetchImpl = globalThis.fetch, timeoutMs = 4000 }) {
  const endpoint = key ? `${url}/v1/data/hl/levels?coin=BTC&hours=1` : `${url}/v1/data/scorecard`;
  const headers = { accept: "application/json", "user-agent": `cohorra-mcp-init/${PACKAGE_VERSION}` };
  if (key) headers.authorization = `Bearer ${key}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, { method: "GET", headers, signal: controller.signal });
    const tier = res.headers?.get?.("x-cohorra-tier") || (key ? "authenticated" : "free");
    const delay = res.headers?.get?.("x-cohorra-delay-hours") || (key ? "0" : "24");
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      tier,
      delayHours: Number(delay) || 0,
      scorecardStatus: body?.status ?? null,
      endpoint,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      tier: key ? "unknown" : "free",
      delayHours: key ? 0 : 24,
      error: err?.name === "AbortError" ? "timeout" : err?.message ?? String(err),
      endpoint,
    };
  } finally {
    clearTimeout(timer);
  }
}

export const INIT_HELP = `cohorra-mcp init — Configure Cohorra MCP for your local AI clients

Usage:
  npx -y @cohorra/mcp@latest init [options]

Options:
  --key <key>            Cohorra API key (ck_live_...); omit for keyless 24h-delayed Free tier
  --client <name>        Target client: all (default), claude-desktop, claude-code, cursor, codex, omp
  --url <url>            Cohorra Data API base URL (default: ${DEFAULT_API_URL})
  --dry-run              Show planned config updates without writing files
  --non-interactive, -y  Do not prompt for an API key
  --no-verify            Skip the live connection verification check
  -h, --help             Show this help
`;

export async function runInit(
  argv,
  {
    homeDir = os.homedir(),
    platform = process.platform,
    env = process.env,
    input = process.stdin,
    output = process.stdout,
    fetchImpl = globalThis.fetch,
    now = new Date(),
  } = {},
) {
  const opts = parseInitArgs(argv, env);
  if (opts.help) {
    output.write(INIT_HELP);
    return { exitCode: 0, results: [], verification: null };
  }

  let apiKey = opts.key;
  if (!opts.nonInteractive && !opts.keyExplicit && !apiKey) {
    apiKey = await promptMaskedKey({ input, output });
    if (apiKey && !API_KEY_SHAPE.test(apiKey)) {
      throw new Error("Invalid API key format (expected ck_live_... or empty for keyless 24h-delayed Free tier)");
    }
  }

  const allTargets = clientTargets({ homeDir, platform, env });
  const selected = selectTargets(allTargets, opts.client);
  if (selected.length === 0) {
    output.write(
      `No installed MCP client configs detected under ${homeDir}.\n` +
        `Specify one explicitly with --client <claude-desktop|claude-code|cursor|codex|omp>.\n`,
    );
    return { exitCode: 0, results: [], verification: null };
  }

  const results = [];
  for (const target of selected) {
    const r = applyConfigUpdate(target, { url: opts.url, key: apiKey, dryRun: opts.dryRun, now, platform });
    results.push(r);
    const verb = opts.dryRun
      ? r.changed
        ? "would update"
        : "already up to date"
      : r.changed
        ? "updated"
        : "unchanged";
    const bakNote = r.backupPath ? ` (backup: ${r.backupPath})` : "";
    output.write(`[${r.label}] ${verb}: ${r.configPath}${bakNote}\n`);
  }

  const authLabel = apiKey ? "API key configured (0600 permissions)" : "keyless 24h-delayed Free tier";
  output.write(`Mode: ${authLabel}\n`);

  let verification = null;
  if (!opts.skipVerify) {
    verification = await verifyConnection({ url: opts.url, key: apiKey, fetchImpl });
    if (verification.ok) {
      output.write(
        `Connected to Cohorra live data (tier: ${verification.tier}, delay: ${verification.delayHours}h, status: ${verification.status})\n`,
      );
    } else {
      output.write(
        `Connection check warning (${verification.endpoint}): status=${verification.status ?? verification.error}\n`,
      );
    }
  }

  return { exitCode: 0, results, verification };
}
