// Minimal, spec-compliant MCP JSON-RPC 2.0 server over stdio.

import { createInterface } from "node:readline";
import { CohorraApiError } from "./client.js";
import { TOOL_SPECS, callTool } from "./tools.js";

export const SERVER_INFO = {
  name: "cohorra-mcp",
  version: "0.2.2",
};

export const PROTOCOL_VERSION = "2024-11-05";

export const SERVER_INSTRUCTIONS =
  "Cohorra Data API serves Hyperliquid node chain-state aggregates and calibrated market-microstructure models. " +
  "Every output enforces a >=5 wallet privacy floor with zero wallet addresses. " +
  "Call cohorra_scorecard first to inspect live rolling verification coverage, skill, and degradation status across all models. " +
  "Free and keyless requests include a live BTC & ETH preview on forecast tools plus 24h-delayed levels and positioning across covered markets — " +
  "always check as_of and NEVER combine 24h-delayed mark_px from levels/positioning with live preview prices in the same calculation. " +
  "Rate limits: 15 req/min keyless, 20 req/min Free API key, 120 req/min Builder ($79/mo), 600 req/min Scale ($199/mo); identical recent calls are cached locally in-process (30-120s). " +
  "cohorra_hl_wallet_groups is explicitly experimental (descriptive co-trading holdings only, no direction signal).";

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
        },
        serverInfo: SERVER_INFO,
        instructions: SERVER_INSTRUCTIONS,
      },
    };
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
