#!/usr/bin/env node
// CLI entrypoint for the Cohorra Model Context Protocol (MCP) stdio server and `init` wizard.

import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CohorraClient,
  SERVER_INFO,
  isCliSubcommand,
  isCustomUrlAllowed,
  normalizeInitUrl,
  runCliQuery,
  runInit,
  serveStdio,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURES = path.resolve(__dirname, "..", "fixtures");

function parseArgs(argv) {
  const envFixtures = process.env.COHORRA_FIXTURES_DIR || process.env.COHORRA_MCP_FIXTURES || "";
  const resolvedEnvFixtures =
    envFixtures === "1" || envFixtures.toLowerCase() === "true" ? DEFAULT_FIXTURES : envFixtures;
  const opts = {
    mode: process.env.COHORRA_MODE || "api",
    apiUrl: process.env.COHORRA_API_URL || "https://edge.cohorra.com",
    apiKey: String(process.env.COHORRA_API_KEY ?? "").trim(),
    apiKeyViaArgv: false,
    allowCustomUrl: isCustomUrlAllowed(process.env),
    fixturesDir: resolvedEnvFixtures,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--version" || a === "-v") opts.version = true;
    else if (a === "--allow-custom-url") opts.allowCustomUrl = true;
    else if (a === "--api-url") {
      opts.apiUrl = argv[++i] ?? opts.apiUrl;
    } else if (a === "--api-key") {
      opts.apiKey = String(argv[++i] ?? opts.apiKey).trim();
      opts.apiKeyViaArgv = true;
    } else if (a === "--fixtures") {
      opts.mode = "fixtures";
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        opts.fixturesDir = argv[++i];
      } else {
        opts.fixturesDir = DEFAULT_FIXTURES;
      }
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  if (opts.fixturesDir && opts.mode === "api") {
    opts.mode = "fixtures";
  }
  return opts;
}

const HELP = `${SERVER_INFO.name} v${SERVER_INFO.version} — Cohorra Hyperliquid Data & Forecast MCP Server + CLI

Usage:
  cohorra-mcp init [options]                Configure Claude Desktop, Claude Code, Cursor, omp, Codex (env-var default)
  cohorra-mcp tools                         List all 20 CLI data query commands
  cohorra-mcp query <tool> [coin] [flags]   Run a one-shot data query (--json for raw JSON output)
  cohorra-mcp <alias> [coin] [flags]        Shorthand query (e.g. cohorra levels BTC --hours 4, cohorra scorecard)
  cohorra-mcp [options]                     Run MCP JSON-RPC 2.0 server over stdio

Options:
  --api-url <url>       Cohorra Data API base URL (env: COHORRA_API_URL)
  --allow-custom-url    Opt in to a custom HTTPS --api-url outside https://edge.cohorra.com / loopback
  --api-key <key>       [deprecated] Cohorra API bearer key via argv (prefer env: COHORRA_API_KEY)
  --fixtures [dir]      Offline fixture mode (defaults to bundled sample fixtures)
  -v, --version         Print version
  -h, --help            Show this help
`;

const rawArgs = process.argv.slice(2);

if (rawArgs[0] === "init") {
  runInit(rawArgs.slice(1))
    .then((res) => process.exit(res.exitCode))
    .catch((err) => {
      process.stderr.write(`${SERVER_INFO.name} init: ${err?.message ?? err}\n`);
      process.exit(2);
    });
} else if (isCliSubcommand(rawArgs[0])) {
  runCliQuery(rawArgs)
    .then((res) => process.exit(res.exitCode))
    .catch((err) => {
      process.stderr.write(`${SERVER_INFO.name}: ${err?.message ?? err}\n`);
      process.exit(2);
    });
} else {
  try {
    const opts = parseArgs(rawArgs);
    if (opts.help) {
      process.stdout.write(HELP);
      process.exit(0);
    }
    if (opts.version) {
      process.stdout.write(`${SERVER_INFO.version}\n`);
      process.exit(0);
    }
    if (opts.apiKeyViaArgv) {
      process.stderr.write(
        "Warning: passing --api-key via command-line arguments is deprecated because it can expose your API key in process lists and shell history. Prefer the COHORRA_API_KEY environment variable.\n",
      );
    }
    if (opts.mode !== "fixtures") {
      opts.apiUrl = normalizeInitUrl(opts.apiUrl, { allowCustomUrl: opts.allowCustomUrl });
    }

    const client = new CohorraClient(opts);
    serveStdio(client);
  } catch (err) {
    process.stderr.write(`${SERVER_INFO.name}: ${err?.message ?? err}\n`);
    process.exit(2);
  }
}
