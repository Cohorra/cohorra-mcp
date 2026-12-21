// Zero-dependency CLI query runner for @cohorra/mcp (`cohorra query <tool>` / `cohorra <alias>`).

import path from "node:path";
import { fileURLToPath } from "node:url";
import { CohorraApiError, CohorraClient, isCustomUrlAllowed } from "./client.js";
import { normalizeInitUrl } from "./init.js";
import { InvalidArgumentsError } from "./sanitize.js";
import { TOOL_SPECS, callTool, summarize } from "./tools.js";
import { PACKAGE_VERSION } from "./update.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURES = path.resolve(__dirname, "..", "fixtures");

export const TOOL_ALIASES = {
  scorecard: "cohorra_scorecard",
  levels: "cohorra_hl_levels",
  "hl-levels": "cohorra_hl_levels",
  positioning: "cohorra_hl_positioning",
  "hl-positioning": "cohorra_hl_positioning",
  cascade: "cohorra_hl_cascade",
  "hl-cascade": "cohorra_hl_cascade",
  funding: "cohorra_funding_forecast",
  "funding-forecast": "cohorra_funding_forecast",
  range: "cohorra_range",
  walls: "cohorra_hl_book_walls",
  "book-walls": "cohorra_hl_book_walls",
  "hl-book-walls": "cohorra_hl_book_walls",
  "order-cost": "cohorra_hl_order_cost",
  "hl-order-cost": "cohorra_hl_order_cost",
  "wallet-groups": "cohorra_hl_wallet_groups",
  "hl-wallet-groups": "cohorra_hl_wallet_groups",
  "dex-funding": "cohorra_dex_funding",
  "cex-context": "cohorra_cex_context",
  options: "cohorra_options_regime",
  "options-regime": "cohorra_options_regime",
  "flow-regime": "cohorra_hl_flow_regime",
  "hl-flow-regime": "cohorra_hl_flow_regime",
  "fill-forecast": "cohorra_hl_fill_forecast",
  "hl-fill-forecast": "cohorra_hl_fill_forecast",
  regime: "cohorra_regime_state",
  "regime-state": "cohorra_regime_state",
  fan: "cohorra_world_fan",
  "world-fan": "cohorra_world_fan",
  "what-if": "cohorra_world_what_if",
  "world-what-if": "cohorra_world_what_if",
  brief: "cohorra_world_brief",
  "world-brief": "cohorra_world_brief",
  xray: "cohorra_world_xray",
  "world-xray": "cohorra_world_xray",
  hedge: "cohorra_world_hedge",
  "world-hedge": "cohorra_world_hedge",
};

const SPEC_BY_NAME = new Map(TOOL_SPECS.map((t) => [t.name, t]));

export function resolveToolName(raw) {
  if (!raw || typeof raw !== "string") return null;
  const key = raw.trim().toLowerCase();
  if (SPEC_BY_NAME.has(key)) return key;
  const dashed = key.replace(/_/g, "-");
  if (Object.hasOwn(TOOL_ALIASES, dashed)) return TOOL_ALIASES[dashed];
  const prefixed = `cohorra_${key.replace(/-/g, "_")}`;
  if (SPEC_BY_NAME.has(prefixed)) return prefixed;
  return null;
}

export function isCliSubcommand(firstArg) {
  if (!firstArg || firstArg.startsWith("-")) return false;
  const cmd = firstArg.toLowerCase();
  return cmd === "query" || cmd === "tools" || resolveToolName(cmd) !== null;
}

function primaryAliasOf(toolName) {
  for (const [alias, target] of Object.entries(TOOL_ALIASES)) {
    if (target === toolName) return alias;
  }
  return toolName;
}

