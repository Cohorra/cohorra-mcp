# `@cohorra/mcp`

Thin, zero-dependency Model Context Protocol (MCP) server and 1-command installer for the Cohorra public Hyperliquid Data API (`/v1/data/*`).

## 1-Command Setup (Keyless or API Key)

```bash
npx -y @cohorra/mcp init
```

- Press **Enter** for keyless Free access — includes **24h-delayed whole-chain levels & positioning** (all 357 perps), a **24h-delayed `BTC` & `ETH` preview** across all 6 forecast/microstructure models, and the live public `cohorra_scorecard` — or paste your `ck_live_...` API key from https://cohorra.com/data for live real-time (`<60s`) Builder (`$79/mo`, commercial license) and Scale (`$199/mo`) coverage.
- Full tool reference & live examples: https://cohorra.com/data/docs · Machine docs: https://cohorra.com/llms.txt · OpenAPI 3.1: https://cohorra.com/openapi.json
- Auto-detects and configures **Claude Desktop**, **Claude Code**, **Cursor**, **`omp`**, and **Codex** (backing up every modified file first and setting `0600` permissions on Unix).
- Runs a live connection check right after writing config.

Options: `--key <ck_live_...>`, `--client <all|claude-desktop|claude-code|cursor|codex|omp>`, `--url <https://edge.cohorra.com>`, `--dry-run`, `--non-interactive`.

## Remote MCP (Zero Local Install)

- **Endpoint:** `POST https://edge.cohorra.com/v1/data/mcp`
- **Auth (optional for keyless 24h-delayed Free + live scorecard):** `Authorization: Bearer ck_live_...` for live Builder and Scale endpoints.

## Tools (9)

| Tool | Coverage | Free / Keyless | Builder / Scale | Description |
|---|---|---|---|---|
| `cohorra_scorecard` | All 6 model feeds | Live | Live | Rolling verification scorecard & automatic circuit-breaker status |
| `cohorra_hl_levels` | 357 main & HIP-3 perps | 24h delayed | Live (`<60s`) | Whole-chain Hyperliquid liquidation levels by distance band (`>=5` wallet floor) |
| `cohorra_hl_positioning` | 357 main & HIP-3 perps | 24h delayed | Live (`<60s`) | Aggregated Hyperliquid market-wide positioning and leverage distribution |
| `cohorra_hl_cascade` | 14 liquid HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (`<60s`) | Calibrated 30m forced-liquidation estimates for +/-1% and +/-2% moves + live forward scorecard |
| `cohorra_funding_forecast` | 13 HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (`<60s`) | Probabilistic Hyperliquid funding settlement forecast (`3h`, `8h` hourly) with sign-flip odds |
| `cohorra_range` | 33 markets (crypto + HIP-3) | 24h delayed (`BTC`/`ETH`) | Live (`<60s`) | Calibrated forecast fan (`5m`/`15m`/`1h`/`4h`), target-price odds, and live empirical coverage |
| `cohorra_hl_book_walls` | 10 liquid HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (`<60s`) | Standing Hyperliquid order-book walls with hold probability, anonymized track record, and rolling calibration |
| `cohorra_hl_order_cost` | 10 liquid HL crypto perps | 24h delayed (`BTC`/`ETH`) | Live (`<60s`) | Precomputed market-order cost ladders (`$50K–$5M`, buy/sell, HIP-3 excluded) with 30s replenishment |
| `cohorra_hl_wallet_groups` | ~290+ HL perps (`experimental`) | 24h delayed preview | Live (`<60s`) | Anonymized co-trading cohorts (`>=5` wallets, zero addresses); descriptive only, no direction signal |

## Configuration

| Environment Variable | Default | Purpose |
|---|---|---|
| `COHORRA_API_URL` | `https://edge.cohorra.com` | Base URL for `/v1/data/*` |
| `COHORRA_API_KEY` | *(empty — keyless 24h-delayed Free)* | API key from https://cohorra.com/data for live endpoints |

## Offline Fixtures Mode

```bash
node ./bin/cohorra-mcp.js --fixtures ./fixtures
npm test
```
