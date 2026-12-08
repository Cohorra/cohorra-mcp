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
  "Cohorra Data API serves 17 read-only tools and 6 built-in prompts across Hyperliquid node chain-state aggregates, calibrated market-microstructure, 4h regime & 58-asset joint 2h World Pro scenario models (>=5 wallet privacy floor, zero wallet addresses), permissionless 6-DEX perp funding, multi-venue options gamma/IV regime + US spot ETF flows, official US macro catalyst windows, and cross-venue CEX consensus. " +
  "OPTIMAL WORKFLOW: (1) Call cohorra_scorecard once per session to verify live rolling coverage, skill, and degradation status across the 5 graded live models (hl_wallet_groups is listed as experimental, not graded) before trusting outputs. " +
  "(2) All 17 tools are read-only and idempotent — select only the 2-4 independent tools needed for the question and run them in parallel (avoid firing all 17 blindly on turn 1, especially on keyless/Free which is rate-limited to 30 req/min per IP and 60 req/min per Free key): " +
  "joint 58-asset 2h forecasts & cross-asset shock contagion -> cohorra_world_fan + cohorra_world_what_if; " +
  "regime & catalysts -> cohorra_regime_state + cohorra_options_regime + cohorra_range; " +
  "liquidation/squeeze risk -> cohorra_hl_levels + cohorra_hl_cascade; " +
  "execution sizing & passive vs taker -> cohorra_hl_order_cost + cohorra_hl_fill_forecast + cohorra_hl_book_walls + cohorra_hl_flow_regime; " +
  "funding carry & arb -> cohorra_dex_funding(view='spreads') + cohorra_funding_forecast(venue='all') + cohorra_cex_context. " +
  "(3) Pass hours=1 (default) on levels/positioning for latest snapshots to save ~80% context tokens; request hours>1 only for multi-hour trends; use limit on cohorra_hl_wallet_groups to bound response size. " +
  "(4) EXACT COVERAGE (note the two distinct 14-coin lists to avoid 404s): " +
  "world_fan & world_what_if=58 Hyperliquid crypto + HIP-3 equities/macro markets (updated every 5m; accepts bare or xyz: symbols e.g. NVDA or xyz:NVDA, FART); " +
  "levels/positioning=360+ main & HIP-3 perps; " +
  "dex_funding=900+ canonical coins across 6 DEXs (Hyperliquid, Lighter, Paradex, dYdX v4, Extended, Aster; Aster reports funding without OI); " +
  "options_regime=5 coins (BTC, ETH, SOL, XRP, DOGE across OKX/Bybit/Binance); " +
  "hl_flow_regime, hl_fill_forecast & regime_state=14 HL crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC — includes AVAX/SUI); " +
  "cascade & cex_context=14 HL crypto perps (AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC — includes CASHCAT/LIT, not AVAX/SUI); " +
  "funding_forecast=13 coins (AAVE, ARB, BTC, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC; HL+Binance+OKX); " +
  "book_walls & order_cost=10 liquid crypto perps (AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP; no HIP-3); " +
  "range=33 markets (9 crypto: AAVE, BTC, DOGE, ETH, LINK, NEAR, SOL, XRP, ZEC + 24 HIP-3 xyz:* equities/indices/commodities; pass timeframe='all' for full coverage since default '1h' is often withheld on equities — horizons vary by market due to positive-edge/quiet-tape withholding and 1m-only exclusions, so empty fan on HTTP 200 is intentional withholding); " +
  "wallet_groups=~240+ active markets across cohorts (experimental, descriptive holdings only). " +
  "(5) TIERS, CADENCE & DELAY: True refresh cadences are 3-10 min for live models/book/DEX/CEX (5m World 2h, 10m order cost, 30m scorecard & wallet groups), hourly for funding forecasts, and nightly (~5:30 AM ET) for hourly chain levels/positioning. " +
  "Free/keyless returns live scorecard plus 24h-delayed levels/positioning and 24h-delayed BTC & ETH previews (omitting coin on dex_funding, cex_context, options_regime, hl_flow_regime, hl_fill_forecast, and regime_state returns the 24h-delayed BTC & ETH preview subset on Free — and on Builder for cex_context — while requesting a paid altcoin like SOL returns a 403 plan error; wallet_groups Free preview scopes forced_liq_levels to BTC/ETH); " +
  "Builder ($79/mo, 120 req/min) unlocks live HL tools + live 6-DEX funding/OI + options regime + HL flow toxicity + passive fill forecast + cross-market 4h regime + live 58-asset World 2h fans & 1-shock What-If (and receives 24h-delayed BTC/ETH previews on Scale-only tools); " +
  "Scale ($199/mo, 600 req/min) adds live multi-venue funding forecasts/spreads + live CEX consensus + multi-shock World 2h What-If (top-12 contagion & portfolio VaR/CVaR on cohorra_world_what_if; full 57-asset contagion via /v1/data/world/contagion) + 96h window + Series v1. Always cite as_of and delay_hours. " +
  "Identical recent calls are cached locally in-process (30-120s).";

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
