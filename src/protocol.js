// Minimal, spec-compliant MCP JSON-RPC 2.0 server over stdio.

import { CohorraApiError } from "./client.js";
import { InvalidArgumentsError } from "./sanitize.js";
import { PROMPT_SPECS, TOOL_SPECS, callTool, renderPrompt } from "./tools.js";
import { PACKAGE_VERSION } from "./update.js";

export const SERVER_VERSION = PACKAGE_VERSION;

export const SERVER_INFO = {
  name: "cohorra-mcp",
  version: SERVER_VERSION,
};

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const PROTOCOL_VERSION = "2025-03-26";
export const MAX_STDIO_LINE_BYTES = 256 * 1024;

export const SERVER_INSTRUCTIONS =
  "Cohorra Data API serves 17 read-only tools and 6 prompts across Hyperliquid chain state (>=5 wallets, zero addresses), calibrated microstructure/regime/58-asset World 2h models, 6-DEX funding, multi-venue options/ETF flows, US macro catalysts, and CEX consensus. " +
  "Workflow: (1) Call cohorra_scorecard once per session (5 graded live models; hl_wallet_groups is experimental). " +
  "(2) Run only the 2-4 needed tools in parallel (avoid calling all 17 on turn 1; Free: 30 req/min IP, 60 req/min per Free key). " +
  "(3) Keep hours=1 on levels/positioning unless history is needed; set limit on cohorra_hl_wallet_groups. " +
  "(4) Markets: world_fan/what_if 58 HL+HIP-3 (5m; xyz: prefix is HIP-3 only, never xyz:BTC; 6σ clamp); levels/positioning 360+; dex_funding 6 DEXs (900+ coins); options_regime 5 (BTC/ETH/SOL/XRP/DOGE); regime_state/hl_flow_regime/hl_fill_forecast 14 (incl. AVAX, SUI); cascade/cex_context 14 (incl. CASHCAT, LIT); funding_forecast 13 (hourly); book_walls/order_cost 10 (no HIP-3); range 33 (9 crypto + 24 xyz:*; use timeframe='all', empty fan on 200 is intentional withholding); wallet_groups ~240+. " +
  "(5) Cadence & tiers: Live updates every 3-10 min (5m World 2h, 10m order cost, 30m scorecard & wallet groups), hourly funding_forecast, and daily batch (morning + midday ET refresh) for levels/positioning. " +
  "Free/keyless serves live scorecard plus 24h-delayed BTC & ETH previews (omitting coin returns the 24h-delayed BTC & ETH preview subset; delayed responses omit data_stale and fail closed >72h). " +
  "Builder ($79/mo, 120/m) unlocks live HL/DEX/options/regime/World fans & 1-shock What-If plus 24h-delayed BTC/ETH previews on Scale tools (cohorra_cex_context, multi-venue funding_forecast). " +
  "Scale ($199/mo, 600/m) unlocks live CEX consensus, multi-venue spreads, 2-4 shock What-If + VaR/CVaR, and /v1/data/world/contagion. Cite as_of & delay_hours.";

