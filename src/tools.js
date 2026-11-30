// Tool definitions and execution handlers for @cohorra/mcp.

import {
  ALLOWED_TIMEFRAMES,
  clampHours,
  normalizeCascade,
  normalizeCoin,
  normalizeFundingForecast,
  normalizeLevels,
  normalizePositioning,
  normalizeRange,
  normalizeTimeframe,
} from "./sanitize.js";

export const TOOL_SPECS = [
  {
    name: "cohorra_scorecard",
    description:
      "Public live rolling verification scorecard across all Cohorra Data API models (coverage, skill vs baselines, and automatic degradation status). Works keyless.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "cohorra_hl_levels",
    description:
      "Observed Hyperliquid whole-chain liquidation levels by distance band from mark price (>=5 wallets floor, aggregates only). Works keyless with 24h delay on Free tier or live with Builder/Scale API key.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual symbol (e.g. BTC, ETH, SOL, HYPE, kPEPE, xyz:NVDA).",
        },
        hours: {
          type: "integer",
          minimum: 1,
          maximum: 96,
          default: 24,
          description: "Hourly snapshots to include (1 to 96, default 24).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_cascade",
    description:
      "Calibrated 30-minute Hyperliquid forced-liquidation estimates for +/-1% and +/-2% price moves. Returns median (middle_usd), 10%-90% range (p10_usd, p90_usd), static map baseline (map_only_usd), and live forward scorecard.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual symbol (e.g. BTC, ETH, SOL, HYPE).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_range",
    description:
      "Calibrated price forecast fan (q10/q25/q50/q75/q90 across horizons), live empirical band coverage and skill vs realized volatility (withholding horizons without positive edge), and optional probability of finishing above or below a target_price.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Base asset symbol (e.g. BTC, ETH, SOL).",
        },
        timeframe: {
          type: "string",
          enum: ALLOWED_TIMEFRAMES,
          default: "1h",
          description: "Chart timeframe: 5m, 15m, 1h (default), or 4h.",
        },
        target_price: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Optional price level to evaluate above/below odds across each forecast horizon.",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_funding_forecast",
    description:
      "Probabilistic forecast for Hyperliquid funding settlements (k=3 and k=8 hourly settlements): q25/q50/q75 rates in bp per 8h and annualized %, sign-flip probability (p_flip), and held-out skill.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual base symbol (e.g. BTC, ETH, SOL).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_positioning",
    description:
      "Aggregated Hyperliquid whole-chain market-wide positioning and crowding (>=5 wallets floor, aggregates only). Works keyless with 24h delay on Free tier or live with Builder/Scale API key.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual symbol (e.g. BTC, ETH, SOL, HYPE, kPEPE, xyz:NVDA).",
        },
        hours: {
          type: "integer",
          minimum: 1,
          maximum: 96,
          default: 24,
          description: "Hourly snapshots to include (1 to 96, default 24).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_book_walls",
    description:
      "Standing Hyperliquid order-book walls across top liquid crypto perps with calibrated hold probability, anonymized track-record counts (zero wallet addresses), and rolling forward calibration verification.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Liquid Hyperliquid crypto perp symbol (e.g. BTC, ETH, SOL, HYPE, XRP, DOGE, SUI, AVAX, LINK, AAVE).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_order_cost",
    description:
      "Precomputed Hyperliquid market-order cost ladders (buy/sell) across top liquid crypto perps (HIP-3 excluded) with book walk, calibrated impact quantiles, and 30s replenishment.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Liquid Hyperliquid crypto perp symbol (e.g. BTC, ETH, SOL, HYPE).",
        },
        side: {
          type: "string",
          enum: ["buy", "sell"],
          description: "Optional side filter: buy or sell (omit for both sides).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_wallet_groups",
    description:
      "Experimental anonymized Hyperliquid co-trading wallet groups (>=5 wallets per group, zero wallet addresses): aggregate USD holdings, 24h change, and forced-liquidation levels. Descriptive only; no direction signal.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional market filter for per-group forced-liquidation levels (e.g. BTC, ETH, SOL).",
        },
      },
    },
  },
];

