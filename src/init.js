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

export class InitAbortedError extends Error {
  constructor(message = "Cancelled by user") {
    super(message);
    this.name = "InitAbortedError";
    this.exitCode = 130;
  }
}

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

function parseTomlDottedKey(str, startIdx) {
  let i = startIdx;
  const len = str.length;
  const segments = [];

  const skipWs = () => {
    while (i < len && (str[i] === " " || str[i] === "\t")) i++;
  };

  skipWs();
  while (i < len) {
    let seg;
    const ch = str[i];
    if (ch === '"') {
      i++;
      let out = "";
      let closed = false;
      while (i < len) {
        if (str[i] === "\\" && i + 1 < len) {
          out += str[i + 1];
          i += 2;
        } else if (str[i] === '"') {
          i++;
          closed = true;
          break;
        } else {
          out += str[i++];
        }
      }
      if (!closed) return null;
      seg = out;
    } else if (ch === "'") {
      i++;
      const start = i;
      while (i < len && str[i] !== "'") i++;
      if (i >= len) return null;
      seg = str.slice(start, i);
      i++;
    } else {
      const start = i;
      while (i < len && /[A-Za-z0-9_-]/.test(str[i])) i++;
      if (i === start) return null;
      seg = str.slice(start, i);
    }
    segments.push(seg);
    skipWs();
    if (i < len && str[i] === ".") {
      i++;
      skipWs();
      if (i >= len) return null;
      continue;
    }
    break;
  }

  if (segments.length === 0) return null;
  return { segments, nextIdx: i };
}

function parseTomlTablePath(trimmed) {
  if (!trimmed.startsWith("[")) return null;
  const isArrayTable = trimmed.startsWith("[[");
  const parsed = parseTomlDottedKey(trimmed, isArrayTable ? 2 : 1);
  if (!parsed) return null;
  let i = parsed.nextIdx;
  const len = trimmed.length;
  const close = isArrayTable ? "]]" : "]";
  if (!trimmed.startsWith(close, i)) return null;
  i += close.length;
  while (i < len && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
  if (i < len && trimmed[i] !== "#") return null;
  return parsed.segments;
}

function parseTomlAssignment(trimmed) {
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("[")) return null;
  const parsed = parseTomlDottedKey(trimmed, 0);
  if (!parsed) return null;
  let i = parsed.nextIdx;
  const len = trimmed.length;
  while (i < len && (trimmed[i] === " " || trimmed[i] === "\t")) i++;
  if (i >= len || trimmed[i] !== "=") return null;
  return { keyPath: parsed.segments, rhs: trimmed.slice(i + 1) };
}

function advanceTomlValueState(segment, state) {
  let i = 0;
  const len = segment.length;
  while (i < len) {
    if (state.tripleQuote === '"""') {
      if (segment[i] === "\\" && i + 1 < len) {
        i += 2;
      } else if (segment.startsWith('"""', i)) {
        state.tripleQuote = null;
        i += 3;
      } else {
        i++;
      }
      continue;
    }
    if (state.tripleQuote === "'''") {
      if (segment.startsWith("'''", i)) {
        state.tripleQuote = null;
        i += 3;
      } else {
        i++;
      }
      continue;
    }
    const ch = segment[i];
    if (ch === "#") break;
    if (segment.startsWith('"""', i)) {
      state.tripleQuote = '"""';
      i += 3;
    } else if (segment.startsWith("'''", i)) {
      state.tripleQuote = "'''";
      i += 3;
    } else if (ch === '"') {
      i++;
      while (i < len) {
        if (segment[i] === "\\" && i + 1 < len) {
          i += 2;
        } else if (segment[i] === '"') {
          i++;
          break;
        } else {
          i++;
        }
      }
    } else if (ch === "'") {
      i++;
      while (i < len && segment[i] !== "'") i++;
      if (i < len) i++;
    } else if (ch === "{" || ch === "[") {
      state.depth += 1;
      i++;
    } else if (ch === "}" || ch === "]") {
      if (state.depth > 0) state.depth -= 1;
      i++;
    } else {
      i++;
    }
  }
  return state.depth > 0 || state.tripleQuote !== null;
}

function isCohorraMcpPath(pathSegments) {
  return pathSegments.length >= 2 && pathSegments[0] === "mcp_servers" && pathSegments[1] === "cohorra";
}