export function formatToolsList() {
  const lines = [
    `cohorra v${PACKAGE_VERSION} — Available CLI data queries (${TOOL_SPECS.length} tools)`,
    "",
    "Usage:",
    "  cohorra <alias|tool> [coin] [--flag value ...] [--json]",
    "  cohorra query <alias|tool> [coin] [--flag value ...] [--json]",
    "",
    "Examples:",
    "  cohorra levels BTC --hours 4",
    "  cohorra range BTC --timeframe 1h --json",
    "  cohorra scorecard",
    "  cohorra what-if --shock-asset BTC --shock-pct -5 --coin ETH",
    "",
    "Tools:",
  ];
  for (const spec of TOOL_SPECS) {
    const alias = primaryAliasOf(spec.name);
    const props = Object.keys(spec.inputSchema?.properties ?? {});
    const req = new Set(spec.inputSchema?.required ?? []);
    const params = props.map((p) => (req.has(p) ? p : `[${p}]`)).join(" ");
    lines.push(`  ${alias.padEnd(16)} (${spec.name})${params ? `  ${params}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function formatToolHelp(spec) {
  const alias = primaryAliasOf(spec.name);
  const props = spec.inputSchema?.properties ?? {};
  const req = new Set(spec.inputSchema?.required ?? []);
  const lines = [
    `${alias} (${spec.name})`,
    spec.description,
    "",
    `Usage: cohorra ${alias}${Object.hasOwn(props, "coin") ? " [coin]" : ""} [options]`,
    "",
    "Tool options:",
  ];
  const entries = Object.entries(props);
  if (entries.length === 0) {
    lines.push("  (no tool-specific arguments)");
  } else {
    for (const [k, def] of entries) {
      const flag = `--${k.replace(/_/g, "-")}`;
      const tags = [];
      if (req.has(k)) tags.push("required");
      if (def.type) tags.push(def.type);
      if (def.default !== undefined) tags.push(`default: ${def.default}`);
      lines.push(`  ${flag.padEnd(24)} (${tags.join(", ")}) ${def.description ?? ""}`);
    }
  }
  lines.push(
    "",
    "Output & connection options:",
    "  --json                   Print structured JSON payload only (pipeable to jq)",
    "  --compact                Print single-line JSON payload only",
    "  --api-url <url>          Cohorra Data API base URL (env: COHORRA_API_URL)",
    "  --allow-custom-url       Opt in to a custom HTTPS --api-url",
    "  --api-key <key>          [deprecated] Bearer key via argv (prefer env: COHORRA_API_KEY)",
    "  --fixtures [dir]         Offline sample fixture mode",
    "  -h, --help               Show this help",
  );
  return `${lines.join("\n")}\n`;
}

function coerceParamValue(paramName, rawVal, propSchema) {
  const expected = propSchema?.type;
  if (expected === "boolean") {
    if (typeof rawVal === "boolean") return rawVal;
    const lower = String(rawVal).trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
    throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be true or false`);
  }
  if (expected === "integer") {
    const s = String(rawVal).trim();
    if (!/^-?\d+$/.test(s)) {
      throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be an integer`);
    }
    const n = Number(s);
    if (!Number.isSafeInteger(n)) {
      throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be a valid integer`);
    }
    return n;
  }
  if (expected === "number") {
    const s = String(rawVal).trim();
    const n = Number(s);
    if (!s || !Number.isFinite(n)) {
      throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be a finite number`);
    }
    return n;
  }
  if (expected === "object") {
    try {
      const parsed = JSON.parse(String(rawVal));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      return parsed;
    } catch {
      throw new InvalidArgumentsError(
        `--${paramName.replace(/_/g, "-")} must be a JSON object (e.g. '{"BTC":0.5,"ETH":0.5}')`,
      );
    }
  }
  if (expected === "array") {
    const trimmed = String(rawVal).trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) throw new Error("not an array");
        return parsed;
      } catch {
        throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be a JSON array`);
      }
    }
    if (propSchema?.items?.type === "string" && trimmed.length > 0) {
      return trimmed
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    }
    throw new InvalidArgumentsError(`--${paramName.replace(/_/g, "-")} must be a JSON array`);
  }
  return String(rawVal);
}

export function parseCliQueryArgs(argv, env = process.env) {
  const args = [...argv];
  if (args.length === 0) {
    return { action: "tools" };
  }
  if (args[0].toLowerCase() === "tools") {
    return { action: "tools" };
  }
  if (args[0].toLowerCase() === "query") {
    args.shift();
    if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
      return { action: "tools" };
    }
  }

  const rawTool = args.shift();
  const toolName = resolveToolName(rawTool);
  if (!toolName) {
    throw new InvalidArgumentsError(
      `Unknown tool or subcommand '${rawTool}'. Run 'cohorra tools' to list all ${TOOL_SPECS.length} tools.`,
    );
  }
  const spec = SPEC_BY_NAME.get(toolName);
  const props = spec.inputSchema?.properties ?? {};
  const propLookup = new Map();
  for (const k of Object.keys(props)) {
    propLookup.set(k.toLowerCase(), k);
    propLookup.set(k.replace(/_/g, "-").toLowerCase(), k);
  }

  const envFixtures = env.COHORRA_FIXTURES_DIR || env.COHORRA_MCP_FIXTURES || "";
  const resolvedEnvFixtures =
    envFixtures === "1" || envFixtures.toLowerCase() === "true" ? DEFAULT_FIXTURES : envFixtures;

  const clientOpts = {
    mode: env.COHORRA_MODE || "api",
    apiUrl: env.COHORRA_API_URL || "https://edge.cohorra.com",
    apiKey: String(env.COHORRA_API_KEY ?? "").trim(),
    apiKeyViaArgv: false,
    allowCustomUrl: isCustomUrlAllowed(env),
    fixturesDir: resolvedEnvFixtures,
    checkUpdates: false,
  };
  const outputOpts = { json: false, compact: false, help: false };
  const toolArgs = {};
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === "-h" || tok === "--help") {
      outputOpts.help = true;
      continue;
    }
    if (tok === "--json") {
      outputOpts.json = true;
      continue;
    }
    if (tok === "--compact") {
      outputOpts.json = true;
      outputOpts.compact = true;
      continue;
    }
    if (tok === "--allow-custom-url") {
      clientOpts.allowCustomUrl = true;
      continue;
    }
    if (tok === "--api-url" || tok.startsWith("--api-url=")) {
      clientOpts.apiUrl = tok.includes("=") ? tok.slice(tok.indexOf("=") + 1) : (args[++i] ?? clientOpts.apiUrl);
      continue;
    }
    if (tok === "--api-key" || tok.startsWith("--api-key=")) {
      clientOpts.apiKey = String(tok.includes("=") ? tok.slice(tok.indexOf("=") + 1) : (args[++i] ?? "")).trim();
      clientOpts.apiKeyViaArgv = true;
      continue;
    }
    if (tok === "--fixtures" || tok.startsWith("--fixtures=")) {
      clientOpts.mode = "fixtures";
      if (tok.includes("=")) {
        clientOpts.fixturesDir = tok.slice(tok.indexOf("=") + 1) || DEFAULT_FIXTURES;
      } else {
        const next = args[i + 1];
        if (next && !next.startsWith("-")) {
          clientOpts.fixturesDir = args[++i];
        } else {
          clientOpts.fixturesDir = DEFAULT_FIXTURES;
        }
      }
      continue;
    }

    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      const rawKey = (eq === -1 ? tok.slice(2) : tok.slice(2, eq)).toLowerCase();
      const paramName = propLookup.get(rawKey);
      if (!paramName) {
        const allowed = Object.keys(props)
          .map((k) => `--${k.replace(/_/g, "-")}`)
          .join(", ");
        throw new InvalidArgumentsError(
          `Unknown option '--${rawKey}' for ${toolName}.${allowed ? ` Allowed: ${allowed}` : ""}`,
        );
      }
      const schema = props[paramName];
      if (eq !== -1) {
        toolArgs[paramName] = coerceParamValue(paramName, tok.slice(eq + 1), schema);
      } else if (schema.type === "boolean") {
        const next = args[i + 1];
        if (next && /^(true|false|1|0|yes|no)$/i.test(next)) {
          toolArgs[paramName] = coerceParamValue(paramName, args[++i], schema);
        } else {
          toolArgs[paramName] = true;
        }
      } else {
        if (i + 1 >= args.length) {
          throw new InvalidArgumentsError(`Option '--${rawKey}' requires a value`);
        }
        toolArgs[paramName] = coerceParamValue(paramName, args[++i], schema);
      }
      continue;
    }

    if (tok.startsWith("-") && !/^-\d/.test(tok)) {
      throw new InvalidArgumentsError(`Unknown option '${tok}' for ${toolName}`);
    }
    positionals.push(tok);
  }

  if (positionals.length > 1) {
    throw new InvalidArgumentsError(`Unexpected extra positional argument '${positionals[1]}'`);
  }
  if (positionals.length === 1) {
    if (Object.hasOwn(props, "coin") && toolArgs.coin === undefined) {
      toolArgs.coin = positionals[0];
    } else if (Object.hasOwn(props, "shock_asset") && toolArgs.shock_asset === undefined) {
      toolArgs.shock_asset = positionals[0];
    } else {
      throw new InvalidArgumentsError(`Tool ${toolName} does not accept a positional argument ('${positionals[0]}')`);
    }
  }

  if (clientOpts.fixturesDir && clientOpts.mode === "api") {
    clientOpts.mode = "fixtures";
  }

  return { action: "query", toolName, spec, toolArgs, clientOpts, outputOpts };
}

export async function runCliQuery(
  argv,
  { env = process.env, stdout = process.stdout, stderr = process.stderr, client: injectedClient = null } = {},
) {
  let parsed;
  try {
    parsed = parseCliQueryArgs(argv, env);
  } catch (err) {
    stderr.write(`cohorra: ${err?.message ?? err}\n`);
    return { exitCode: 2, error: err };
  }

  if (parsed.action === "tools") {
    stdout.write(formatToolsList());
    return { exitCode: 0 };
  }

  if (parsed.outputOpts.help) {
    stdout.write(formatToolHelp(parsed.spec));
    return { exitCode: 0 };
  }

  if (parsed.clientOpts.apiKeyViaArgv) {
    stderr.write(
      "Warning: passing --api-key via command-line arguments is deprecated because it can expose your API key in process lists and shell history. Prefer the COHORRA_API_KEY environment variable.\n",
    );
  }

  let client = injectedClient;
  if (!client) {
    try {
      const opts = { ...parsed.clientOpts };
      if (opts.mode !== "fixtures") {
        opts.apiUrl = normalizeInitUrl(opts.apiUrl, { allowCustomUrl: opts.allowCustomUrl });
      }
      client = new CohorraClient(opts);
    } catch (err) {
      stderr.write(`cohorra: ${err?.message ?? err}\n`);
      return { exitCode: 2, error: err };
    }
  }

  try {
    const res = await callTool(client, parsed.toolName, parsed.toolArgs);
    const data = res.structuredContent;
    if (parsed.outputOpts.json) {
      stdout.write(`${JSON.stringify(data, null, parsed.outputOpts.compact ? 0 : 2)}\n`);
    } else {
      const fixtureBanner = data.sample_fixture ? "[FIXTURE — offline sample data, not live Cohorra API]\n" : "";
      const delayBanner = data.delayed
        ? `[DELAYED ${data.delay_hours ?? 24}h on ${data.tier ?? "free"} tier — historical snapshot; check as_of before comparing]\n`
        : "";
      stdout.write(`${fixtureBanner}${delayBanner}${summarize(parsed.toolName, data)}\n`);
    }
    const notice = client?.consumeUpdateNotice?.() ?? "";
    if (notice) stderr.write(`${notice}\n`);
    return { exitCode: 0, data };
  } catch (err) {
    if (err instanceof InvalidArgumentsError) {
      if (parsed.outputOpts.json) {
        stderr.write(`${JSON.stringify({ error: err.code ?? "invalid_arguments", message: err.message })}\n`);
      } else {
        stderr.write(`cohorra ${primaryAliasOf(parsed.toolName)}: ${err.message}\n`);
      }
      return { exitCode: 2, error: err };
    }
    if (err instanceof CohorraApiError) {
      if (parsed.outputOpts.json) {
        stderr.write(
          `${JSON.stringify({
            error: err.code ?? "api_error",
            status: err.status ?? 500,
            message: err.message,
            ...(err.upgradeUrl ? { upgrade_url: err.upgradeUrl } : {}),
          })}\n`,
        );
      } else {
        stderr.write(`cohorra ${primaryAliasOf(parsed.toolName)}: HTTP ${err.status ?? "?"} (${err.code ?? "error"}): ${err.message}\n`);
      }
      return { exitCode: 1, error: err };
    }
    stderr.write(`cohorra ${primaryAliasOf(parsed.toolName)}: ${err?.message ?? err}\n`);
    return { exitCode: 1, error: err };
  }
}
