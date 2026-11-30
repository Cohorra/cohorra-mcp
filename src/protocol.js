// Minimal, spec-compliant MCP JSON-RPC 2.0 server over stdio.

import { createInterface } from "node:readline";
import { CohorraApiError } from "./client.js";
import { PROMPT_SPECS, TOOL_SPECS, callTool, renderPrompt } from "./tools.js";

export const SERVER_INFO = {
  name: "cohorra-mcp",
  version: "0.2.3",
};

export const PROTOCOL_VERSION = "2024-11-05";

export const SERVER_INSTRUCTIONS =
  "Cohorra Data API serves Hyperliquid node chain-state aggregates and calibrated market-microstructure models (>=5 wallet privacy floor, zero wallet addresses). " +
  "OPTIMAL WORKFLOW: (1) Call cohorra_scorecard once per session to verify model health before trusting outputs. " +
  "(2) All 9 tools are read-only and idempotent — call independent tools in parallel: " +
  "liquidation/squeeze risk -> cohorra_hl_levels + cohorra_hl_cascade; " +
  "execution sizing -> cohorra_hl_order_cost + cohorra_hl_book_walls; " +
  "funding carry -> cohorra_funding_forecast + cohorra_hl_positioning; " +
  "price targets -> cohorra_range(target_price=...). " +
  "(3) Pass hours=1 (default) on levels/positioning for latest snapshots to save ~80% context tokens; request hours>1 only for multi-hour trends. " +
  "(4) EXACT COVERAGE (avoid 404s): levels/positioning=357 perps (incl. HIP-3); cascade=14 (BTC,ETH,SOL,HYPE,XRP,DOGE,ZEC,LINK,AAVE,XMR,NEAR,LIT,ARB,CASHCAT); " +
  "funding_forecast=13 (AAVE,ARB,BTC,DOGE,ETH,HYPE,LINK,LIT,NEAR,SOL,XMR,XRP,ZEC); book_walls & order_cost=10 liquid crypto perps (AAVE,AVAX,BTC,DOGE,ETH,HYPE,LINK,SOL,SUI,XRP; no HIP-3); " +
  "range=33 markets (9 crypto + 24 HIP-3); wallet_groups=~290+ (experimental, descriptive only, no direction signal). " +
  "(5) DELAY & LIMITS: Free/keyless returns live scorecard plus 24h-delayed data across levels/positioning and 24h-delayed BTC & ETH previews on the 6 model tools; " +
  "Builder ($79/mo, 120 req/min) and Scale ($199/mo, 600 req/min) return live <60s data. Always cite as_of and delay_hours. " +
  "Identical recent calls are cached locally in-process (30-120s).";

export async function handleJsonRpc(msg, client) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const isNotification = msg.id === undefined;

  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
    return null;
  }

  if (msg.method === "ping") {
    return isNotification ? null : { jsonrpc: "2.0", id: msg.id, result: {} };
  }

  if (msg.method === "initialize") {
    const clientVersion = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: clientVersion,
        capabilities: {
          tools: { listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      },
    };
  }

  if (msg.method === "prompts/list") {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: { prompts: PROMPT_SPECS },
    };
  }

  if (msg.method === "prompts/get") {
    const promptName = msg.params?.name;
    const args = msg.params?.arguments ?? {};
    if (typeof promptName !== "string" || !promptName) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32602, message: "prompts/get requires params.name" },
      };
    }
    try {
      const rendered = renderPrompt(promptName, args);
      return { jsonrpc: "2.0", id: msg.id, result: rendered };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32602, message: err?.message ?? String(err) },
      };
    }
  }

  if (msg.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: TOOL_SPECS },
    };
  }

  if (msg.method === "tools/call") {
    const toolName = msg.params?.name;
    const args = msg.params?.arguments ?? {};
    if (typeof toolName !== "string" || !toolName) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32602, message: "tools/call requires params.name" },
      };
    }
    if (!TOOL_SPECS.some((t) => t.name === toolName)) {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32602, message: `Unknown tool: ${toolName}` },
      };
    }
    try {
      const result = await callTool(client, toolName, args);
      return { jsonrpc: "2.0", id: msg.id, result };
    } catch (err) {
      const payload =
        err instanceof CohorraApiError
          ? {
              error: err.code,
              status: err.status,
              message: err.message,
              retry_after_s: err.retryAfterS,
              ...(err.code === "rate_limited"
                ? {
                    hint: client?.apiKey
                      ? "Wait retry_after_s seconds or upgrade plan at https://suite.cohorra.com/data/keys (Builder 120 req/min, Scale 600 req/min)."
                      : "Keyless IP limit is 15 req/min. Wait retry_after_s seconds or mint an instant free/paid API key at https://suite.cohorra.com/data/keys (Free 20, Builder 120, Scale 600 req/min).",
                  }
                : {}),
            }
          : { error: "invalid_arguments", message: err?.message ?? String(err) };
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        },
      };
    }
  }

  if (isNotification) return null;
  return {
    jsonrpc: "2.0",
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  };
}

export function serveStdio(client, { input = process.stdin, output = process.stdout } = {}) {
  const rl = createInterface({ input, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      output.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    const response = await handleJsonRpc(parsed, client);
    if (response !== null) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  });
  return rl;
}
