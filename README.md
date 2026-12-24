# `@cohorra/mcp`

[![@cohorra/mcp MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/Cohorra/cohorra-mcp/badges/score.svg)](https://glama.ai/mcp/servers/Cohorra/cohorra-mcp)

Thin, zero-dependency Model Context Protocol (MCP) server, quick-query CLI (`cohorra` / `cohorra-mcp`), and 1-command installer for the Cohorra public Hyperliquid Data API (`/v1/data/*`).

## 1-Command Setup (Env-Var Default or Keyless)

```bash
export COHORRA_API_KEY="ck_live_..."   # optional; omit for keyless 24h-delayed Free tier
npx -y @cohorra/mcp@latest init
```

- **No plaintext API keys by default:** `init` writes env-var references into **Codex** (`bearer_token_env_var = "COHORRA_API_KEY"`), **Claude Code** / **`omp`** (`Bearer ${COHORRA_API_KEY}`), and **Cursor** (`Bearer ${env:COHORRA_API_KEY}`) instead of copying your key in plaintext.
- **Claude Desktop (GUI caveat):** GUI Electron apps do not inherit `~/.zshrc`/`~/.bashrc` or expand `${COHORRA_API_KEY}`, so `init` prompts interactively (or requires explicit `--write-key` in non-interactive mode) before writing an inline `env.COHORRA_API_KEY` (`0600` permissions).
- Press **Enter** for keyless Free access (`$0`, `30/min keyless`, `60/min Free key`) — includes **24h-delayed whole-chain levels & positioning** (360+ main & HIP-3 perps), a **24h-delayed `BTC` & `ETH` preview** across the 13 forecast, options, execution, regime, World 2h fan, and cross-venue tools (omitting `coin` on optional-`coin` endpoints returns the `BTC`/`ETH` preview subset), and the live public `cohorra_scorecard` — or use your `ck_live_...` API key from https://suite.cohorra.com/data/keys for live **7-Day Live Pass (`$19` once)**, **Builder (`$49/mo` Founding Launch, list `$79/mo`, personal non-commercial license)**, or **Scale (`$129/mo` Founding Launch, list `$199/mo`, commercial internal license)** coverage (updated every 3–10 min for live models/book/DEX/CEX, 5m for World 2h, 10m for `cohorra_hl_order_cost`, 30m for `cohorra_scorecard` & `cohorra_hl_wallet_groups`, hourly for funding forecasts, and nightly (`~5:30 AM ET`) batch refresh for hourly chain levels).
- Live Interactive API Playground: https://cohorra.com/data#playground · Full tool reference & live examples: https://cohorra.com/data/docs · Machine docs: https://cohorra.com/llms.txt · OpenAPI 3.1: https://cohorra.com/openapi.json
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
npx -y @cohorra/mcp@latest levels BTC --hours 4
npx -y @cohorra/mcp@latest range BTC --timeframe 1h --json
npx -y @cohorra/mcp@latest scorecard
npx -y @cohorra/mcp@latest what-if --shock-asset BTC --shock-pct -5 --coin ETH --json
```

Use `--json` (pretty) or `--compact` (single-line) for `jq`-friendly stdout, and `--fixtures` for offline sample output. Every tool supports `--help` (e.g. `cohorra levels --help`). Note that `cohorra_hl_levels` and `cohorra_hl_positioning` default to `hours=1` in MCP/CLI (vs `hours=24` in REST), accept `as_of` in ISO-8601 UTC (`YYYY-MM-DDTHH:MM:SSZ`) or 13-digit Unix ms (10-digit Unix seconds are rejected), and report `data_age_s`, `data_age_hours`, `stale_after_s` (30h), and `refresh_cadence: "daily_batch"`.

## Remote MCP (Zero Local Install)

- **Endpoint:** `POST https://edge.cohorra.com/v1/data/mcp`
- **Auth (optional for keyless 24h-delayed Free + live scorecard):** `Authorization: Bearer ck_live_...` for live 7-Day Live Pass, Builder, and Scale endpoints.

## Tools (20) & Built-in Prompts (6)

| Tool | Coverage | Free / Keyless (`$0`) | Builder (`$49` Founding / `$79` list) | Scale (`$129` Founding / `$199` list) | Description |
|---|---|---|---|---|---|
| `cohorra_world_fan` | 58 HL crypto + HIP-3 equities/macro markets (bare or `xyz:` symbols) | 24h delayed (`BTC`/`ETH`) | Live (5m) | Live (5m) | Calibrated 2h probability fan (`q10`–`q90` in 5m steps, predicted 5m vol, ±2σ tail odds) |
| `cohorra_world_what_if` | 58 HL crypto + HIP-3 equities/macro markets (bare or `xyz:` symbols) | Builder+ | Live (1 shock, ±25%, top-4 contagion) | Live (2–4 shocks, -45%/+80%, top-12 contagion, portfolio VaR/CVaR, sector summary; full 57-asset contagion via `/v1/data/world/contagion`) | 2h What-If stress test: how the 2h fan and the other markets shift if one or more assets make a given move (a scenario, not a forecast that the move will happen; shocks capped at 6σ, reported in `clamp_notice`) |
| `cohorra_world_brief` | 58 HL crypto + HIP-3 equities/macro markets | Builder+ | Live (5m) | Live (5m) | 2h Risk Brief: risk drivers, Historical Stress Twins (which past episodes today resembles), correlation regime & Conviction Radar when present |
| `cohorra_world_xray` | 58 HL crypto + HIP-3 equities/macro markets | Scale | Scale | Live (5m) | Portfolio Diversification X-Ray: effective number of bets (ENB), diversification ratio, VaR95/ES95 by position (positive means a loss) & top diversifiers |
| `cohorra_world_hedge` | 58 HL crypto + HIP-3 equities/macro markets | Scale | Scale | Live (5m) | Cross-asset portfolio hedge weights with optional turnover damping, fee/spread drag estimates and pre/post-cost 2h vol, VaR95 & ES95 reduction |
| `cohorra_scorecard` | 6 graded live models + experimental `hl_wallet_groups` | Live (30m) | Live (30m) | Live (30m) | Rolling verification scorecard across 6 graded live models (`hl_cascade`, `range`, `hl_book_walls`, `hl_funding_forecast`, `hl_order_cost`, `world_2h`; `hl_wallet_groups` listed as experimental, not graded) & automatic circuit-breaker status |
| `cohorra_hl_levels` | 360+ main & HIP-3 perps | 24h delayed | Nightly (~5:30 AM ET, 24h) | Nightly (~5:30 AM ET, 96h) | Whole-chain HL liquidation levels (`>=5` wallet floor) |
| `cohorra_hl_positioning` | 360+ main & HIP-3 perps | 24h delayed | Nightly (~5:30 AM ET, 24h) | Nightly (~5:30 AM ET, 96h) | Aggregated HL market-wide positioning & crowding |
| `cohorra_dex_funding` | 900+ canonical coins across 6 perp DEXs | 24h delayed (`BTC`/`ETH`) | Live (3–10m) + arb spreads | Live (3–10m) + arb spreads | Normalized 8h funding & single-sided OI across Hyperliquid, Lighter, Paradex, dYdX v4, Extended & Aster (Aster reports funding without OI) |
| `cohorra_options_regime` | 5 coins (`BTC`/`ETH`/`SOL`/`XRP`/`DOGE` across OKX/Bybit/Binance) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Dealer GEX, gamma flip & walls, 7d–90d IV term, 25d skew, VRP, 24h 80% move band & US spot ETF flows |
| `cohorra_hl_flow_regime` | 14 HL crypto perps (`AVAX`/`SUI` set) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 5m execution-toxicity regime (`0–100`), anonymized unique-wallet surge (`>=5` floor), breadth, HHI & whale/retail flow |
| `cohorra_hl_fill_forecast` | 14 HL crypto perps (`AVAX`/`SUI` set) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated passive limit fill odds (`1m`/`5m`/`15m` across `1–20 bps`) & post-fill 5m run-over risk (`>=5/10/20 bps`) |
| `cohorra_regime_state` | 14 HL crypto perps (`AVAX`/`SUI` set) + US macro calendar | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 4h volatility & stress regime (`calm_pin`, `trending_orderly`, `elevated_chop`, `stressed_expansion`), options overlay & CPI/Jobs/FOMC proximity |
| `cohorra_hl_cascade` | 14 HL crypto perps (`CASHCAT`/`LIT` set) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated 30m forced-liquidation estimates (`+/-1%`, `+/-2%`) + forward scorecard |
| `cohorra_funding_forecast` | 13 perps (HL + Binance + OKX) | 24h delayed (`BTC`/`ETH`) | Live HL (hourly, `3h`/`8h`) + 24h `BTC`/`ETH` multi-venue preview | Live HL + Binance + OKX (hourly) + 8h/24h arb spreads | Probabilistic funding forecast & sign-flip odds |
| `cohorra_cex_context` | 14 liquid crypto coins (`CASHCAT`/`LIT` set; HL + Binance + Bybit + OKX) | 24h delayed (`BTC`/`ETH`) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Derived OI-weighted funding, HL-vs-CEX spread, OI share %, spot-perp basis & aggregate liq pressure |
| `cohorra_range` | 33 markets (9 crypto + 24 HIP-3 `xyz:*`) | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Calibrated forecast fan (`5m`/`15m`/`1h`/`4h`; use `timeframe="all"` for equities), target-price odds & empirical coverage |
| `cohorra_hl_book_walls` | 10 liquid HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (3–10m) | Live (3–10m) | Standing Hyperliquid order-book walls with calibrated hold probability and rolling forward verification |
| `cohorra_hl_order_cost` | 10 liquid HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (10m) | Live (10m) | Precomputed market-order cost ladders (`$50K–$5M`, buy/sell, HIP-3 excluded) + 30s replenishment |
| `cohorra_hl_wallet_groups` | ~240+ active HL markets (`experimental`) | 24h delayed (`BTC`/`ETH` liq levels) | Live (30m) | Live (30m) | Anonymized co-trading cohorts (`>=5` wallets, zero addresses); descriptive only |

**Built-in MCP Prompts (6):** `hl_risk_brief`, `hl_execution_check`, `hl_funding_carry`, `cross_venue_arb_scan`, `macro_regime_check`, `world_shock_stress`.

**Two distinct 14-coin lists:** `cohorra_hl_flow_regime`, `cohorra_hl_fill_forecast`, and `cohorra_regime_state` cover `AAVE, ARB, AVAX, BTC, DOGE, ETH, HYPE, LINK, NEAR, SOL, SUI, XMR, XRP, ZEC`; `cohorra_hl_cascade` and `cohorra_cex_context` cover `AAVE, ARB, BTC, CASHCAT, DOGE, ETH, HYPE, LINK, LIT, NEAR, SOL, XMR, XRP, ZEC`.

**Refresh Cadence:** Updated every 3–10 min for live models/book/DEX/CEX (`5m` for World 2h, `10m` for `cohorra_hl_order_cost`); every 30m for `cohorra_scorecard` and `cohorra_hl_wallet_groups`; hourly for funding forecasts; nightly (`~5:30 AM ET`) batch refresh for hourly chain levels (`cohorra_hl_levels` / `cohorra_hl_positioning`). Builder also receives 24h-delayed `BTC`/`ETH` previews on Scale-only endpoints (`cohorra_cex_context` and multi-venue/spreads on `cohorra_funding_forecast`). Always inspect `as_of` and `delay_hours`.

**Rate Limits & Free Preview Scope:** `30/min keyless`, `60/min Free key`, `120/min Builder`, `600/min Scale`. Keyless and Free-key access covers 16 of 20 tools (`cohorra_world_what_if` & `cohorra_world_brief` require Builder+; `cohorra_world_xray` & `cohorra_world_hedge` require Scale); omitting `coin` on optional-`coin` preview endpoints on Free/keyless (and Builder for `cohorra_cex_context`) returns the 24h-delayed `BTC` & `ETH` preview subset, while requesting a paid altcoin returns `403 plan`. Newly added or restarted feeds return `503 delayed_preview_unavailable` (`state: warming_delayed_preview`) until 24h of delayed-preview snapshot history has accumulated.

## Pricing & Licensing

- **Free / Keyless (`$0`):** `30/min keyless`, `60/min Free key` — 24h-delayed whole-chain levels & positioning (360+ perps), 24h-delayed `BTC` & `ETH` previews across 13 tools, and live public `cohorra_scorecard`. Test live responses in the browser via the **Live Interactive API Playground** at https://cohorra.com/data#playground.
- **7-Day Live Pass (`$19` once):** Full live Builder access for 7 days (`120/min`), no auto-renewal, with the full `$19` credited toward Builder or Scale within 7 days — start at https://suite.cohorra.com/data/keys?intent=pass_7d.
- **Builder (`$49/mo` Founding Launch rate; list `$79/mo`):** First 25 seats, locked for life while active; `120/min`; **personal, non-commercial license only**.
- **Scale (`$129/mo` Founding Launch rate; list `$199/mo`):** First 15 seats, locked for life while active; `600/min`; **commercial internal license**; `Series v1` Parquet archive included on yearly plans or after the 2nd monthly billing cycle.
- **Parquet Archive Packs:** `Series v1` (`$149` once, or `$99` checkout add-on) and `Full v1` (`$499` once, includes 30 days of live Builder API).
- **Enterprise / Commercial Weights:** Custom feeds and commercial weight licensing from `$750/mo` via https://cohorra.com/data#enterprise or `contact@cohorra.com`.

Full plan details at https://cohorra.com/data and API terms at https://cohorra.com/legal/terms.

## Configuration

| Environment Variable | Default | Purpose |
|---|---|---|
| `COHORRA_API_URL` | `https://edge.cohorra.com` | Base URL for `/v1/data/*` (restricted to `https://edge.cohorra.com` and loopback unless opted in) |
| `COHORRA_ALLOW_CUSTOM_URL` | *(unset)* | Set to `1` to opt in to a custom HTTPS `COHORRA_API_URL` outside `https://edge.cohorra.com` and loopback |
| `COHORRA_API_KEY` | *(empty — keyless 24h-delayed Free)* | API key from https://suite.cohorra.com/data/keys for live endpoints |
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