function fmtUsd(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (Math.abs(v) >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}

function summarize(toolName, data) {
  switch (toolName) {
    case "cohorra_scorecard": {
      const models = data.models ?? {};
      const lines = [`Cohorra verification scorecard (status: ${data.status ?? "unknown"})`];
      for (const [k, v] of Object.entries(models)) {
        lines.push(`  ${k}: status=${v?.status ?? "unknown"}`);
      }
      return lines.join("\n");
    }
    case "cohorra_hl_levels": {
      const mark = data.ladder?.mark_px ?? data.hours?.at(-1)?.mark_px;
      const near = data.ladder?.near_mark_summary;
      return [
        `Hyperliquid liquidation levels for ${data.coin} (as of ${data.as_of ?? "unknown"}, mark ${mark ?? "—"})`,
        `Near-mark <=2%: longs ${fmtUsd(near?.long_within_2pct_usd)} | shorts ${fmtUsd(near?.short_within_2pct_usd)}`,
        `Near-mark <=5%: longs ${fmtUsd(near?.long_within_5pct_usd)} | shorts ${fmtUsd(near?.short_within_5pct_usd)}`,
        `Ladder bands returned: ${data.ladder?.rows?.length ?? 0}; hourly snapshots: ${data.hours_returned}`,
      ].join("\n");
    }
    case "cohorra_hl_cascade": {
      if (!data.available) return `${data.coin}: ${data.reason}`;
      const lines = [
        `Hyperliquid ${data.horizon_min}m cascade estimate for ${data.coin} from $${data.from_price ?? "—"} (as of ${data.as_of ?? "unknown"}, age ${data.age_s ?? "—"}s)`,
      ];
      for (const m of data.moves) {
        const sign = m.move_pct > 0 ? `+${m.move_pct}%` : `${m.move_pct}%`;
        lines.push(
          `  ${sign} (${m.side}): median ${fmtUsd(m.middle_usd)} [p10 ${fmtUsd(m.p10_usd)} .. p90 ${fmtUsd(m.p90_usd)}] (static map ${fmtUsd(m.map_only_usd)})`,
        );
      }
      if (data.forward_record) {
        lines.push(
          `Forward scorecard: ${data.forward_record.inside_10_90}/${data.forward_record.scored} inside 10-90% band`,
        );
      }
      return lines.join("\n");
    }
    case "cohorra_range": {
      if (!data.available) return `${data.coin} (${data.timeframe}): ${data.reason}`;
      const lines = [
        `Cohorra Range for ${data.coin} (${data.timeframe}, price ${data.price ?? "—"}, as of ${data.as_of ?? "unknown"})`,
      ];
      for (const h of data.fan) {
        const cal = h.calibration ? ` [80% live cov ${(h.calibration.outer_80_coverage * 100).toFixed(1)}%]` : "";
        let odds = "";
        if (h.target_odds) {
          const to = h.target_odds;
          if (to.tail === "above_q90") {
            odds = ` | P(>${to.target_price}) <= ${(to.p_above_upper_bound * 100).toFixed(1)}% (above q90 tail)`;
          } else if (to.tail === "below_q10") {
            odds = ` | P(>${to.target_price}) >= ${(to.p_above_lower_bound * 100).toFixed(1)}% (below q10 tail)`;
          } else if (typeof to.p_above === "number") {
            odds = ` | P(>${to.target_price})=${(to.p_above * 100).toFixed(1)}%`;
          }
        }
        lines.push(`  +${h.horizon_min}m: q10 ${h.q10} | q50 ${h.q50} | q90 ${h.q90}${cal}${odds}`);
      }
      return lines.join("\n");
    }
    case "cohorra_funding_forecast": {
      if (!data.available) return `${data.coin}: ${data.reason}`;
      const lines = [
        `Hyperliquid funding forecast for ${data.coin} (last ${data.last_rate_bp_8h} bp/8h = ${data.last_rate_apr_pct}% APR, as of ${data.as_of ?? "unknown"})`,
      ];
      for (const h of data.horizons) {
        lines.push(
          `  k=${h.k_settlements} (${h.settles_at ?? "—"}): q50 ${h.q50_bp_8h} bp/8h (${h.q50_apr_pct}% APR) [q25 ${h.q25_bp_8h}..q75 ${h.q75_bp_8h}], p_flip ${(h.p_flip * 100).toFixed(1)}%`,
        );
      }
      return lines.join("\n");
    }
    case "cohorra_hl_positioning": {
      const c = data.crowding;
      const latest = data.latest;
      return [
        `Hyperliquid positioning for ${data.coin} (as of ${data.as_of ?? "unknown"}, mark ${latest?.mark_px ?? "—"})`,
        `Long: ${fmtUsd(latest?.long?.notional_usd)} (${latest?.long?.wallets ?? "—"} wallets, within 5%: ${latest?.long?.share_within_5pct != null ? `${(latest.long.share_within_5pct * 100).toFixed(2)}%` : "—"})`,
        `Short: ${fmtUsd(latest?.short?.notional_usd)} (${latest?.short?.wallets ?? "—"} wallets, within 5%: ${latest?.short?.share_within_5pct != null ? `${(latest.short.share_within_5pct * 100).toFixed(2)}%` : "—"})`,
        c ? `Crowding split: ${(c.long_share * 100).toFixed(1)}% long / ${(c.short_share * 100).toFixed(1)}% short` : "Crowding split: —",
      ].join("\n");
    }
    case "cohorra_hl_book_walls": {
      const n = Array.isArray(data.walls) ? data.walls.length : 0;
      return `Hyperliquid standing walls for ${data.coin}: ${n} wall(s) (verification: ${data.verification?.status ?? "unknown"})`;
    }
    case "cohorra_hl_order_cost": {
      const b = Array.isArray(data.buy) ? data.buy.length : 0;
      const s = Array.isArray(data.sell) ? data.sell.length : 0;
      return `Hyperliquid order-cost ladder for ${data.coin} (mid ${data.mid ?? "—"}): ${b} buy rung(s), ${s} sell rung(s)`;
    }
    case "cohorra_hl_wallet_groups": {
      const n = Array.isArray(data.groups) ? data.groups.length : 0;
      return `Hyperliquid wallet groups [experimental, >=5 wallets, zero addresses]: ${n} group(s)`;
    }
    default:
      return JSON.stringify(data);
  }
}

export async function callTool(client, name, args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be a JSON object");
  }

  let data;
  let raw;
  switch (name) {
    case "cohorra_scorecard": {
      raw = await client.fetchScorecard();
      data = raw;
      break;
    }
    case "cohorra_hl_levels": {
      const coin = normalizeCoin(args.coin);
      const hours = clampHours(args.hours, 24, 96);
      raw = await client.fetchLevels(coin, hours);
      data = normalizeLevels(raw, { coin, hours });
      break;
    }
    case "cohorra_hl_cascade": {
      const coin = normalizeCoin(args.coin);
      raw = await client.fetchCascade(coin);
      data = normalizeCascade(raw, { coin });
      if (raw?.forward_scorecard) data.forward_scorecard = raw.forward_scorecard;
      break;
    }
    case "cohorra_range": {
      const coin = normalizeCoin(args.coin);
      const timeframe = normalizeTimeframe(args.timeframe, "1h");
      const targetPrice = args.target_price !== undefined && args.target_price !== null ? Number(args.target_price) : null;
      if (targetPrice !== null && (!Number.isFinite(targetPrice) || targetPrice <= 0)) {
        throw new Error("target_price must be a positive finite number");
      }
      raw = await client.fetchRange(coin, timeframe);
      data = normalizeRange(raw, { coin, timeframe, targetPrice });
      if (raw?.proof) data.proof = raw.proof;
      break;
    }
    case "cohorra_funding_forecast": {
      const coin = normalizeCoin(args.coin);
      raw = await client.fetchFundingForecast(coin);
      data = normalizeFundingForecast(raw, { coin });
      break;
    }
    case "cohorra_hl_positioning": {
      const coin = normalizeCoin(args.coin);
      const hours = clampHours(args.hours, 24, 96);
      raw = await client.fetchPositioning(coin, hours);
      data = normalizePositioning(raw, { coin, hours });
      break;
    }
    case "cohorra_hl_book_walls": {
      const coin = normalizeCoin(args.coin);
      raw = await client.fetchBookWalls(coin);
      data = raw;
      break;
    }
    case "cohorra_hl_order_cost": {
      const coin = normalizeCoin(args.coin);
      const side = args.side ? String(args.side).trim().toLowerCase() : "";
      if (side && side !== "buy" && side !== "sell") {
        throw new Error("side must be buy or sell");
      }
      raw = await client.fetchOrderCost(coin, side);
      data = raw;
      break;
    }
    case "cohorra_hl_wallet_groups": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      raw = await client.fetchWalletGroups(coin);
      data = raw;
      break;
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }

  if (raw && typeof raw === "object") {
    if (typeof raw.tier === "string") data.tier = raw.tier;
    if (typeof raw.delayed === "boolean") data.delayed = raw.delayed;
    if (typeof raw.delay_hours === "number" && Number.isFinite(raw.delay_hours)) data.delay_hours = raw.delay_hours;
    if (typeof raw.preview_scope === "string") data.preview_scope = raw.preview_scope;
    if (raw.field_notes && typeof raw.field_notes === "object") data.field_notes = raw.field_notes;
  }

  const delayBanner = data.delayed
    ? `[DELAYED ${data.delay_hours ?? 24}h on ${data.tier ?? "free"} tier — historical snapshot; do not compare mark_px directly against live preview tools]\n`
    : "";
  const summary = `${delayBanner}${summarize(name, data)}`;
  return {
    content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(data, null, 2)}` }],
    structuredContent: data,
  };
}
