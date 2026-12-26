// Tool definitions and execution handlers for @cohorra/mcp.

import { CohorraApiError } from "./client.js";
import {
  ALLOWED_TIMEFRAMES,
  InvalidArgumentsError,
  clampHours,
  normalizeAsOf,
  normalizeBookWalls,
  normalizeCascade,
  normalizeCoin,
  normalizeFundingForecast,
  normalizeLevels,
  normalizePositioning,
  normalizeRange,
  normalizeTimeframe,
} from "./sanitize.js";

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const TOOL_SPECS = [
  {
    name: "cohorra_scorecard",
    description:
      "Public live rolling verification scorecard across Cohorra's 6 graded live models (hl_cascade, range, hl_book_walls, hl_funding_forecast, hl_order_cost, world_2h) plus experimental hl_wallet_groups (descriptive only, not graded): coverage, skill vs static baselines, and automatic circuit-breaker status (other tools report telemetry/regime outputs outside this scorecard). Call once per session before trusting model outputs. Works keyless (live).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "cohorra_hl_levels",
    description:
      "Observed Hyperliquid whole-chain liquidation levels by distance band from mark price across 360+ main & HIP-3 perps (>=5 wallets floor, zero addresses). Pass hours=1 (default) for the latest snapshot to minimize tokens; pass up to 24 (Free/Builder) or 96 (Scale) for hourly history. 24h delayed on Free/keyless; nightly hourly chain levels on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual symbol (360+ main & HIP-3 perps, e.g. BTC, ETH, SOL, HYPE, kPEPE, xyz:NVDA).",
        },
        hours: {
          type: "integer",
          minimum: 1,
          maximum: 96,
          default: 1,
          description: "Hourly snapshots to include (1-24 on Free/Builder, 1-96 on Scale; default 1 for token-lean latest snapshot).",
        },
        as_of: {
          type: "string",
          description:
            "Optional point-in-time cutoff (ISO-8601 UTC timestamp like 2026-11-30T12:00:00Z, or 13-digit unix ms; 10-digit Unix seconds are rejected) to bound returned snapshots.",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_cascade",
    description:
      "Calibrated 30-minute Hyperliquid forced-liquidation estimates for +/-1% and +/-2% moves (30%+ closer live vs static maps). Covered (14 coins): AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC (thinly traded markets such as CASHCAT may return null moves with an explicit reason when recent price history is insufficient). Live BTC on Free API Key Sandbox; 24h-delayed BTC/ETH preview keyless; full live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Covered Hyperliquid perp (14 coins: AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC; BTC/ETH only on Free).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_range",
    description:
      "Calibrated price forecast fan (q10/q25/q50/q75/q90 across horizons), live empirical band coverage, and optional target_price odds (returns honest <=10% / >=90% bounds in outer tails). Covered (33 markets): 9 crypto (AAVE, BTC, DOGE, ETH, LINK, NEAR, SOL, XRP, ZEC) + 24 HIP-3 xyz:* equity/index/commodity perps (e.g. xyz:NVDA, xyz:SP500, xyz:GOLD). Pass timeframe='all' to inspect all active timeframes (default '1h' is often withheld on xyz:* equities). Horizons vary by market: those below our live quality bar are withheld (empty fan on HTTP 200 is not an outage). 24h-delayed BTC/ETH preview on Free/keyless; live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Covered market symbol (9 crypto: AAVE, BTC, DOGE, ETH, LINK, NEAR, SOL, XRP, ZEC; plus 24 HIP-3 xyz:* markets e.g. xyz:NVDA, xyz:SP500, xyz:GOLD; BTC/ETH only on Free).",
        },
        timeframe: {
          type: "string",
          enum: ALLOWED_TIMEFRAMES,
          default: "1h",
          description: "Chart timeframe: 5m, 15m, 1h (default), 4h, or all (recommended for xyz:* equities and full horizon discovery).",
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
      "Hourly probabilistic funding settlement forecast & sign-flip odds. Covered (13 coins): AAVE, ARB, BTC, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC. Default venue=hyperliquid (k=3h, 8h) and multi-venue venue=binance|okx|all / include_spreads=true (8h/24h HL-vs-CEX forward arb spreads) live on Builder/Scale; 24h-delayed BTC/ETH preview on Free/keyless.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Covered perpetual base symbol (13 coins: AAVE, ARB, BTC, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC; BTC/ETH only on Free preview).",
        },
        venue: {
          type: "string",
          enum: ["hyperliquid", "binance", "okx", "all"],
          default: "hyperliquid",
          description: "Venue scope: hyperliquid (default) or binance/okx/all (live on Builder/Scale; 24h-delayed BTC/ETH preview on Free/keyless).",
        },
        include_spreads: {
          type: "boolean",
          description:
            "Include live & 8h forward HL-vs-CEX funding arb spreads (defaults to true when venue=all, false otherwise; pass false explicitly with venue=all to omit spreads; live on Builder/Scale; 24h-delayed BTC/ETH preview on Free/keyless).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_positioning",
    description:
      "Aggregated Hyperliquid whole-chain market-wide positioning and crowding across 360+ main & HIP-3 perps (>=5 wallets floor, zero addresses). Pass hours=1 (default) for latest snapshot to save tokens; up to 24 (Free/Builder) or 96 (Scale) for hourly trend. 24h delayed on Free/keyless; nightly hourly chain levels on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Hyperliquid perpetual symbol (360+ main & HIP-3 perps, e.g. BTC, ETH, SOL, HYPE, kPEPE, xyz:NVDA).",
        },
        hours: {
          type: "integer",
          minimum: 1,
          maximum: 96,
          default: 1,
          description: "Hourly snapshots to include (1-24 on Free/Builder, 1-96 on Scale; default 1 for token-lean latest snapshot).",
        },
        as_of: {
          type: "string",
          description:
            "Optional point-in-time cutoff (ISO-8601 UTC timestamp like 2026-11-30T12:00:00Z, or 13-digit unix ms; 10-digit Unix seconds are rejected) to bound returned snapshots.",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_book_walls",
    description:
      "Standing Hyperliquid order-book walls with calibrated hold probability and rolling forward verification. Covered (10 liquid crypto perps; HIP-3 excluded): AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP. Live BTC on Free API Key Sandbox; 24h-delayed BTC/ETH preview keyless; full live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Covered liquid HL crypto perp (10 coins: AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP; BTC/ETH only on Free).",
        },
      },
      required: ["coin"],
    },
  },
  {
    name: "cohorra_hl_order_cost",
    description:
      "Precomputed Hyperliquid market-order cost ladders ($50K-$5M, buy/sell) with naive L2 walk, calibrated impact quantiles (+14% lower error), and 30s replenishment (null rungs carry an explicit reason such as order_exceeds_book_depth). Covered (10 liquid crypto perps; HIP-3 excluded): AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP. Live BTC on Free API Key Sandbox; 24h-delayed BTC/ETH preview keyless; full live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Covered liquid HL crypto perp (10 coins: AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP; BTC/ETH only on Free).",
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
      "Experimental anonymized Hyperliquid co-trading wallet groups across ~240+ active markets (>=5 wallets per group, zero addresses): aggregate USD holdings, 24h change, and forced-liquidation levels. Descriptive only; no direction signal. 24h-delayed BTC/ETH-scoped preview on Free/keyless; live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional market filter for per-group forced-liquidation levels (e.g. BTC, ETH, SOL; Free preview accepts omit, BTC, or ETH only).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Optional maximum number of wallet groups to return (1 to 100; default 50 on Builder/Scale, capped at 5 on Free preview).",
        },
      },
    },
  },
  {
    name: "cohorra_dex_funding",
    description:
      "Live normalized 8h funding rates (bp/8h & APR %), single-sided OI, and cross-DEX funding arbitrage spreads across 6 permissionless perp DEXs (Hyperliquid, Lighter, Paradex, dYdX v4, Extended, Aster — 850+ canonical coins; Aster reports funding without OI). Pass coin for one asset or view=spreads for top live arb pairs. 24h-delayed BTC/ETH preview on Free (omitting coin on Free returns the BTC/ETH preview subset); live on Builder/Scale.",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional canonical base symbol (e.g. BTC, ETH, SOL, HYPE, PEPE). Omit for full matrix or spreads scan on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
        venue: {
          type: "string",
          enum: ["hyperliquid", "lighter", "paradex", "dydx", "extended", "aster"],
          description: "Optional DEX venue filter.",
        },
        view: {
          type: "string",
          enum: ["matrix", "spreads"],
          description: "matrix (per-coin rates across DEXs) or spreads (top cross-DEX funding arb opportunities).",
        },
        min_oi_usd: {
          type: "number",
          minimum: 0,
          default: 1000000,
          description: "Minimum single-sided leg OI in USD for spreads view (default 1000000).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          default: 25,
          description: "Maximum rows/spreads to return (1 to 100, default 25).",
        },
      },
    },
  },
  {
    name: "cohorra_cex_context",
    description:
      "Derived cross-venue market consensus across Hyperliquid, Binance, Bybit, and OKX (14 liquid crypto coins: AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC; zero raw ticks): OI-weighted funding, HL-vs-CEX spread, OI share %, derived spot-perp basis (bps), aggregate liquidation pressure, and blended crowd positioning. 24h-delayed BTC/ETH preview on Free/keyless (omitting coin returns the BTC/ETH preview subset); live (updated every 3-10 min) on 7-Day Pass ($19), Builder ($49/mo Founding, $79 list) & Scale ($129/mo Founding, $199 list).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional coin filter from 14 covered coins (AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC). Omit for all 14 on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
      },
    },
  },
  {
    name: "cohorra_options_regime",
    description:
      "Multi-venue options regime, dealer gamma (GEX flip, call/put walls, near max pain), ATM IV term structure (7d/30d/60d/90d), 25-delta skew & butterfly, IV-vs-RV volatility risk premium, 24h IV-implied 80% move band, and aggregate US spot ETF market flows across BTC, ETH, SOL, XRP, and DOGE (OKX, Bybit, Binance). Live on 7-Day Pass ($19), Builder ($49/mo Founding, $79 list) & Scale ($129/mo Founding, $199 list); 24h-delayed BTC/ETH preview on Free (omitting coin returns the BTC/ETH preview subset).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional coin filter from BTC, ETH, SOL, XRP, DOGE. Omit for all 5 on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
      },
    },
  },
  {
    name: "cohorra_hl_flow_regime",
    description:
      "Hyperliquid node wallet-flow telemetry and calibrated 5-minute execution-toxicity / adverse-selection regime across 14 liquid crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC): 5m expected realized vol & calibrated top-quartile vol-spike probability (0-100 toxicity score), anonymized unique-wallet participation surge (>=5 wallet floor, zero addresses), democratic wallet breadth, taker concentration HHI, and descriptive whale-vs-retail taker flow split. Live on 7-Day Pass ($19), Builder ($49/mo Founding, $79 list) & Scale ($129/mo Founding, $199 list); 24h-delayed BTC/ETH preview on Free (omitting coin returns the BTC/ETH preview subset).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional coin filter from 14 covered HL crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC). Omit for all 14 on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
      },
    },
  },
  {
    name: "cohorra_hl_fill_forecast",
    description:
      "Calibrated Hyperliquid passive limit-order fill probabilities (1m, 5m, 15m) and post-fill 5m adverse-selection run-over risk (>=5/10/20 bps) across 5 distance rungs (1, 2, 5, 10, 20 bps from mid) and 14 liquid crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC). Pairs with cohorra_hl_order_cost for passive-vs-taker execution routing and maker edge sizing. Live BTC on Free API Key Sandbox; live all 14 on 7-Day Pass ($19), Builder ($49/mo Founding, $79 list) & Scale ($129/mo Founding, $199 list); 24h-delayed BTC/ETH preview keyless (omitting coin returns the BTC/ETH preview subset).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional coin filter from 14 covered HL crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC). Omit for all 14 on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
        side: {
          type: "string",
          enum: ["buy", "sell"],
          description: "Optional side filter: buy or sell (omit for both sides).",
        },
      },
    },
  },
  {
    name: "cohorra_regime_state",
    description:
      "Cross-market 4-hour volatility and stress regime across 14 liquid crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC; regimes: calm_pin, trending_orderly, elevated_chop, stressed_expansion): calibrated 4h expected realized vol & top-quartile stress probability (0-100 stress score), 5m execution-toxicity summary, multi-venue options dealer gamma/VRP/skew/24h implied move & US spot ETF overlay on BTC/ETH/SOL/XRP/DOGE (OKX, Bybit, Binance), plus official US macro catalyst proximity (CPI, jobs, FOMC). Live on 7-Day Pass ($19), Builder ($49/mo Founding, $79 list) & Scale ($129/mo Founding, $199 list); 24h-delayed BTC/ETH preview on Free (omitting coin returns the BTC/ETH preview subset).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional coin filter from 14 covered HL crypto perps (AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC). Omit for all 14 + market_summary on Builder/Scale, or for the 24h-delayed BTC/ETH preview subset on Free/keyless.",
        },
      },
    },
  },
  {
    name: "cohorra_world_fan",
    description:
      "Cohorra Volterra calibrated 2-hour probability fan (24 five-minute steps: q10/q25/q50/q75/q90, 5m predicted volatility, volume ratio, and ±2σ tail probabilities) plus optional 15m/1h/2h/4h/24h return & price cones across 222 Hyperliquid crypto + HIP-3 equities/macro markets (updated every 5 min). Use bare crypto symbols (BTC, ETH, SOL, FARTCOIN) and bare or dex: prefix for HIP-3 markets only (e.g. NVDA or xyz:NVDA, SP500, GOLD; never xyz:BTC). Live BTC & xyz:NVDA with a Free API key (24h-delayed BTC/ETH keyless); live across all 222 markets on 7-Day Live Pass ($19 once), Founding Builder ($49/mo launch rate, list $79/mo; individual trader & personal live bots) & Founding Scale ($129/mo launch rate, list $199/mo).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          default: "BTC",
          description: "Covered HL crypto or HIP-3 symbol (222 markets; bare for crypto e.g. BTC, ETH, SOL, HYPE, FARTCOIN, or bare/dex: for HIP-3 e.g. NVDA, xyz:NVDA, GOLD; never xyz:BTC; default BTC; BTC & xyz:NVDA live with a Free API key, BTC/ETH 24h delayed keyless).",
        },
      },
    },
  },
  {
    name: "cohorra_world_what_if",
    description:
      "Cohorra Volterra 2h What-If: how the 2h fan and the other markets shift if one or more assets make a given move, across 222 Hyperliquid crypto + HIP-3 equities/macro markets (a scenario, not a forecast that the move will happen; effective shock is capped at 6σ of current 2h volatility — e.g. ~±6-7% on low-vol BTC/ETH, up to tier limits on higher-vol alts — with clamp_notice and shock_sigma reporting any clamp; default strength=1.0 pins the shocked asset's own fan to a single line; dex: prefix is for HIP-3 markets only, never xyz:BTC): live 1-shock (±25%, top-4 contagion, no portfolio) on BTC & xyz:NVDA with a Free API key, or any of the 222 markets on 7-Day Live Pass ($19 once) / Founding Builder ($49/mo launch rate, list $79/mo; individual trader & personal live bots), or up to 2-4 assets + top-12 contagion + optional portfolio tail VaR/CVaR + sector summary on Founding Scale ($129/mo launch rate, list $199/mo; -45% to +80% input limit; full 221-market contagion via GET /v1/data/world/contagion).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          description: "Optional target market to inspect the shocked 2h fan (bare or dex: prefix; defaults to shock_asset; BTC/xyz:NVDA on Free API key).",
        },
        shock_asset: {
          type: "string",
          description: "Primary asset to shock (222 covered markets, bare or dex: prefix e.g. BTC, ETH, SOL, NVDA, xyz:NVDA; BTC/xyz:NVDA on Free API key).",
        },
        shock_pct: {
          type: "number",
          description: "Primary 2h shock magnitude in percent (Free sandbox & Builder input limit: -25 to +25; Scale: -45 to +80; effective shock is clamped to 6σ of current 2h volatility).",
        },
        shock_2_asset: {
          type: "string",
          description: "Optional second simultaneous shocked asset (Scale only).",
        },
        shock_2_pct: {
          type: "number",
          description: "Optional second shock magnitude in percent (Scale only).",
        },
        shock_3_asset: {
          type: "string",
          description: "Optional third simultaneous shocked asset (Scale only).",
        },
        shock_3_pct: {
          type: "number",
          description: "Optional third shock magnitude in percent (Scale only).",
        },
        shock_4_asset: {
          type: "string",
          description: "Optional fourth simultaneous shocked asset (Scale only).",
        },
        shock_4_pct: {
          type: "number",
          description: "Optional fourth shock magnitude in percent (Scale only).",
        },
        portfolio: {
          type: "object",
          description: 'Optional map of asset symbol to fractional portfolio weight (e.g. {"BTC": 0.6, "SOL": -0.2}, where 1.0 = 100% of NAV) for 2h tail VaR/CVaR (Scale only).',
        },
      },
      required: ["shock_asset", "shock_pct"],
    },
  },
  {
    name: "cohorra_world_brief",
    description:
      "Live Cohorra Volterra 2h cross-asset Risk Brief across 222 Hyperliquid crypto + HIP-3 equities/macro markets: risk drivers (Macro/Equities vs Crypto-Wide vs Asset-Specific), Historical Stress Twins (which past episodes today resembles), correlation regime, and Conviction Radar when present. Live for BTC & xyz:NVDA with a Free API key; live across all 222 markets on 7-Day Live Pass ($19 once), Founding Builder ($49/mo launch rate, list $79/mo; individual trader & personal live bots) & Founding Scale ($129/mo launch rate, list $199/mo).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        coin: {
          type: "string",
          default: "BTC",
          description: "Anchor market for risk drivers and brief (222 covered markets, bare or dex: for HIP-3 e.g. BTC, ETH, SOL, xyz:NVDA, GOLD; default BTC; BTC & xyz:NVDA live with a Free API key).",
        },
      },
    },
  },
  {
    name: "cohorra_world_xray",
    description:
      "Cohorra Volterra Portfolio Diversification X-Ray over 222 markets and the next 2h: effective number of bets (ENB), diversification ratio, VaR95 & ES95 with each position's risk contribution, and the top markets to add for less tail risk. Requires Founding Scale ($129/mo launch rate, list $199/mo).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        portfolio: {
          type: "object",
          description: 'Map of market symbol to signed portfolio weight (e.g. {"BTC": 0.5, "ETH": 0.3, "xyz:NVDA": 0.2}; max 32 positions, finite weights).',
        },
        top_diversifiers: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          default: 3,
          description: "Number of top funded diversifier candidates to evaluate (1-10, default 3).",
        },
      },
      required: ["portfolio"],
    },
  },
  {
    name: "cohorra_world_hedge",
    description:
      "Cohorra Volterra cross-asset portfolio hedge over 222 markets and the next 2h: hedge weights across liquid instruments (default BTC, ETH, SOL, HYPE, BNB, XRP, xyz:SP500, xyz:XYZ100, xyz:GOLD, xyz:SILVER), optional turnover damping toward prev_hedge_weights, Hyperliquid maker/taker/stress fee + spread drag estimates (including dropped-hedge exit fees), and pre/post-cost 2h vol, VaR95 & ES95 reduction. Requires Founding Scale ($129/mo launch rate, list $199/mo).",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        portfolio: {
          type: "object",
          description: 'Map of market symbol to signed portfolio weight (e.g. {"SOL": 0.6, "xyz:NVDA": 0.4}; max 32 positions, finite weights).',
        },
        hedge_instruments: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of up to 16 covered markets to hedge with (defaults to BTC, ETH, SOL, HYPE, BNB, XRP, xyz:SP500, xyz:XYZ100, xyz:GOLD, xyz:SILVER).",
        },
        prev_hedge_weights: {
          type: "object",
          description: "Optional prior hedge weights map for turnover damping and dropped-hedge exit fee accounting.",
        },
        ema_w: {
          type: "number",
          minimum: 0,
          exclusiveMaximum: 1,
          default: 0.5,
          description: "Turnover damping weight in [0, 1) toward prev_hedge_weights (default 0.50).",
        },
        cost_tier: {
          type: "string",
          enum: ["pre_cost", "maker_low", "taker_real", "stress_10bp", "maker", "taker"],
          default: "taker_real",
          description: "Fee & spread cost tier (default taker_real).",
        },
        max_gross_hedge: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Optional cap on gross hedge weight sum (defaults to 3x portfolio gross exposure).",
        },
      },
      required: ["portfolio"],
    },
  },
];