export function mergeCodexToml(existingText, { url, key }) {
  const mcpUrl = `${url}/v1/data/mcp`;
  const lines = (existingText || "").replace(/\r\n/g, "\n").split("\n");
  const kept = [];
  let currentTable = [];
  let skippingTable = false;
  let skippingValue = false;
  const valueState = { depth: 0, tripleQuote: null };

  for (const line of lines) {
    if (skippingValue) {
      skippingValue = advanceTomlValueState(line, valueState);
      continue;
    }
    const trimmed = line.trim();
    const headerPath = parseTomlTablePath(trimmed);
    if (headerPath) {
      currentTable = headerPath;
      skippingTable = isCohorraMcpPath(headerPath);
      if (!skippingTable) kept.push(line);
      continue;
    }
    if (skippingTable) {
      continue;
    }
    const assign = parseTomlAssignment(trimmed);
    if (assign) {
      const fullPath = [...currentTable, ...assign.keyPath];
      if (isCohorraMcpPath(fullPath)) {
        valueState.depth = 0;
        valueState.tripleQuote = null;
        skippingValue = advanceTomlValueState(assign.rhs, valueState);
        continue;
      }
    }
    kept.push(line);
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

export function prepareConfigUpdate(target, { url, key }) {
  const existed = existsSync(target.configPath);
  const existingText = existed ? readFileSync(target.configPath, "utf8") : "";
  let nextText;
  try {
    nextText =
      target.format === "toml-http"
        ? mergeCodexToml(existingText, { url, key })
        : mergeJsonConfig(existingText, target.format, { url, key });
  } catch (err) {
    throw new Error(`Failed to prepare ${target.label} config (${target.configPath}): ${err?.message ?? err}`);
  }
  return {
    target,
    existed,
    existingText,
    nextText,
    changed: nextText !== existingText,
  };
}

export function commitConfigUpdate(plan, { dryRun = false, now = new Date(), platform = process.platform } = {}) {
  const { target, existed, existingText, nextText, changed } = plan;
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

export function applyConfigUpdate(target, { url, key, dryRun = false, now = new Date(), platform = process.platform }) {
  const plan = prepareConfigUpdate(target, { url, key });
  return commitConfigUpdate(plan, { dryRun, now, platform });
}

export async function promptMaskedKey({ input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    output.write("Enter COHORRA_API_KEY (or press Enter for keyless 24h-delayed Free tier): ");
    let settled = false;

    if (!input.isTTY) {
      let buf = "";
      const cleanup = () => {
        input.off("data", onData);
        input.off("end", onEnd);
        input.pause?.();
      };
      const onData = (chunk) => {
        if (settled) return;
        const s = chunk.toString("utf8");
        if (s.includes("\u0003") || s.includes("\u0004")) {
          settled = true;
          cleanup();
          output.write("\n");
          reject(new InitAbortedError("Cancelled by user"));
          return;
        }
        buf += s;
        const nl = buf.search(/[\r\n]/);
        if (nl !== -1) {
          settled = true;
          cleanup();
          resolve(buf.slice(0, nl).trim());
        }
      };
      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        output.write("\n");
        reject(new InitAbortedError("Cancelled (EOF)"));
      };
      input.on("data", onData);
      input.once("end", onEnd);
      input.resume?.();
      return;
    }

    let value = "";
    const wasRaw = input.isRaw;
    input.setRawMode?.(true);
    input.resume?.();

    const cleanup = () => {
      input.off("data", onKey);
      input.off("end", onEnd);
      input.setRawMode?.(Boolean(wasRaw));
      input.pause?.();
      output.write("\n");
    };
    const finish = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val.trim());
    };
    const abort = (reason) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new InitAbortedError(reason));
    };
    const onEnd = () => abort("Cancelled (EOF)");
    const onKey = (buf) => {
      if (settled) return;
      const chunk = buf.toString("utf8");
      for (const ch of chunk) {
        if (ch === "\u0003" || ch === "\u0004") {
          abort("Cancelled by user");
          return;
        }
        if (ch === "\r" || ch === "\n") {
          finish(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value.length > 0) {
            value = value.slice(0, -1);
            output.write("\b \b");
          }
          continue;
        }
        if (ch.charCodeAt(0) >= 0x20) {
          value += ch;
          output.write("*");
        }
      }
    };
    input.on("data", onKey);
    input.once("end", onEnd);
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
      tier: key ? tier : "free",
      delayHours: key ? Number(delay) || 0 : 24,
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
    try {
      apiKey = await promptMaskedKey({ input, output });
    } catch (err) {
      if (err instanceof InitAbortedError) {
        output.write("Cancelled — no files were modified.\n");
        return { exitCode: 130, aborted: true, results: [], verification: null };
      }
      throw err;
    }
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

  // Pre-validate and prepare all selected targets in memory before modifying any file on disk.
  const plans = selected.map((target) => prepareConfigUpdate(target, { url: opts.url, key: apiKey }));

  const results = [];
  for (const plan of plans) {
    const r = commitConfigUpdate(plan, { dryRun: opts.dryRun, now, platform });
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
      if (!apiKey) {
        output.write(
          `Connected to Cohorra API (tier: free/keyless — scorecard live, market endpoints 24h delayed, status: ${verification.status})\n`,
        );
      } else if (verification.delayHours > 0) {
        output.write(
          `Connected to Cohorra API (tier: ${verification.tier}, delay: ${verification.delayHours}h, status: ${verification.status})\n`,
        );
      } else {
        output.write(
          `Connected to Cohorra live data (tier: ${verification.tier}, delay: ${verification.delayHours}h, status: ${verification.status})\n`,
        );
      }
    } else {
      output.write(
        `Connection check warning (${verification.endpoint}): status=${verification.status ?? verification.error}\n`,
      );
    }
  }

  return { exitCode: 0, results, verification };
}
