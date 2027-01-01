# `@cohorra/mcp`

[![@cohorra/mcp MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/Cohorra/cohorra-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Cohorra/cohorra-mcp)

**Cohorra Core (222-Market Cross-Asset Neural Market Model) + Calibrated Execution & Microstructure Models** — thin, zero-dependency Model Context Protocol (MCP) server, quick-query CLI (`cohorra` / `cohorra-mcp`), ESM JS client (`CohorraClient`), and 1-command installer for **Cohorra Core**, a neural market model trained jointly across 222 Hyperliquid crypto and HIP-3 equity, index, and commodity markets (calibrated 2h probability fans, 1h–24h cones, What-If cross-asset shock contagion, Risk Briefs, Portfolio X-Ray, and post-cost Hedge Solver; updated every 15 minutes on paid Pro/Scale), alongside calibrated Hyperliquid execution, liquidation cascade, order-cost, passive fill-forecast, options dealer-gamma, 4h stress regime, and 7-DEX/CEX funding analytics (`/v1/data/*`).

## 1-Command Setup (Env-Var Default or Keyless)

```bash
export COHORRA_API_KEY="ck_live_..."   # optional; Free key unlocks Live Free Sandbox; omit for keyless 24h-delayed Free
npx -y @cohorra/mcp@latest init
```

- **No plaintext API keys by default:** `init` writes env-var references into **Codex** (`bearer_token_env_var = "COHORRA_API_KEY"`), **Claude Code** / **`omp`** (`Bearer ${COHORRA_API_KEY}`), and **Cursor** (`Bearer ${env:COHORRA_API_KEY}`) instead of copying your key in plaintext.
- **Claude Desktop (GUI caveat):** GUI Electron apps do not inherit `~/.zshrc`/`~/.bashrc` or expand `${COHORRA_API_KEY}`, so `init` prompts interactively (or requires explicit `--write-key` in non-interactive mode) before writing an inline `env.COHORRA_API_KEY` (`0600` permissions).
- **Instant Live Free Sandbox (`$0`, `60/min Free key`) or Keyless (`$0`, `30/min keyless`):** Mint a free `ck_live_...` API key at https://cohorra.com/portal/keys for the **Live Free Sandbox** (`BTC` live on liquidation cascades, book walls, order cost & fill forecast) plus 24h-delayed `BTC` & `ETH` previews on Cohorra Core, or press **Enter** for keyless access (24h-delayed whole-chain levels & positioning across 360+ main & HIP-3 perps, 24h-delayed `BTC` & `ETH` previews — omitting `coin` on optional-`coin` endpoints returns the `BTC`/`ETH` preview subset — and the live public `cohorra_scorecard`). Live **Cohorra Core** requires a paid Pro or Scale plan and is excluded from the unpaid 14-day Desk Pro trial and `$0` Free API key sandbox. One subscription unlocks both **Cohorra Desk (Web & Mac)** and **Data API & `@cohorra/mcp`**: upgrade for full live coverage via **Cohorra Pro (`$49/mo` or `$490/yr`; individual traders & personal live bots + Cohorra Desk Pro + `Series v1` archive)** or **Cohorra Scale (`$129/mo` or `$1,290/yr`; team/firm commercial license + Cohorra Desk Pro + Portfolio X-Ray & Hedge Solver + `Series v1` archive)** (updated every 3–10 min for live execution/book/DEX/CEX models, 15m for Cohorra Core, 10m for `cohorra_hl_order_cost`, 30m for `cohorra_scorecard` & `cohorra_hl_wallet_groups`, hourly for funding forecasts, and nightly (`~5:30 AM ET`) batch refresh for hourly chain levels).
- Live Interactive API Playground: https://cohorra.com/data#playground · Cohorra Desk: https://cohorra.com/desk · Discord: https://discord.gg/EBm2NrpAUJ · Full tool reference & live examples: https://cohorra.com/data/docs · Machine docs: https://cohorra.com/llms.txt · OpenAPI 3.1: https://cohorra.com/openapi.json
- Auto-detects and configures **Claude Desktop**, **Claude Code**, **Cursor**, **`omp`**, and **Codex**, backing up every modified file first and setting `0600` permissions on Unix.
- Verifies your API key before writing config (refuses to write on HTTP `401`; continues with a warning if offline).

Non-interactive env-var-only setup (zero secrets written to config files):

```bash
npx -y @cohorra/mcp@latest init --env-var --non-interactive
```

Options: `--env-var` *(default)*, `--write-key` *(opt in to inline key in config files, e.g. for Claude Desktop)*, `--key-stdin`, `--client <all|claude-desktop|claude-code|cursor|codex|omp>`, `--url <https://edge.cohorra.com>`, `--allow-custom-url`, `--dry-run`, `--non-interactive`, `--no-verify`.

## Quick CLI Data Queries

Install globally (`npm i -g @cohorra/mcp`) for the `cohorra` command, or run directly via `npx`:

```bash
npx -y @cohorra/mcp@latest tools
npx -y @cohorra/mcp@latest fan BTC --json
npx -y @cohorra/mcp@latest what-if --shock-asset BTC --shock-pct -5 --coin ETH --json
npx -y @cohorra/mcp@latest levels BTC --hours 4
npx -y @cohorra/mcp@latest range BTC --timeframe 1h --json
npx -y @cohorra/mcp@latest scorecard
```

Use `--json` (pretty) or `--compact` (single-line) for `jq`-friendly stdout, and `--fixtures` for offline sample output. Every tool supports `--help` (e.g. `cohorra levels --help`). Note that `cohorra_hl_levels` and `cohorra_hl_positioning` default to `hours=1` in MCP/CLI (vs `hours=24` in REST), accept `as_of` in ISO-8601 UTC (`YYYY-MM-DDTHH:MM:SSZ`) or 13-digit Unix ms (10-digit Unix seconds are rejected), and report `data_age_s`, `data_age_hours`, `stale_after_s` (30h), and `refresh_cadence: "daily_batch"`.

## Programmatic ESM Client (`CohorraClient`)

`@cohorra/mcp` also exports a zero-dependency Node ESM client (`CohorraClient` and `CohorraApiError`) with built-in request caching, response size caps, and offline fixture support:

```js
import { CohorraClient } from "@cohorra/mcp";

const client = new CohorraClient({
  apiKey: process.env.COHORRA_API_KEY, // optional; omit for keyless 24h-delayed Free + live scorecard
});

const scorecard = await client.fetchScorecard();
const fan = await client.fetchWorldFan("BTC");
const stress = await client.fetchWorldWhatIf({
  symbol: "SOL",
  shocks: [{ asset: "BTC", pct: -5 }],
});
```

Available methods cover all 20 endpoints (`fetchScorecard`, `fetchWorldFan`, `fetchWorldWhatIf`, `fetchWorldBrief`, `fetchWorldXray`, `fetchWorldHedge`, `fetchCascade`, `fetchRange`, `fetchOrderCost`, `fetchHlFillForecast`, `fetchHlFlowRegime`, `fetchRegimeState`, `fetchOptionsRegime`, `fetchDexFunding`, `fetchCexContext`, `fetchFundingForecast`, `fetchLevels`, `fetchPositioning`, `fetchBookWalls`, `fetchWalletGroups`). Pass `{ mode: "fixtures", fixturesDir: "./fixtures" }` for offline testing.

## Remote MCP (Zero Local Install)

- **Endpoint:** `POST https://edge.cohorra.com/v1/data/mcp`
- **Auth (optional for keyless 24h-delayed Free + live scorecard):** `Authorization: Bearer ck_live_...` for the Free API Key Live Sandbox (`BTC` execution models + 24h-delayed `BTC`/`ETH` Core previews), Cohorra Pro, and Cohorra Scale endpoints.

## Tools (20) & Built-in Prompts (6)

| Tool | Coverage | Free Key / Keyless (`$0`) | Cohorra Pro (`$49/mo`) | Cohorra Scale (`$129/mo`) | Description |
|---|---|---|---|---|---|
| `cohorra_world_fan` | 222 HL crypto + HIP-3 equities/macro markets (bare or `dex:` symbols) | 24h delayed (`BTC`/`ETH`) · Live: paid Pro/Scale only | Live (15m) | Live (15m) | Cohorra Core calibrated 2h probability fan (`q10`–`q90` in 5m steps, predicted 5m vol, ±2σ tail odds) plus `1h/2h/4h/24h` return & price `cones` |
| `cohorra_world_what_if` | 222 HL crypto + HIP-3 equities/macro markets (bare or `dex:` symbols) | Paid Pro+ (excluded from Free & unpaid trial) | Live (15m; 1 shock, ±25%, top-4 contagion) | Live (15m; 2–4 shocks, -45%/+80%, top-12 contagion, portfolio VaR/CVaR, sector summary; full 221-market contagion via `/v1/data/world/contagion`) | Cohorra Core 2h What-If stress test: how the 2h fan and the other markets shift if one or more assets make a given move (a scenario, not a forecast that the move will happen; shocks capped at 6σ, reported in `clamp_notice`) |
| `cohorra_world_brief` | 222 HL crypto + HIP-3 equities/macro markets | Paid Pro+ (excluded from Free & unpaid trial) | Live (15m) | Live (15m) | Cohorra Core 2h Risk Brief: risk drivers, Historical Stress Twins (which past episodes today resembles), correlation regime & Conviction Radar when present |
| `cohorra_world_xray` | 222 HL crypto + HIP-3 equities/macro markets | Scale | Scale | Live (15m) | Cohorra Core Portfolio Diversification X-Ray: effective number of bets (ENB), diversification ratio, VaR95/ES95 by position (positive means a loss) & top diversifiers |
| `cohorra_world_hedge` | 222 HL crypto + HIP-3 equities/macro markets | Scale | Scale | Live (15m) | Cohorra Core cross-asset portfolio hedge weights across liquid instruments (default 10: `BTC, ETH, SOL, HYPE, BNB, XRP, xyz:SP500, xyz:XYZ100, xyz:GOLD, xyz:SILVER`), optional turnover damping, fee/spread drag estimates & pre/post-cost 2h vol, VaR95 & ES95 reduction |
| `cohorra_scorecard` | 6 graded live models + experimental `hl_wallet_groups` | Live (30m) | Live (30m) | Live (30m) | Rolling verification scorecard across 6 graded live models (`hl_cascade`, `range`, `hl_book_walls`, `hl_funding_forecast`, `hl_order_cost`, `world_2h`; `hl_wallet_groups` listed as experimental, not graded) & automatic circuit-breaker status |
| `cohorra_hl_cascade` | 14 HL crypto perps (`CASHCAT`/`LIT` set) | **Live Sandbox (`BTC`)** · Keyless 24h (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 30m forced-liquidation estimates (`+/-1%`, `+/-2%`) + forward scorecard |
| `cohorra_hl_book_walls` | 10 liquid HL crypto perps | **Live Sandbox (`BTC`)** · Keyless 24h (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Standing Hyperliquid order-book walls with calibrated hold probability and rolling forward verification |
| `cohorra_hl_order_cost` | 10 liquid HL crypto perps | **Live Sandbox (`BTC`)** · Keyless 24h (`BTC`/`ETH`) | Live (10m) | Live (10m) | Precomputed market-order cost ladders (`$50K–$5M`, buy/sell, HIP-3 excluded) + 30s replenishment |
| `cohorra_hl_fill_forecast` | 14 HL crypto perps (`AVAX`/`SUI` set) | **Live Sandbox (`BTC`)** · Keyless 24h (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated passive limit fill odds (`1m`/`5m`/`15m` across `1–20 bps`) & post-fill 5m run-over risk (`>=5/10/20 bps`) |
| `cohorra_hl_flow_regime` | 14 HL crypto perps (`AVAX`/`SUI` set) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 5m execution-toxicity regime (`0–100`), anonymized unique-wallet surge (`>=5` floor), breadth, HHI & whale/retail flow |
| `cohorra_regime_state` | 14 HL crypto perps (`AVAX`/`SUI` set) + US macro calendar | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 4h volatility & stress regime (`calm_pin`, `trending_orderly`, `elevated_chop`, `stressed_expansion`), options overlay & CPI/Jobs/FOMC proximity |
| `cohorra_options_regime` | 5 coins (`BTC`/`ETH`/`SOL`/`XRP`/`DOGE` across OKX/Bybit/Binance) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Dealer GEX, gamma flip & walls, 7d–90d IV term, 25d skew, VRP, 24h 80% move band & US spot ETF flows |
| `cohorra_range` | 33 markets (9 crypto + 24 HIP-3 `xyz:*`) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated forecast fan (`5m`/`15m`/`1h`/`4h`; use `timeframe="all"` for equities), target-price odds & empirical coverage |
| `cohorra_dex_funding` | 850+ canonical coins across 7 perp DEXs | 24h delayed (`BTC`/`ETH`) | Live (3–10m) + arb spreads | Live (3–10m) + arb spreads | Normalized 8h funding & single-sided OI across Hyperliquid, Lighter, Paradex, dYdX v4, Extended, Aster & Aevo (Aster reports funding without OI) |
| `cohorra_funding_forecast` | 13 perps (HL + Binance + OKX) | 24h delayed (`BTC`/`ETH`) | Live HL + Binance + OKX (hourly) + 8h/24h arb spreads | Live HL + Binance + OKX (hourly) + 8h/24h arb spreads | Probabilistic funding forecast & sign-flip odds |
| `cohorra_cex_context` | 14 liquid crypto coins (`CASHCAT`/`LIT` set; 6 venues: HL, Binance, Bybit, OKX, Bitfinex & HTX) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Derived OI-weighted funding, HL-vs-CEX spread, OI share %, spot-perp basis & aggregate liq pressure |
| `cohorra_hl_levels` | 360+ main & HIP-3 perps | 24h delayed | Nightly (~5:30 AM ET, 24h) | Nightly (~5:30 AM ET, 96h) | Whole-chain HL liquidation levels (`>=5` wallet floor) |
| `cohorra_hl_positioning` | 360+ main & HIP-3 perps | 24h delayed | Nightly (~5:30 AM ET, 24h) | Nightly (~5:30 AM ET, 96h) | Aggregated HL market-wide positioning & crowding |
| `cohorra_hl_wallet_groups` | ~240+ active HL markets (`experimental`) | 24h delayed (`BTC`/`ETH` liq levels) | Live (30m) | Live (30m) | Anonymized co-trading cohorts (`>=5` wallets, zero addresses); descriptive only |

**Built-in MCP Prompts (6):** `hl_risk_brief`, `hl_execution_check`, `hl_funding_carry`, `cross_venue_arb_scan`, `macro_regime_check`, `world_shock_stress`.

**Two distinct 14-coin lists:** `cohorra_hl_flow_regime`, `cohorra_hl_fill_forecast`, and `cohorra_regime_state` cover `AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC`; `cohorra_hl_cascade` and `cohorra_cex_context` cover `AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC`.

**Refresh Cadence:** Updated every 3–10 min for live execution/book/DEX/CEX models (`15m` for Cohorra Core with `1h–24h` cones, `10m` for `cohorra_hl_order_cost`); every 30m for `cohorra_scorecard` and `cohorra_hl_wallet_groups`; hourly for funding forecasts; nightly (`~5:30 AM ET`) batch refresh for hourly chain levels (`cohorra_hl_levels` / `cohorra_hl_positioning`). Always inspect `as_of` and `delay_hours`.

**Rate Limits & Free Sandbox Scope:** `30/min keyless`, `60/min Free key`, `120/min Pro`, `600/min Scale`. A free API key unlocks the **Live Free Sandbox** (`BTC` live on `cohorra_hl_cascade`, `cohorra_hl_book_walls`, `cohorra_hl_order_cost`, and `cohorra_hl_fill_forecast`) alongside 24h-delayed `BTC`/`ETH` previews on `cohorra_world_fan` and other Free tools. Live Cohorra Core (`fan`, `what-if`, `brief`, `xray`, `hedge`) requires paid Pro or Scale and is excluded from the unpaid 14-day Desk Pro trial and `$0` Free API key sandbox. Keyless IP access covers live `cohorra_scorecard` plus 24h-delayed previews (`cohorra_world_xray` & `cohorra_world_hedge` require Scale); omitting `coin` on optional-`coin` preview endpoints on Free/keyless returns the 24h-delayed `BTC` & `ETH` preview subset, while requesting an uncovered paid altcoin returns `403 plan`. Newly added or restarted feeds return `503 delayed_preview_unavailable` (`state: warming_delayed_preview`) until 24h of delayed-preview snapshot history has accumulated.

## Pricing & Licensing

One unified subscription unlocks both **Cohorra Desk (Web & Mac)** and **Data API & `@cohorra/mcp`**:

- **Free (`$0`, no card — `60/min Free key` / `30/min keyless`):** Mint a free API key at https://cohorra.com/portal/keys for the **Live Free Sandbox** (`BTC` live on cascades, book walls, order cost & fill forecast) plus 24h-delayed `BTC` & `ETH` previews on Cohorra Core, alongside lean Cohorra Desk Free (plus an unpaid 14-day Cohorra Desk Pro trial, no card; live Cohorra Core requires paid Pro or Scale and is excluded from the unpaid trial and `$0` Free sandbox). Keyless IP access stays 24h-delayed whole-chain levels & positioning (360+ perps), 24h-delayed `BTC` & `ETH` previews, and live public `cohorra_scorecard`. Evaluation only. Test live responses in the browser via the **Live Interactive API Playground** at https://cohorra.com/data#playground.
- **Cohorra Pro (`$49/mo` or `$490/yr`):** `120/min`; **Cohorra Desk Pro (Web & Mac)** included + **18 of 20 MCP tools (16 live, 2 nightly)** with rolling `24h` edge API lookback, 1-shock What-If (`-25%` to `+25%`, top-4 contagion), and **`Series v1` Parquet archive included free**. Built for individual traders & personal live bots/agents (individual use only — not for team/firm deployment or external redistribution).
- **Cohorra Scale (`$129/mo` or `$1,290/yr`):** `600/min`; **commercial license for teams, funds & firms**. Everything in Cohorra Pro plus **all 20 of 20 MCP tools** (`18` live, `2` nightly), REST `/v1/data/world/contagion` (221-market contagion), up to 4-shock What-If (`-45%` to `+80%`, top-12 contagion), **Portfolio X-Ray (`cohorra_world_xray`) & Hedge Solver (`cohorra_world_hedge`)** on Desk + API, rolling `96h` lookback, **`Series v1` Parquet archive included free**, and **Cohorra Desk Pro + X-Ray (Web & Mac)** at https://cohorra.com/desk / https://app.cohorra.com.
- **Enterprise (`From $750/mo`, custom):** Dedicated rate limits, Core What-If, X-Ray, and hedge capacity with SLA, custom Parquet extracts, and embedding license via https://cohorra.com/data#enterprise, https://cohorra.com/pricing, or `contact@cohorra.com`.
- **Optional Archive Pack:** **`Archive Pack: Full v1`** (`$49` once, `hl_full_v1`, 17 datasets, 6.36 GB ZIP). (`Series v1` is included free on Cohorra Pro & Cohorra Scale.)

Full plan details at https://cohorra.com/pricing, API docs at https://cohorra.com/data/docs, and API terms at https://cohorra.com/legal/terms.

## Configuration

| Environment Variable | Default | Purpose |
|---|---|---|
| `COHORRA_API_URL` | `https://edge.cohorra.com` | Base URL for `/v1/data/*` (restricted to `https://edge.cohorra.com` and loopback unless opted in) |
| `COHORRA_ALLOW_CUSTOM_URL` | *(unset)* | Set to `1` to opt in to a custom HTTPS `COHORRA_API_URL` outside `https://edge.cohorra.com` and loopback |
| `COHORRA_API_KEY` | *(empty — keyless 24h-delayed Free)* | API key from https://cohorra.com/portal/keys (Free Sandbox live or paid live tiers) |
| `COHORRA_NO_UPDATE_CHECK` | *(unset)* | Set to `1` to disable both the startup npm check and response-header update notices |

## Offline Fixtures Mode

```bash
npx -y @cohorra/mcp@latest --fixtures
```

From a git clone:

```bash
node ./bin/cohorra-mcp.js --fixtures ./fixtures
npm test
```

## Data Attribution

- Historical market fill archives incorporate data from **Hydromancer**, licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/).
- Historical U.S. equity microstructure reference inputs: **Data Provided by Databento**.

*Cohorra is a trade name of Vestige LLC. Market data for information only. Not investment advice.*