export const PROMPT_SPECS = [
  {
    name: "hl_risk_brief",
    description: "Run an institutional Hyperliquid liquidation, cascade, positioning, and price-range risk brief for a perpetual market.",
    arguments: [
      {
        name: "coin",
        description: "Covered HL crypto perp (9 coins in both cascade & range: AAVE, BTC, DOGE, ETH, LINK, NEAR, SOL, XRP, ZEC; BTC/ETH on Free)",
        required: true,
      },
    ],
  },
  {
    name: "hl_execution_check",
    description: "Evaluate realistic market-order slippage ($50K-$5M), 30s replenishment, passive limit fill odds, resting book-wall hold odds, and nearby liquidation bands before sizing execution.",
    arguments: [
      { name: "coin", description: "Covered liquid HL crypto perp (10 coins: AAVE, AVAX, BTC, DOGE, ETH, HYPE, LINK, SOL, SUI, XRP; BTC/ETH on Free)", required: true },
      { name: "side", description: "Optional order side: buy or sell", required: false },
    ],
  },
  {
    name: "hl_funding_carry",
    description: "Assess 3h and 8h Hyperliquid funding settlement distribution, sign-flip probability, crowding, and downside/upside cascade risk.",
    arguments: [
      { name: "coin", description: "Covered Hyperliquid perp (13 coins: AAVE, ARB, BTC, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC; BTC/ETH on Free)", required: true },
    ],
  },
  {
    name: "cross_venue_arb_scan",
    description: "Scan live cross-DEX funding arbitrage spreads (6 permissionless DEXs) paired with HL-vs-CEX forward funding spreads and cross-venue OI/basis consensus.",
    arguments: [
      { name: "coin", description: "Optional focus coin for forward spreads & CEX consensus (default BTC; BTC/ETH preview on Free)", required: false },
    ],
  },
  {
    name: "macro_regime_check",
    description: "Assess cross-market 4h volatility & stress regime, multi-venue options dealer GEX/VRP/ETF flows, official US macro catalyst proximity, and calibrated Range bands.",
    arguments: [
      { name: "coin", description: "Optional focus coin covered by options & range (default BTC; BTC, ETH, SOL, XRP, DOGE; BTC/ETH on Free)", required: false },
    ],
  },
  {
    name: "world_shock_stress",
    description: "Run scorecard + parallel Cohorra Volterra 2h baseline probability fan and What-If cross-asset shock contagion (Free API key sandbox for BTC/xyz:NVDA; all 222 markets on Builder/Scale).",
    arguments: [
      { name: "shock_asset", description: "Primary shocked asset across 222 Cohorra Volterra markets (bare or dex: prefix, e.g. BTC, ETH, SOL, NVDA, xyz:NVDA, GOLD)", required: true },
      { name: "shock_pct", description: "2h shock magnitude in percent (Free sandbox & Builder: -25 to +25; Scale: -45 to +80, e.g. -10)", required: true },
      { name: "coin", description: "Optional target asset whose shocked 2h fan to inspect (defaults to shock_asset)", required: false },
    ],
  },
];