export async function handleJsonRpc(msg, client) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: msg?.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
    };
  }

  const isNotification = !("id" in msg) || msg.id === undefined;
  if (isNotification) {
    return null;
  }

  if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
    return null;
  }

  if (msg.method === "ping") {
    return { jsonrpc: "2.0", id: msg.id, result: {} };
  }

  if (msg.method === "initialize") {
    const requestedVersion = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "";
    const negotiatedVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
      ? requestedVersion
      : PROTOCOL_VERSION;
    return {
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: negotiatedVersion,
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
      let payload;
      if (err instanceof CohorraApiError) {
        payload = {
          error: err.code,
          status: err.status,
          message: err.message,
          retry_after_s: err.retryAfterS,
          ...(err.state ? { state: err.state } : {}),
          ...(err.required ? { required: err.required } : {}),
          ...(err.upgradeUrl ? { upgrade_url: err.upgradeUrl } : {}),
          ...(typeof err.coveredCoinsCount === "number" ? { covered_coins_count: err.coveredCoinsCount } : {}),
          ...(err.coveredCoinsTruncated === true ? { covered_coins_truncated: true } : {}),
          ...(Array.isArray(err.coveredCoins) && err.coveredCoins.length > 0 ? { covered_coins: err.coveredCoins } : {}),
          ...(Array.isArray(err.previewCoins) && err.previewCoins.length > 0 ? { preview_coins: err.previewCoins } : {}),
          ...(err.code === "rate_limited"
            ? {
                hint: client?.apiKey
                  ? "Wait retry_after_s seconds or upgrade plan at https://suite.cohorra.com/data/keys (Free key 60, Builder 120, Scale 600 req/min)."
                  : "Rate limit is 30 req/min keyless / 60 req/min Free key. Wait retry_after_s seconds or mint an instant free/paid API key at https://suite.cohorra.com/data/keys (Free key 60, Builder 120, Scale 600 req/min).",
              }
            : {}),
        };
      } else if (err instanceof InvalidArgumentsError) {
        payload = { error: "invalid_arguments", message: err.message };
      } else {
        payload = { error: "internal_error", message: err?.message ?? String(err) };
      }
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

  return {
    jsonrpc: "2.0",
    id: msg.id,
    error: { code: -32601, message: `Method not found: ${msg.method}` },
  };
}

export function serveStdio(
  client,
  { input = process.stdin, output = process.stdout, maxLineBytes = MAX_STDIO_LINE_BYTES } = {},
) {
  client?.startBackgroundUpdateCheck?.();
  let pendingLines = 0;
  let closed = false;
  let lineChunks = [];
  let lineBytes = 0;
  let discardingOversized = false;

  const maybeAbortUpdateCheck = () => {
    if (closed && pendingLines === 0) {
      client?.abortBackgroundUpdateCheck?.();
    }
  };

  const emitOversizedError = () => {
    output.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: `Request exceeds maximum line size of ${maxLineBytes} bytes` },
      })}\n`,
    );
  };

  const processLine = async (line) => {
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
    pendingLines += 1;
    try {
      const response = await handleJsonRpc(parsed, client);
      if (response !== null) {
        output.write(`${JSON.stringify(response)}\n`);
      }
    } finally {
      pendingLines -= 1;
      maybeAbortUpdateCheck();
    }
  };

  const onData = (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    let offset = 0;
    while (offset < buf.length) {
      const nlIdx = buf.indexOf(0x0a, offset);
      if (discardingOversized) {
        if (nlIdx === -1) {
          offset = buf.length;
          break;
        }
        discardingOversized = false;
        emitOversizedError();
        offset = nlIdx + 1;
        continue;
      }

      const segmentEnd = nlIdx === -1 ? buf.length : nlIdx;
      const segmentLen = segmentEnd - offset;
      if (lineBytes + segmentLen > maxLineBytes) {
        lineChunks = [];
        lineBytes = 0;
        if (nlIdx === -1) {
          discardingOversized = true;
          offset = buf.length;
          break;
        }
        emitOversizedError();
        offset = nlIdx + 1;
        continue;
      }

      if (segmentLen > 0) {
        lineChunks.push(buf.subarray(offset, segmentEnd));
        lineBytes += segmentLen;
      }

      if (nlIdx !== -1) {
        const line = Buffer.concat(lineChunks, lineBytes).toString("utf8");
        lineChunks = [];
        lineBytes = 0;
        processLine(line);
        offset = nlIdx + 1;
      } else {
        offset = buf.length;
      }
    }
  };

  const onEnd = () => {
    if (discardingOversized) {
      discardingOversized = false;
      emitOversizedError();
    } else if (lineBytes > 0) {
      const line = Buffer.concat(lineChunks, lineBytes).toString("utf8");
      lineChunks = [];
      lineBytes = 0;
      processLine(line);
    }
    closed = true;
    maybeAbortUpdateCheck();
  };

  const onClose = () => {
    closed = true;
    maybeAbortUpdateCheck();
  };

  input.on("data", onData);
  input.on("end", onEnd);
  input.on("close", onClose);
  input.resume?.();

  return {
    close() {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("close", onClose);
      closed = true;
      maybeAbortUpdateCheck();
    },
  };
}