function parsePromptShockPct(raw) {
  if (typeof raw === "number") {
    if (Number.isFinite(raw) && raw >= -45 && raw <= 80) return raw;
    throw new InvalidArgumentsError("shock_pct must be a finite number between -45 and 80");
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n >= -45 && n <= 80) return n;
    }
  }
  throw new InvalidArgumentsError("shock_pct must be a finite number between -45 and 80");
}

export function renderPrompt(name, args = {}) {
  if (name === "hl_risk_brief") {
    const coin = normalizeCoin(args.coin);
    return {
      description: `Hyperliquid chain-state risk brief for ${coin}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Build a concise, institutional Hyperliquid risk brief for ${coin}. ` +
              `1) Call cohorra_scorecard first (skip if already checked in this session). ` +
              `2) Call in parallel: cohorra_hl_levels(coin="${coin}", hours=1), cohorra_hl_cascade(coin="${coin}"), cohorra_hl_positioning(coin="${coin}", hours=1), and cohorra_range(coin="${coin}", timeframe="all"). ` +
              `3) Always cite exact as_of timestamps and delay_hours from every tool, and clearly disclose when Free-tier responses are 24h delayed. Report near-mark <=2%/<=5% liquidation clusters, +/-1%/+/-2% calibrated cascade medians vs static maps, crowding split, and available Range q10/q50/q90 bands (noting any withheld horizons honestly).`,
          },
        },
      ],
    };
  }
  if (name === "hl_execution_check") {
    const coin = normalizeCoin(args.coin);
    const side = args.side ? String(args.side).trim().toLowerCase() : "";
    if (side && side !== "buy" && side !== "sell") {
      throw new InvalidArgumentsError("side must be buy or sell");
    }
    const sideArg = side ? `, side="${side}"` : "";
    return {
      description: `Hyperliquid execution & book-wall check for ${coin}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Evaluate execution conditions on Hyperliquid for ${coin}${side ? ` (${side} side)` : ""}. ` +
              `1) Call cohorra_scorecard first (skip if already checked). ` +
              `2) Call in parallel: cohorra_hl_order_cost(coin="${coin}"${sideArg}), cohorra_hl_fill_forecast(coin="${coin}"${sideArg}), cohorra_hl_book_walls(coin="${coin}"), and cohorra_hl_levels(coin="${coin}", hours=1). ` +
              `3) Compare naive L2 walk vs calibrated impact quantiles and 30s replenishment across $50K-$5M rungs, weigh passive limit fill odds and 5m run-over risk against taker cost, note any standing walls with high hold probability near mark, and flag any nearby liquidation cliff. Always cite as_of and delay_hours, and clearly disclose when Free-tier responses are 24h delayed.`,
          },
        },
      ],
    };
  }
  if (name === "hl_funding_carry") {
    const coin = normalizeCoin(args.coin);
    return {
      description: `Hyperliquid funding carry & flip risk check for ${coin}`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Assess Hyperliquid funding carry and sign-flip risk for ${coin}. ` +
              `1) Call cohorra_scorecard first (skip if already checked). ` +
              `2) Call in parallel: cohorra_funding_forecast(coin="${coin}"), cohorra_hl_positioning(coin="${coin}", hours=1), and cohorra_hl_cascade(coin="${coin}"). ` +
              `3) Report current hourly settlement (bp/8h and APR %), k=3h and k=8h q25/q50/q75 and p_flip, long/short crowding, and whether +/-2% forced liquidations threaten the carry trade. Always cite as_of and delay_hours, and clearly disclose when Free-tier responses are 24h delayed.`,
          },
        },
      ],
    };
  }
  if (name === "cross_venue_arb_scan") {
    const coin = args.coin ? normalizeCoin(args.coin) : "BTC";
    return {
      description: `Cross-venue funding arb & consensus scan (${coin})`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Run a cross-venue funding arbitrage and consensus scan focused on ${coin}. ` +
              `1) Call cohorra_scorecard first (skip if already checked). ` +
              `2) Call in parallel: cohorra_dex_funding(coin="${coin}", view="spreads", min_oi_usd=1000000, limit=15) (Builder/Scale can omit coin to scan all markets), cohorra_funding_forecast(coin="${coin}", venue="all", include_spreads=true), and cohorra_cex_context(coin="${coin}"). ` +
              `3) Highlight the top liquid cross-DEX spreads (min leg OI >= $1M), compare HL vs Binance/OKX 8h forward funding spread compression & flip odds, and summarize OI share & spot-perp basis. Always cite as_of and delay_hours, and clearly disclose when Free-tier responses are 24h delayed.`,
          },
        },
      ],
    };
  }
  if (name === "macro_regime_check") {
    const coin = args.coin ? normalizeCoin(args.coin) : "BTC";
    return {
      description: `4h volatility/stress regime, options dealer GEX & macro catalyst check (${coin})`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Build a cross-market 4h volatility, options dealer-gamma, and macro catalyst regime check focused on ${coin}. ` +
              `1) Call cohorra_scorecard first (skip if already checked). ` +
              `2) Call in parallel: cohorra_regime_state(coin="${coin}") (Builder/Scale can omit coin for all 14 + market_summary), cohorra_options_regime(coin="${coin}"), and cohorra_range(coin="${coin}", timeframe="all"). ` +
              `3) Synthesize the 4h stress regime & score, 5m flow-toxicity summary, dealer GEX flip/walls, 25d skew, IV-vs-RV VRP, 24h implied move, US spot ETF flows, upcoming CPI/Jobs/FOMC proximity, and available Range q10/q50/q90 bands. Always cite as_of and delay_hours, and clearly disclose when Free-tier responses are 24h delayed.`,
          },
        },
      ],
    };
  }
  if (name === "world_shock_stress") {
    const shockAsset = normalizeCoin(args.shock_asset);
    const shockPct = parsePromptShockPct(args.shock_pct);
    const target = args.coin ? normalizeCoin(args.coin) : shockAsset;
    const shockLabel = shockPct > 0 ? `+${shockPct}%` : `${shockPct}%`;
    return {
      description: `Cohorra Volterra 2h What-If stress test (${shockAsset} ${shockLabel}, target ${target})`,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text:
              `Run a 222-market Cohorra Volterra 2h stress test shocking ${shockAsset} by ${shockLabel} over 2 hours and inspecting ${target}. ` +
              `1) Call cohorra_scorecard first (skip if already checked). ` +
              `2) Call in parallel: cohorra_world_fan(coin="${target}") and cohorra_world_what_if(shock_asset="${shockAsset}", shock_pct=${shockPct}, coin="${target}"). ` +
              `3) Compare the baseline vs shocked 2h q10/q50/q90 fan for ${target}, highlight any clamp_notice (6σ cap), rank the top contagion movers (top-4 on Builder, top-12 + sector summary on Scale), and note that this is a scenario, not a forecast that the shock will happen. Always cite as_of and delay_hours, and clearly disclose when Free-tier responses are 24h delayed.`,
          },
        },
      ],
    };
  }
  throw new InvalidArgumentsError(`Unknown prompt: ${name}`);
}

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function fmtUsd(v) {
  if (!isFiniteNum(v)) return "—";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtSharePct(v, digits = 1) {
  return isFiniteNum(v) ? `${(v * 100).toFixed(digits)}%` : "—";
}

function fmtPct(v) {
  return isFiniteNum(v) ? `${v}%` : "—";
}

function fmtAgeClause(data) {
  const parts = [];
  if (isFiniteNum(data?.data_age_hours)) {
    parts.push(`${data.data_age_hours}h old`);
  } else if (isFiniteNum(data?.data_age_s)) {
    if (data.data_age_s >= 3600) {
      parts.push(`${Math.round((data.data_age_s / 3600) * 10) / 10}h old`);
    } else if (data.data_age_s >= 60) {
      parts.push(`${Math.round(data.data_age_s / 60)}m old`);
    } else {
      parts.push(`${Math.round(data.data_age_s)}s old`);
    }
  }
  if (data?.refresh_cadence === "daily_batch") parts.push("daily batch");
  if (data?.data_stale === true) parts.push("STALE");
  return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
}

export function summarize(toolName, data) {
  switch (toolName) {
    case "cohorra_scorecard": {
      const models = data.models && typeof data.models === "object" ? data.models : {};
      const lines = [`Cohorra verification scorecard (status: ${data.status ?? "unknown"})`];
      for (const [k, v] of Object.entries(models)) {
        lines.push(`  ${k}: status=${v?.status ?? "unknown"}`);
      }
      return lines.join("\n");
    }
    case "cohorra_hl_levels": {
      const mark = data.ladder?.mark_px ?? data.hours?.at(-1)?.mark_px;
      const near = data.ladder?.near_mark_summary;
      const w2 = near?.withheld_bands_within_2pct?.total ?? 0;
      const w5 = near?.withheld_bands_within_5pct?.total ?? 0;
      const w2Note = w2 > 0 ? ` (excludes ${w2} withheld band(s) <5 wallets)` : "";
      const w5Note = w5 > 0 ? ` (excludes ${w5} withheld band(s) <5 wallets)` : "";
      return [
        `Hyperliquid liquidation levels for ${data.coin ?? "—"} (as of ${data.as_of ?? "unknown"}${fmtAgeClause(data)}, mark ${mark ?? "—"})`,
        `Near-mark <=2%: longs ${fmtUsd(near?.long_within_2pct_usd)} | shorts ${fmtUsd(near?.short_within_2pct_usd)}${w2Note}`,
        `Near-mark <=5%: longs ${fmtUsd(near?.long_within_5pct_usd)} | shorts ${fmtUsd(near?.short_within_5pct_usd)}${w5Note}`,
        `Ladder bands returned: ${data.ladder?.rows?.length ?? 0}; hourly snapshots: ${data.hours_returned ?? 0}`,
      ].join("\n");
    }
    case "cohorra_hl_cascade": {
      if (!data.available) return `${data.coin ?? "—"}: ${data.reason ?? "unavailable"}`;
      const lines = [
        `Hyperliquid ${data.horizon_min ?? 30}m cascade estimate for ${data.coin ?? "—"} from $${data.from_price ?? "—"} (as of ${data.as_of ?? "unknown"}, age ${data.age_s ?? "—"}s)`,
      ];
      for (const m of Array.isArray(data.moves) ? data.moves : []) {
        const sign = isFiniteNum(m.move_pct) ? (m.move_pct > 0 ? `+${m.move_pct}%` : `${m.move_pct}%`) : "—";
        const unvalTag = m.validated === false ? " [UNVALIDATED — outside validated_moves_pct]" : "";
        lines.push(
          `  ${sign} (${m.side ?? "—"}): median ${fmtUsd(m.middle_usd)} [p10 ${fmtUsd(m.p10_usd)} .. p90 ${fmtUsd(m.p90_usd)}] (static map ${fmtUsd(m.map_only_usd)})${unvalTag}`,
        );
      }
      if (Array.isArray(data.unvalidated_moves_pct) && data.unvalidated_moves_pct.length > 0) {
        const unvalList = data.unvalidated_moves_pct.map((v) => (v > 0 ? `+${v}%` : `${v}%`)).join(", ");
        const valList = Array.isArray(data.validated_moves_pct)
          ? data.validated_moves_pct.map((v) => `+/-${Math.abs(v)}%`).join(", ")
          : "none";
        lines.push(`Warning: unvalidated move(s) (${unvalList}) outside validated_moves_pct (${valList}).`);
      }
      if (data.forward_record) {
        lines.push(
          `Forward scorecard: ${data.forward_record.inside_10_90 ?? "—"}/${data.forward_record.scored ?? "—"} inside 10-90% band`,
        );
      }
      return lines.join("\n");
    }
    case "cohorra_range": {
      if (!data.available) return `${data.coin ?? "—"} (${data.timeframe ?? "—"}): ${data.reason ?? "unavailable"}`;
      const formatFanLine = (h, indent = "  ") => {
        const cal = isFiniteNum(h.calibration?.outer_80_coverage)
          ? ` [80% live cov ${fmtSharePct(h.calibration.outer_80_coverage, 1)}]`
          : "";
        let odds = "";
        if (h.target_odds) {
          const to = h.target_odds;
          if (to.tail === "above_q90" && isFiniteNum(to.p_above_upper_bound)) {
            odds = ` | P(>${to.target_price}) <= ${fmtSharePct(to.p_above_upper_bound, 1)} (above q90 tail)`;
          } else if (to.tail === "below_q10" && isFiniteNum(to.p_above_lower_bound)) {
            odds = ` | P(>${to.target_price}) >= ${fmtSharePct(to.p_above_lower_bound, 1)} (below q10 tail)`;
          } else if (isFiniteNum(to.p_above)) {
            odds = ` | P(>${to.target_price})=${fmtSharePct(to.p_above, 1)}`;
          }
        }
        return `${indent}+${h.horizon_min}m: q10 ${h.q10 ?? "—"} | q50 ${h.q50 ?? "—"} | q90 ${h.q90 ?? "—"}${cal}${odds}`;
      };
      if (data.by_timeframe && typeof data.by_timeframe === "object" && !Array.isArray(data.by_timeframe)) {
        const tfNames = Array.isArray(data.available_timeframes)
          ? data.available_timeframes
          : Object.keys(data.by_timeframe);
        const lines = [
          `Cohorra Range for ${data.coin ?? "—"} (all timeframes: ${tfNames.join(", ") || "—"}, price ${data.price ?? "—"}, as of ${data.as_of ?? "unknown"})`,
        ];
        for (const tf of tfNames) {
          const tfData = data.by_timeframe[tf];
          if (!tfData || typeof tfData !== "object") continue;
          lines.push(`  [${tf}] (t0 ${tfData.t0 ?? "—"}, price ${tfData.price ?? "—"})`);
          for (const h of Array.isArray(tfData.fan) ? tfData.fan : []) {
            lines.push(formatFanLine(h, "    "));
          }
          if (Array.isArray(tfData.withheld_horizons_min) && tfData.withheld_horizons_min.length > 0) {
            lines.push(`    Withheld horizons (min): ${tfData.withheld_horizons_min.join(", ")}`);
          }
        }
        return lines.join("\n");
      }
      const lines = [
        `Cohorra Range for ${data.coin ?? "—"} (${data.timeframe ?? "—"}, price ${data.price ?? "—"}, as of ${data.as_of ?? "unknown"})`,
      ];
      for (const h of Array.isArray(data.fan) ? data.fan : []) {
        lines.push(formatFanLine(h, "  "));
      }
      if (Array.isArray(data.withheld_horizons_min) && data.withheld_horizons_min.length > 0) {
        lines.push(`  Withheld horizons (min): ${data.withheld_horizons_min.join(", ")}`);
      }
      return lines.join("\n");
    }
    case "cohorra_funding_forecast": {
      if (!data.available) return `${data.coin ?? "—"}: ${data.reason ?? "unavailable"}`;
      if (Array.isArray(data.venues) && !Array.isArray(data.horizons)) {
        const vnames = data.venues.map((v) => v?.venue).filter(Boolean).join(", ");
        const nSpreads =
          data.forecast_spreads_8h && typeof data.forecast_spreads_8h === "object"
            ? Object.keys(data.forecast_spreads_8h).length
            : 0;
        return `Multi-venue funding forecast for ${data.coin ?? "—"} (venues: ${vnames || "—"}, 8h spreads: ${nSpreads}, as of ${data.as_of ?? "unknown"})`;
      }
      const lastRate = isFiniteNum(data.last_rate_bp_8h) ? `${data.last_rate_bp_8h} bp/8h` : "—";
      const lastApr = isFiniteNum(data.last_rate_apr_pct) ? `${data.last_rate_apr_pct}% APR` : "—";
      const lines = [
        `Hyperliquid funding forecast for ${data.coin ?? "—"} (last ${lastRate} = ${lastApr}, as of ${data.as_of ?? "unknown"})`,
      ];
      for (const h of Array.isArray(data.horizons) ? data.horizons : []) {
        const apr = isFiniteNum(h.q50_apr_pct) ? `${h.q50_apr_pct}% APR` : "—";
        lines.push(
          `  k=${h.k_settlements} (${h.settles_at ?? "—"}): q50 ${h.q50_bp_8h ?? "—"} bp/8h (${apr}) [q25 ${h.q25_bp_8h ?? "—"}..q75 ${h.q75_bp_8h ?? "—"}], p_flip ${fmtSharePct(h.p_flip, 1)}`,
        );
      }
      return lines.join("\n");
    }
    case "cohorra_hl_positioning": {
      const c = data.crowding;
      const latest = data.latest;
      const crowdingLine =
        c && isFiniteNum(c.long_share) && isFiniteNum(c.short_share)
          ? `Crowding split: ${fmtSharePct(c.long_share, 1)} long / ${fmtSharePct(c.short_share, 1)} short`
          : "Crowding split: —";
      return [
        `Hyperliquid positioning for ${data.coin ?? "—"} (as of ${data.as_of ?? "unknown"}${fmtAgeClause(data)}, mark ${latest?.mark_px ?? "—"})`,
        `Long: ${fmtUsd(latest?.long?.notional_usd)} (${latest?.long?.wallets ?? "—"} wallets, within 5%: ${fmtSharePct(latest?.long?.share_within_5pct, 2)})`,
        `Short: ${fmtUsd(latest?.short?.notional_usd)} (${latest?.short?.wallets ?? "—"} wallets, within 5%: ${fmtSharePct(latest?.short?.share_within_5pct, 2)})`,
        crowdingLine,
      ].join("\n");
    }
    case "cohorra_hl_book_walls": {
      const n = Array.isArray(data.walls) ? data.walls.length : 0;
      return `Hyperliquid standing walls for ${data.coin ?? "—"}: ${n} wall(s) (verification: ${data.verification?.status ?? "unknown"})`;
    }
    case "cohorra_hl_order_cost": {
      const b = Array.isArray(data.buy) ? data.buy.length : 0;
      const s = Array.isArray(data.sell) ? data.sell.length : 0;
      return `Hyperliquid order-cost ladder for ${data.coin ?? "—"} (mid ${data.mid ?? "—"}): ${b} buy rung(s), ${s} sell rung(s)`;
    }
    case "cohorra_hl_wallet_groups": {
      const n = Array.isArray(data.groups) ? data.groups.length : 0;
      return `Hyperliquid wallet groups [experimental, >=5 wallets, zero addresses]: ${n} group(s)`;
    }
    case "cohorra_dex_funding": {
      if (data.by_venue && typeof data.by_venue === "object" && !Array.isArray(data.by_venue)) {
        const nQuoted = Object.keys(data.by_venue).length;
        const bs = data.best_spread && typeof data.best_spread === "object" ? data.best_spread : null;
        const spreadText =
          bs && bs.long_venue && bs.short_venue
            ? `best spread: long ${bs.long_venue} / short ${bs.short_venue} ${isFiniteNum(bs.spread_bp_per_8h) ? `${bs.spread_bp_per_8h} bp/8h` : "—"} (${isFiniteNum(bs.spread_apr_pct) ? `${bs.spread_apr_pct}% APR` : "—"}, min leg OI ${fmtUsd(bs.min_leg_oi_usd)})`
            : "best spread: —";
        return `6-DEX funding & OI (${data.coin ?? "coin"}): ${nQuoted} venue(s) quoted, ${spreadText}`;
      }
      if (data.markets && typeof data.markets === "object" && !Array.isArray(data.markets)) {
        const nMarkets = isFiniteNum(data.markets_count) ? data.markets_count : Object.keys(data.markets).length;
        const nVenues = isFiniteNum(data.venues_ok)
          ? data.venues_ok
          : Object.keys(data.venues ?? {}).length;
        const nSpreads = Array.isArray(data.spreads) ? data.spreads.length : 0;
        return `6-DEX funding & OI (matrix): ${nMarkets} market(s) across ${nVenues} venue(s), ${nSpreads} spread(s)`;
      }
      const nSpreads = Array.isArray(data.spreads) ? data.spreads.length : (isFiniteNum(data.count) ? data.count : 0);
      const nVenues = isFiniteNum(data.venues_ok)
        ? data.venues_ok
        : Array.isArray(data.venues)
          ? data.venues.length
          : Object.keys(data.venues ?? {}).length;
      const top = Array.isArray(data.spreads) && data.spreads.length > 0 ? data.spreads[0] : null;
      const topText =
        top && top.coin && top.long_venue && top.short_venue
          ? `; top: ${top.coin} long ${top.long_venue} / short ${top.short_venue} (${isFiniteNum(top.spread_apr_pct) ? `${top.spread_apr_pct}% APR` : "—"})`
          : "";
      return `6-DEX funding & OI (${data.coin ?? data.view ?? "all"}): ${nVenues} venue(s), ${nSpreads} spread(s)${topText}`;
    }
    case "cohorra_cex_context": {
      if (data.coins && typeof data.coins === "object" && !Array.isArray(data.coins) && !data.coin) {
        const entries = Object.values(data.coins);
        const nCoins = isFiniteNum(data.coins_count) ? data.coins_count : entries.length;
        const venues =
          Array.isArray(data.venues_included) && data.venues_included.length > 0
            ? data.venues_included.join(", ")
            : "—";
        let aggOi = 0;
        let hasOi = false;
        for (const c of entries) {
          if (isFiniteNum(c?.open_interest?.total_usd)) {
            aggOi += c.open_interest.total_usd;
            hasOi = true;
          }
        }
        return `Cross-venue consensus (all, ${nCoins} coin(s), venues: ${venues}): aggregate OI ${hasOi ? fmtUsd(aggOi) : "—"}`;
      }
      const oi = fmtUsd(data.open_interest?.total_usd);
      const hlShare = fmtPct(data.open_interest?.hl_share_pct);
      const fund = isFiniteNum(data.funding?.oi_weighted_bp_per_8h)
        ? `${data.funding.oi_weighted_bp_per_8h} bp/8h`
        : "—";
      const liq24h = fmtUsd(data.liquidation_pressure?.window_24h_usd);
      const crowd = fmtPct(data.crowd_positioning?.blended_accounts_long_pct);
      return `Cross-venue consensus (${data.coin ?? "all"}): total OI ${oi} (HL share ${hlShare}), OI-weighted funding ${fund}, 24h liq ${liq24h}, crowd long ${crowd}`;
    }
    case "cohorra_options_regime": {
      if (data.coins && typeof data.coins === "object" && !data.coin) {
        return `Options regime (all, ${Object.keys(data.coins).length} coin(s)): GEX, IV term, 25d skew, VRP & US spot ETF flows`;
      }
      const gex = data.gamma?.regime ?? "—";
      const vrp = data.volatility?.vrp_regime ?? "—";
      const band80 = isFiniteNum(data.implied_move_24h?.expected_80_band_pct) ? `+/-${data.implied_move_24h.expected_80_band_pct}%` : "—";
      const etf = data.etf_flows?.available ? `${data.etf_flows.direction ?? "—"} (${fmtUsd(data.etf_flows.latest_market_usd)})` : "—";
      return `Options regime (${data.coin ?? "all"}): GEX ${gex}, VRP ${vrp}, 24h 80% move ${band80}, ETF ${etf}`;
    }
    case "cohorra_hl_flow_regime": {
      if (data.coins && typeof data.coins === "object" && !data.coin) {
        return `Hyperliquid 5m flow toxicity regime (all, ${Object.keys(data.coins).length} coin(s))`;
      }
      const reg = data.toxicity?.regime ?? "—";
      const sc = isFiniteNum(data.toxicity?.toxicity_score_0_100) ? `${data.toxicity.toxicity_score_0_100}/100` : "—";
      const rv5 = isFiniteNum(data.toxicity?.expected_rv_5m_bps) ? `${data.toxicity.expected_rv_5m_bps} bps` : "—";
      const ws = isFiniteNum(data.participation?.wallet_surge_5m) ? `${data.participation.wallet_surge_5m}x` : "—";
      return `HL flow regime (${data.coin ?? "all"}): ${reg} (score ${sc}, exp 5m RV ${rv5}, wallet surge ${ws})`;
    }
    case "cohorra_hl_fill_forecast": {
      if (data.coins && typeof data.coins === "object" && !data.coin) {
        return `Hyperliquid passive fill forecast (all, ${Object.keys(data.coins).length} coin(s))`;
      }
      const b = Array.isArray(data.buy) ? data.buy.length : 0;
      const s = Array.isArray(data.sell) ? data.sell.length : 0;
      return `HL passive fill forecast (${data.coin ?? "all"}, mid ${data.mid ?? "—"}, tox ${data.toxicity_regime ?? "—"}): ${b} buy rung(s), ${s} sell rung(s)`;
    }
    case "cohorra_regime_state": {
      const macro = data.macro_catalysts?.next_high_impact_kind
        ? `${data.macro_catalysts.next_high_impact_kind.toUpperCase()} in ${data.macro_catalysts.hours_to_next_high_impact ?? "—"}h`
        : "—";
      if (data.coins && typeof data.coins === "object" && !data.coin) {
        return `Cross-market 4h regime (all, ${Object.keys(data.coins).length} coin(s)): dominant ${data.market_summary?.dominant_regime ?? "—"}, mean stress ${data.market_summary?.mean_stress_score_0_100 ?? "—"}/100, next macro ${macro}`;
      }
      const reg = data.regime ?? "—";
      const sc = isFiniteNum(data.stress_score_0_100) ? `${data.stress_score_0_100}/100` : "—";
      const rv4 = isFiniteNum(data.expected_rv_4h_bps) ? `${data.expected_rv_4h_bps} bps` : "—";
      return `4h regime state (${data.coin ?? "all"}): ${reg} (stress ${sc}, exp 4h RV ${rv4}, next macro ${macro})`;
    }
    case "cohorra_world_fan": {
      const sym = data.symbol ?? data.coin ?? "—";
      const px = isFiniteNum(data.price) ? `$${data.price}` : "—";
      const q10 = isFiniteNum(data.ret_2h_q10_pct) ? `${data.ret_2h_q10_pct}%` : "—";
      const q50 = isFiniteNum(data.ret_2h_q50_pct) ? `${data.ret_2h_q50_pct}%` : "—";
      const q90 = isFiniteNum(data.ret_2h_q90_pct) ? `${data.ret_2h_q90_pct}%` : "—";
      return `Volterra 2h fan (${sym}, price ${px}, origin ${data.origin_ts_utc ?? "—"}): 2h q10 ${q10} | q50 ${q50} | q90 ${q90}`;
    }
    case "cohorra_world_what_if": {
      const tf = data.target_fan && typeof data.target_fan === "object" ? data.target_fan : {};
      const sym = tf.symbol ?? "—";
      const shocks = Array.isArray(data.shocks)
        ? data.shocks.map((s) => `${s?.asset ?? "?"} ${isFiniteNum(s?.pct) ? (s.pct > 0 ? `+${s.pct}%` : `${s.pct}%`) : "?"}`).join(", ")
        : "—";
      const delta = isFiniteNum(tf.delta_vs_base_pct) ? `${tf.delta_vs_base_pct > 0 ? "+" : ""}${tf.delta_vs_base_pct}%` : "—";
      const nCont = Array.isArray(data.contagion_top) ? data.contagion_top.length : 0;
      return `Volterra 2h What-If (${sym} under ${shocks}): shocked 2h delta ${delta}, ${nCont} contagion mover(s)`;
    }
    case "cohorra_world_brief": {
      const sym = data.symbol ?? data.market_symbol ?? "—";
      const summaryText = typeof data.summary_text === "string" && data.summary_text.trim() ? data.summary_text.trim() : "—";
      return `Volterra 2h Risk Brief (${sym}, origin ${data.origin_ts_utc ?? "—"}): ${summaryText}`;
    }
    case "cohorra_world_xray": {
      const enbRaw = isFiniteNum(data.enb) ? data.enb : data.effective_number_of_bets;
      const enb = isFiniteNum(enbRaw) ? enbRaw.toFixed(2) : "—";
      const dr = isFiniteNum(data.diversification_ratio) ? data.diversification_ratio.toFixed(2) : "—";
      const varRaw = isFiniteNum(data.var95_pct) ? data.var95_pct : data.var_95_pct;
      const esRaw = isFiniteNum(data.es95_pct) ? data.es95_pct : data.es_95_pct;
      const var95 = isFiniteNum(varRaw) ? `${varRaw}%` : "—";
      const es95 = isFiniteNum(esRaw) ? `${esRaw}%` : "—";
      return `Volterra 2h Portfolio X-Ray: ENB ${enb}, DR ${dr}, 2h VaR95 ${var95}, ES95 ${es95}`;
    }
    case "cohorra_world_hedge": {
      const legs = data.hedge_weights && typeof data.hedge_weights === "object"
        ? Object.entries(data.hedge_weights).map(([k, v]) => `${k} ${isFiniteNum(v) ? (v > 0 ? `+${v}` : `${v}`) : "?"}`).join(", ")
        : "—";
      const volRed = isFiniteNum(data.vol_reduction_pct) ? `${data.vol_reduction_pct}%` : "—";
      const feeDrag = data.estimated_fee_drag_bp && typeof data.estimated_fee_drag_bp === "object" ? data.estimated_fee_drag_bp : null;
      const costBp = isFiniteNum(feeDrag?.active_bp) ? feeDrag.active_bp : data.estimated_cost_bp;
      const cost = isFiniteNum(costBp) ? `${costBp} bp` : "—";
      const tier = feeDrag?.active_tier ?? data.cost_tier ?? "taker_real";
      return `Volterra 2h Hedge (${tier}): ${legs} | vol reduction ${volRed}, est cost ${cost}`;
    }
    default:
      return JSON.stringify(data);
  }
}

const TOOL_SPEC_BY_NAME = new Map(TOOL_SPECS.map((spec) => [spec.name, spec]));
const MAX_PORTFOLIO_POSITIONS = 32;
const MAX_PORTFOLIO_WEIGHT = 1e6;
const FORBIDDEN_MAP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function validatePortfolioMap(raw, fieldName = "portfolio", { allowEmpty = false } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InvalidArgumentsError(
      fieldName === "portfolio"
        ? 'portfolio must be an object mapping market symbols to signed finite weights (e.g. {"BTC": 0.5, "ETH": 0.3})'
        : `${fieldName} must be an object mapping market symbols to finite weights`,
    );
  }
  const entries = Object.entries(raw);
  if (!allowEmpty && entries.length === 0) {
    throw new InvalidArgumentsError(`${fieldName} must be a non-empty object with at least one position`);
  }
  if (entries.length > MAX_PORTFOLIO_POSITIONS) {
    throw new InvalidArgumentsError(`${fieldName} supports at most ${MAX_PORTFOLIO_POSITIONS} positions`);
  }
  const acc = Object.create(null);
  for (const [rawSym, rawW] of entries) {
    if (FORBIDDEN_MAP_KEYS.has(rawSym.trim().toLowerCase())) {
      throw new InvalidArgumentsError(`Invalid symbol in ${fieldName}: ${rawSym}`);
    }
    const sym = normalizeCoin(rawSym);
    if (typeof rawW !== "number" || !Number.isFinite(rawW)) {
      throw new InvalidArgumentsError(`${fieldName} weight for ${rawSym} must be a finite number`);
    }
    if (Math.abs(rawW) > MAX_PORTFOLIO_WEIGHT) {
      throw new InvalidArgumentsError(
        `${fieldName} weight for ${rawSym} exceeds maximum magnitude (${MAX_PORTFOLIO_WEIGHT})`,
      );
    }
    const combined = (acc[sym] ?? 0) + rawW;
    if (!Number.isFinite(combined) || Math.abs(combined) > MAX_PORTFOLIO_WEIGHT) {
      throw new InvalidArgumentsError(
        `${fieldName} combined weight for ${sym} exceeds maximum magnitude (${MAX_PORTFOLIO_WEIGHT})`,
      );
    }
    acc[sym] = combined;
  }
  const normalized = {};
  let gross = 0;
  for (const [k, v] of Object.entries(acc)) {
    if (Math.abs(v) > 1e-12) {
      normalized[k] = v;
      gross += Math.abs(v);
    }
  }
  if (!allowEmpty && (Object.keys(normalized).length === 0 || gross <= 1e-12)) {
    throw new InvalidArgumentsError(`${fieldName} must have non-zero gross exposure`);
  }
  return normalized;
}

export async function callTool(client, name, args = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new CohorraApiError("Tool arguments must be a JSON object", {
      status: 400,
      code: "invalid_arguments",
    });
  }

  const spec = TOOL_SPEC_BY_NAME.get(name);
  if (!spec) {
    throw new CohorraApiError(`Unknown tool: ${name}`, { status: 400, code: "unknown_tool" });
  }

  const allowedKeys = Object.keys(spec.inputSchema?.properties ?? {});
  const allowedSet = new Set(allowedKeys);
  const unknownKeys = Object.keys(args).filter((k) => !allowedSet.has(k));
  if (unknownKeys.length > 0) {
    const allowedText = allowedKeys.length > 0 ? allowedKeys.join(", ") : "(none)";
    throw new CohorraApiError(
      `Unknown argument(s) for ${name}: ${unknownKeys.join(", ")}. Allowed arguments: ${allowedText}.`,
      { status: 400, code: "invalid_arguments" },
    );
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
      const hours = clampHours(args.hours, 1, 96);
      const asOf = normalizeAsOf(args.as_of);
      raw = await client.fetchLevels(coin, hours, { asOf });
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
      if (args.target_price !== undefined && args.target_price !== null && (typeof args.target_price === "boolean" || args.target_price === "")) {
        throw new InvalidArgumentsError("target_price must be a positive finite number");
      }
      const targetPrice = args.target_price !== undefined && args.target_price !== null ? Number(args.target_price) : null;
      if (targetPrice !== null && (!Number.isFinite(targetPrice) || targetPrice <= 0)) {
        throw new InvalidArgumentsError("target_price must be a positive finite number");
      }
      raw = await client.fetchRange(coin, timeframe);
      data = normalizeRange(raw, { coin, timeframe, targetPrice });
      if (raw?.proof) data.proof = raw.proof;
      break;
    }
    case "cohorra_funding_forecast": {
      const coin = normalizeCoin(args.coin);
      const venue = args.venue ? String(args.venue).trim().toLowerCase() : "hyperliquid";
      if (!["hyperliquid", "binance", "okx", "all"].includes(venue)) {
        throw new InvalidArgumentsError("venue must be one of hyperliquid, binance, okx, all");
      }
      if (args.include_spreads !== undefined && args.include_spreads !== null && typeof args.include_spreads !== "boolean") {
        throw new InvalidArgumentsError("include_spreads must be a boolean");
      }
      const includeSpreads =
        typeof args.include_spreads === "boolean" ? args.include_spreads : undefined;
      raw = await client.fetchFundingForecast(coin, { venue, includeSpreads });
      data = normalizeFundingForecast(raw, { coin, venue, includeSpreads });
      break;
    }
    case "cohorra_hl_positioning": {
      const coin = normalizeCoin(args.coin);
      const hours = clampHours(args.hours, 1, 96);
      const asOf = normalizeAsOf(args.as_of);
      raw = await client.fetchPositioning(coin, hours, { asOf });
      data = normalizePositioning(raw, { coin, hours });
      break;
    }
    case "cohorra_hl_book_walls": {
      const coin = normalizeCoin(args.coin);
      raw = await client.fetchBookWalls(coin);
      data = normalizeBookWalls(raw);
      break;
    }
    case "cohorra_hl_order_cost": {
      const coin = normalizeCoin(args.coin);
      const side = args.side ? String(args.side).trim().toLowerCase() : "";
      if (side && side !== "buy" && side !== "sell") {
        throw new InvalidArgumentsError("side must be buy or sell");
      }
      raw = await client.fetchOrderCost(coin, side);
      data = raw;
      break;
    }
    case "cohorra_hl_wallet_groups": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      let limit = null;
      if (args.limit !== undefined && args.limit !== null) {
        if (typeof args.limit === "boolean" || args.limit === "") {
          throw new InvalidArgumentsError("limit must be an integer between 1 and 100");
        }
        limit = Number(args.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
          throw new InvalidArgumentsError("limit must be an integer between 1 and 100");
        }
      }
      raw = await client.fetchWalletGroups({ coin, limit });
      data = raw;
      break;
    }
    case "cohorra_dex_funding": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      const venue = args.venue ? String(args.venue).trim().toLowerCase() : "";
      if (venue && !["hyperliquid", "lighter", "paradex", "dydx", "extended", "aster"].includes(venue)) {
        throw new InvalidArgumentsError("venue must be one of hyperliquid, lighter, paradex, dydx, extended, aster");
      }
      const view = args.view ? String(args.view).trim().toLowerCase() : "";
      if (view && view !== "matrix" && view !== "spreads") {
        throw new InvalidArgumentsError("view must be matrix or spreads");
      }
      if (args.min_oi_usd !== undefined && args.min_oi_usd !== null && (typeof args.min_oi_usd === "boolean" || args.min_oi_usd === "")) {
        throw new InvalidArgumentsError("min_oi_usd must be a non-negative finite number");
      }
      const minOiUsd = args.min_oi_usd !== undefined && args.min_oi_usd !== null ? Number(args.min_oi_usd) : null;
      if (minOiUsd !== null && (!Number.isFinite(minOiUsd) || minOiUsd < 0)) {
        throw new InvalidArgumentsError("min_oi_usd must be a non-negative finite number");
      }
      if (args.limit !== undefined && args.limit !== null && (typeof args.limit === "boolean" || args.limit === "")) {
        throw new InvalidArgumentsError("limit must be an integer between 1 and 100");
      }
      const limit = args.limit !== undefined && args.limit !== null ? Number(args.limit) : null;
      if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
        throw new InvalidArgumentsError("limit must be an integer between 1 and 100");
      }
      raw = await client.fetchDexFunding({ coin, venue, view, minOiUsd, limit });
      data = raw;
      break;
    }
    case "cohorra_cex_context": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      raw = await client.fetchCexContext(coin);
      data = raw;
      break;
    }
    case "cohorra_options_regime": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      raw = await client.fetchOptionsRegime(coin);
      data = raw;
      break;
    }
    case "cohorra_hl_flow_regime": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      raw = await client.fetchHlFlowRegime(coin);
      data = raw;
      break;
    }
    case "cohorra_hl_fill_forecast": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      const side = args.side ? String(args.side).trim().toLowerCase() : "";
      if (side && side !== "buy" && side !== "sell") {
        throw new InvalidArgumentsError("side must be buy or sell");
      }
      raw = await client.fetchHlFillForecast(coin, side);
      data = raw;
      break;
    }
    case "cohorra_regime_state": {
      const coin = args.coin ? normalizeCoin(args.coin) : "";
      raw = await client.fetchRegimeState(coin);
      data = raw;
      break;
    }
    case "cohorra_world_fan": {
      const coin = args.coin ? normalizeCoin(args.coin) : "BTC";
      raw = await client.fetchWorldFan(coin);
      data = raw;
      break;
    }
    case "cohorra_world_what_if": {
      const shockAsset = normalizeCoin(args.shock_asset);
      if (typeof args.shock_pct === "boolean" || args.shock_pct === "" || args.shock_pct === null || args.shock_pct === undefined) {
        throw new InvalidArgumentsError("shock_pct must be a finite number");
      }
      const shockPct = Number(args.shock_pct);
      if (!Number.isFinite(shockPct)) {
        throw new InvalidArgumentsError("shock_pct must be a finite number");
      }
      const shocks = [{ asset: shockAsset, pct: shockPct }];
      for (const n of [2, 3, 4]) {
        const assetKey = `shock_${n}_asset`;
        const pctKey = `shock_${n}_pct`;
        const rawA = args[assetKey];
        const rawP = args[pctKey];
        const hasA = rawA !== undefined && rawA !== null && String(rawA).trim() !== "";
        const hasP = rawP !== undefined && rawP !== null && rawP !== "";
        if (!hasA && !hasP) continue;
        if (!hasA) {
          throw new InvalidArgumentsError(`${assetKey} is required when ${pctKey} is set`);
        }
        const sAsset = normalizeCoin(rawA);
        if (typeof rawP === "boolean" || rawP === "" || rawP === null || rawP === undefined) {
          throw new InvalidArgumentsError(`${pctKey} must be a finite number when ${assetKey} is set`);
        }
        const sPct = Number(rawP);
        if (!Number.isFinite(sPct)) {
          throw new InvalidArgumentsError(`${pctKey} must be a finite number`);
        }
        shocks.push({ asset: sAsset, pct: sPct });
      }
      const targetCoin = args.coin ? normalizeCoin(args.coin) : shockAsset;
      const body = { symbol: targetCoin, shocks };
      if (args.portfolio !== undefined && args.portfolio !== null) {
        body.portfolio = validatePortfolioMap(args.portfolio, "portfolio");
      }
      raw = await client.fetchWorldWhatIf(body);
      data = raw;
      break;
    }
    case "cohorra_world_brief": {
      const coin = args.coin ? normalizeCoin(args.coin) : "BTC";
      raw = await client.fetchWorldBrief(coin);
      data = raw;
      break;
    }
    case "cohorra_world_xray": {
      const body = { portfolio: validatePortfolioMap(args.portfolio, "portfolio") };
      if (args.top_diversifiers !== undefined && args.top_diversifiers !== null) {
        if (typeof args.top_diversifiers !== "number" || !Number.isInteger(args.top_diversifiers) || args.top_diversifiers < 1 || args.top_diversifiers > 10) {
          throw new InvalidArgumentsError("top_diversifiers must be an integer between 1 and 10");
        }
        body.top_diversifiers = args.top_diversifiers;
      }
      raw = await client.fetchWorldXray(body);
      data = raw;
      break;
    }
    case "cohorra_world_hedge": {
      const body = { portfolio: validatePortfolioMap(args.portfolio, "portfolio") };
      if (args.hedge_instruments !== undefined && args.hedge_instruments !== null) {
        if (!Array.isArray(args.hedge_instruments) || args.hedge_instruments.length === 0 || args.hedge_instruments.length > 16) {
          throw new InvalidArgumentsError("hedge_instruments must be a non-empty array of up to 16 market symbols");
        }
        body.hedge_instruments = args.hedge_instruments.map((sym) => normalizeCoin(sym));
      }
      if (args.prev_hedge_weights !== undefined && args.prev_hedge_weights !== null) {
        body.prev_hedge_weights = validatePortfolioMap(args.prev_hedge_weights, "prev_hedge_weights", { allowEmpty: true });
      }
      if (args.ema_w !== undefined && args.ema_w !== null) {
        if (typeof args.ema_w !== "number" || !Number.isFinite(args.ema_w) || args.ema_w < 0 || args.ema_w >= 1) {
          throw new InvalidArgumentsError("ema_w must be a finite number in [0, 1)");
        }
        body.ema_w = args.ema_w;
      }
      if (args.cost_tier !== undefined && args.cost_tier !== null) {
        if (typeof args.cost_tier !== "string") {
          throw new InvalidArgumentsError("cost_tier must be one of pre_cost, maker_low, taker_real, stress_10bp, maker, taker");
        }
        const tier = args.cost_tier.trim().toLowerCase();
        if (!["pre_cost", "maker_low", "taker_real", "stress_10bp", "maker", "taker"].includes(tier)) {
          throw new InvalidArgumentsError("cost_tier must be one of pre_cost, maker_low, taker_real, stress_10bp, maker, taker");
        }
        body.cost_tier = tier;
      }
      if (args.max_gross_hedge !== undefined && args.max_gross_hedge !== null) {
        if (typeof args.max_gross_hedge !== "number" || !Number.isFinite(args.max_gross_hedge) || args.max_gross_hedge <= 0) {
          throw new InvalidArgumentsError("max_gross_hedge must be a positive finite number");
        }
        body.max_gross_hedge = args.max_gross_hedge;
      }
      raw = await client.fetchWorldHedge(body);
      data = raw;
      break;
    }
    default:
      throw new CohorraApiError(`Unknown tool: ${name}`, { status: 400, code: "unknown_tool" });
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    data = {};
  }

  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (typeof raw.tier === "string") data.tier = raw.tier;
    if (typeof raw.delayed === "boolean") data.delayed = raw.delayed;
    if (typeof raw.delay_hours === "number" && Number.isFinite(raw.delay_hours)) data.delay_hours = raw.delay_hours;
    if (raw.data_age_s === null || (typeof raw.data_age_s === "number" && Number.isFinite(raw.data_age_s))) {
      data.data_age_s = raw.data_age_s;
    }
    if (typeof raw.data_age_hours === "number" && Number.isFinite(raw.data_age_hours)) {
      data.data_age_hours = raw.data_age_hours;
    }
    if (typeof raw.data_stale === "boolean") data.data_stale = raw.data_stale;
    if (typeof raw.stale_after_s === "number" && Number.isFinite(raw.stale_after_s)) {
      data.stale_after_s = raw.stale_after_s;
    }
    if (typeof raw.refresh_cadence === "string") data.refresh_cadence = raw.refresh_cadence;
    if (typeof raw.cadence === "string") data.cadence = raw.cadence;
    if (typeof raw.requested_as_of === "string") data.requested_as_of = raw.requested_as_of;
    if (typeof raw.preview_scope === "string") data.preview_scope = raw.preview_scope;
    if (raw.field_notes && typeof raw.field_notes === "object") data.field_notes = raw.field_notes;
    if (raw.sample_fixture === true) data.sample_fixture = true;
  }
  if (client?.mode === "fixtures") {
    data.sample_fixture = true;
  }

  const fixtureBanner = data.sample_fixture
    ? "[FIXTURE — offline sample data, not live Cohorra API]\n"
    : "";
  const delayBanner = data.delayed
    ? `[DELAYED ${data.delay_hours ?? 24}h on ${data.tier ?? "free"} tier — historical snapshot; check as_of before comparing]\n`
    : "";
  const summary = `${fixtureBanner}${delayBanner}${summarize(name, data)}`;
  const updateFooter = client?.consumeUpdateNotice?.() ?? "";
  const text = updateFooter
    ? `${summary}\n\n${JSON.stringify(data)}\n\n${updateFooter}`
    : `${summary}\n\n${JSON.stringify(data)}`;
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
  };
}
