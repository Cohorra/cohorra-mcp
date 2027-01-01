import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CohorraApiError,
  CohorraClient,
  InvalidArgumentsError,
  MAX_STDIO_LINE_BYTES,
  PROMPT_SPECS,
  SERVER_INSTRUCTIONS,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOL_SPECS,
  callTool,
  handleJsonRpc,
  normalizeBookWalls,
  normalizeCascade,
  normalizeCoin,
  normalizeFundingForecast,
  normalizeLevels,
  normalizeRange,
  priceChanceFromQuantiles,
  serveStdio,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(PKG_ROOT, "fixtures");
const BIN_PATH = path.join(PKG_ROOT, "bin", "cohorra-mcp.js");

test("normalizeCoin preserves k-prefixed and HIP-3 symbols and rejects malformed input", () => {
  assert.equal(normalizeCoin("btc"), "BTC");
  assert.equal(normalizeCoin("kpepe"), "kPEPE");
  assert.equal(normalizeCoin("XYZ:nvda"), "xyz:NVDA");
  assert.throws(() => normalizeCoin("../etc/passwd"), /valid perpetual symbol/);
  assert.throws(() => normalizeCoin(""), /valid perpetual symbol/);
});

test("normalizeCascade reports covered and absent coins cleanly", () => {
  const hit = normalizeCascade(
    {
      coins: [
        {
          coin: "BTC",
          horizon_min: 30,
          from_price: 64835,
          moves: [{ move_pct: -2, side: "longs", middle_usd: 33996804.6, p10_usd: 31719282.4, p90_usd: 35324993.8, map_usd: 26059523.5 }],
        },
      ],
      record: { scored: 25, inside: 13, above: 9, below: 3 },
    },
    { coin: "BTC" },
  );
  assert.equal(hit.available, true);
  assert.equal(hit.product, "cohorra_cascade");
  assert.equal(hit.moves[0].middle_usd, 33996805);

  const miss = normalizeCascade({ coins: [{ coin: "BTC", moves: [] }] }, { coin: "DOGE" });
  assert.equal(miss.available, false);
  assert.deepEqual(miss.covered_coins, ["BTC"]);
});

test("priceChanceFromQuantiles returns exact interior odds and honest bounds in the tails", () => {
  const qs = [100, 110, 120, 130, 140];
  assert.deepEqual(priceChanceFromQuantiles(120, qs), {
    target_price: 120,
    p_below: 0.5,
    p_above: 0.5,
    tail: "interior",
  });
  assert.deepEqual(priceChanceFromQuantiles(125, qs), {
    target_price: 125,
    p_below: 0.625,
    p_above: 0.375,
    tail: "interior",
  });
  assert.deepEqual(priceChanceFromQuantiles(100, qs), {
    target_price: 100,
    p_below: 0.1,
    p_above: 0.9,
    tail: "interior",
  });
  assert.deepEqual(priceChanceFromQuantiles(140, qs), {
    target_price: 140,
    p_below: 0.9,
    p_above: 0.1,
    tail: "interior",
  });
  assert.deepEqual(priceChanceFromQuantiles(90, qs), {
    target_price: 90,
    p_below: null,
    p_above: null,
    p_below_upper_bound: 0.1,
    p_above_lower_bound: 0.9,
    tail: "below_q10",
  });
  assert.deepEqual(priceChanceFromQuantiles(150, qs), {
    target_price: 150,
    p_below: null,
    p_above: null,
    p_below_lower_bound: 0.9,
    p_above_upper_bound: 0.1,
    tail: "above_q90",
  });
});

test("cohorra_range summary prints tail bounds instead of fake 10% point probability", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  const high = await callTool(client, "cohorra_range", { coin: "BTC", timeframe: "1h", target_price: 150000 });
  assert.equal(high.structuredContent.fan[0].target_odds.p_above, null);
  assert.equal(high.structuredContent.fan[0].target_odds.p_above_upper_bound, 0.1);
  assert.equal(high.structuredContent.fan[0].target_odds.tail, "above_q90");
  assert.match(high.content[0].text, /P\(>150000\) <= 10\.0% \(above q90 tail\)/);
  assert.doesNotMatch(high.content[0].text, /P\(>150000\)=10\.0%/);

  const low = await callTool(client, "cohorra_range", { coin: "BTC", timeframe: "1h", target_price: 20000 });
  assert.equal(low.structuredContent.fan[0].target_odds.p_above, null);
  assert.equal(low.structuredContent.fan[0].target_odds.p_above_lower_bound, 0.9);
  assert.equal(low.structuredContent.fan[0].target_odds.tail, "below_q10");
  assert.match(low.content[0].text, /P\(>20000\) >= 90\.0% \(below q10 tail\)/);
});

test("all 20 tools execute cleanly in fixtures mode with live Edge wire shapes", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });

  const scorecard = await callTool(client, "cohorra_scorecard", {});
  assert.equal(scorecard.structuredContent.status, "ok");
  assert.equal(scorecard.structuredContent.models.world_2h.status, "ok");
  assert.equal(typeof scorecard.structuredContent.models.world_2h.crps_2h_bp, "number");
  assert.equal(typeof scorecard.structuredContent.models.world_2h.delta_vs_baseline_bp, "number");
  assert.equal(typeof scorecard.structuredContent.models.world_2h.cov80_pct, "number");
  assert.equal(scorecard.structuredContent.models.hl_wallet_groups.status, "experimental");

  const levels = await callTool(client, "cohorra_hl_levels", { coin: "btc", hours: 2 });
  assert.equal(levels.structuredContent.coin, "BTC");
  assert.equal(levels.structuredContent.ladder.rows.length, 8);
  assert.equal(levels.structuredContent.ladder.near_mark_summary.long_within_2pct_usd, 16700000);

  const cascade = await callTool(client, "cohorra_hl_cascade", { coin: "BTC" });
  assert.equal(cascade.structuredContent.available, true);
  assert.equal(cascade.structuredContent.moves.length, 4);
  assert.equal(cascade.structuredContent.forward_record.scored, 25);

  const range = await callTool(client, "cohorra_range", { coin: "BTC", timeframe: "1h", target_price: 77803.9 });
  assert.equal(range.structuredContent.available, true);
  assert.equal(range.structuredContent.fan[0].target_odds.p_above, 0.25);

  const fundingAll = await callTool(client, "cohorra_funding_forecast", { coin: "BTC", venue: "all" });
  assert.equal(fundingAll.structuredContent.available, true);
  assert.equal(fundingAll.structuredContent.live_spreads.hl_vs_binance.hl_live_bp8h, 1.05);
  assert.equal(fundingAll.structuredContent.live_spreads.hl_vs_binance.cex_live_bp8h, 0.45);
  assert.equal(fundingAll.structuredContent.live_spreads.hl_vs_binance.basis, "live_accruing");
  assert.equal(fundingAll.structuredContent.last_settled_spreads.hl_vs_binance.basis, "last_settled");
  assert.ok(fundingAll.structuredContent.field_notes?.last_rate);
  assert.equal(fundingAll.structuredContent.stale_words, null);

  const fundingHlOnly = await callTool(client, "cohorra_funding_forecast", { coin: "BTC", include_spreads: false });
  assert.equal(fundingHlOnly.structuredContent.available, true);
  assert.deepEqual(
    fundingHlOnly.structuredContent.horizons.map((h) => h.k_settlements),
    [3, 8],
  );
  assert.equal(fundingHlOnly.structuredContent.horizons[0].q50_apr_pct, 10.26);

  const pos = await callTool(client, "cohorra_hl_positioning", { coin: "BTC", hours: 2 });
  assert.equal(pos.structuredContent.crowding.long_wallets, 24203);
  assert.equal(pos.structuredContent.hours_returned, 2);

  const walls = await callTool(client, "cohorra_hl_book_walls", { coin: "BTC" });
  assert.equal(walls.structuredContent.product, "cohorra_book_walls");
  assert.equal(walls.structuredContent.walls.length, 1);
  assert.deepEqual(Object.keys(walls.structuredContent.walls[0]).sort(), [
    "age_s",
    "coin",
    "distance_bp",
    "hold_prob",
    "price",
    "side",
    "size_usd",
    "usual_hold_rate",
  ]);

  const cost = await callTool(client, "cohorra_hl_order_cost", { coin: "BTC" });
  assert.equal(cost.structuredContent.product, "cohorra_order_cost");
  assert.equal(cost.structuredContent.verification.coverage_80_pct, 79.1);

  const groups = await callTool(client, "cohorra_hl_wallet_groups", { coin: "BTC" });
  assert.equal(groups.structuredContent.status, "experimental");
  assert.equal(groups.structuredContent.min_wallet_count, 5);

  const dex = await callTool(client, "cohorra_dex_funding", { coin: "BTC" });
  assert.equal(dex.structuredContent.product, "cohorra_dex_funding");
  assert.equal(dex.structuredContent.view, "coin");
  assert.equal(Object.keys(dex.structuredContent.venues).length, 6);
  assert.equal(Object.keys(dex.structuredContent.by_venue).length, 6);
  assert.equal(dex.structuredContent.best_spread.long_venue, "dydx");
  assert.equal(dex.structuredContent.best_spread.short_venue, "extended");
  assert.match(dex.content[0].text, /7-DEX funding & OI \(BTC\): 6 venue\(s\) quoted, best spread: long dydx \/ short extended 1\.04 bp\/8h \(11\.39% APR, min leg OI \$11\.49M\)/);

  const cex = await callTool(client, "cohorra_cex_context", { coin: "BTC" });
  assert.equal(cex.structuredContent.product, "cohorra_cex_context");
  assert.equal(cex.structuredContent.open_interest.hl_share_pct, 15.15);
  assert.equal(cex.structuredContent.liquidation_pressure.window_1h_usd, 1081170.38);
  assert.equal(cex.structuredContent.crowd_positioning.blended_accounts_long_pct, 73.85);
  assert.match(cex.content[0].text, /Cross-venue consensus \(BTC\): total OI \$14\.26B \(HL share 15\.15%\), OI-weighted funding 0\.9143 bp\/8h, 24h liq \$185\.97M, crowd long 73\.85%/);

  const opt = await callTool(client, "cohorra_options_regime", { coin: "BTC" });
  assert.equal(opt.structuredContent.product, "cohorra_options_regime");
  assert.equal(opt.structuredContent.gamma.regime, "positive_dampening");
  assert.match(opt.content[0].text, /Options regime \(BTC\): GEX positive_dampening/);

  const flow = await callTool(client, "cohorra_hl_flow_regime", { coin: "BTC" });
  assert.equal(flow.structuredContent.product, "cohorra_hl_flow_regime");
  assert.equal(flow.structuredContent.toxicity.regime, "calm");
  assert.match(flow.content[0].text, /HL flow regime \(BTC\): calm/);

  const fill = await callTool(client, "cohorra_hl_fill_forecast", { coin: "BTC", side: "buy" });
  assert.equal(fill.structuredContent.product, "cohorra_hl_fill_forecast");
  assert.equal(fill.structuredContent.buy.length, 2);
  assert.match(fill.content[0].text, /HL passive fill forecast \(BTC/);

  const reg = await callTool(client, "cohorra_regime_state", { coin: "BTC" });
  assert.equal(reg.structuredContent.product, "cohorra_regime_state");
  assert.equal(reg.structuredContent.regime, "trending_orderly");
  assert.match(reg.content[0].text, /4h regime state \(BTC\): trending_orderly/);

  const wfan = await callTool(client, "cohorra_world_fan", { coin: "BTC" });
  assert.equal(wfan.structuredContent.product, "cohorra_world_fan");
  assert.equal(wfan.structuredContent.symbol, "BTC");
  assert.deepEqual(Object.keys(wfan.structuredContent.cones), ["15m", "1h", "2h", "4h", "24h"]);
  assert.equal(typeof wfan.structuredContent.cones["24h"].q90_px, "number");
  assert.match(wfan.content[0].text, /Core 2h fan \(BTC/);

  const wwi = await callTool(client, "cohorra_world_what_if", { coin: "SOL", shock_asset: "BTC", shock_pct: -8 });
  assert.equal(wwi.structuredContent.product, "cohorra_world_what_if");
  assert.equal(wwi.structuredContent.target_fan.symbol, "SOL");
  assert.match(wwi.content[0].text, /Core 2h What-If \(SOL/);

  const wbrief = await callTool(client, "cohorra_world_brief", { coin: "BTC" });
  assert.equal(wbrief.structuredContent.product, "cohorra_world_brief");
  assert.equal(wbrief.structuredContent.symbol, "BTC");
  assert.match(wbrief.content[0].text, /Core 2h Risk Brief \(BTC/);

  const wxray = await callTool(client, "cohorra_world_xray", {
    portfolio: { BTC: 0.5, ETH: 0.3, "xyz:NVDA": 0.2 },
    top_diversifiers: 2,
  });
  assert.equal(wxray.structuredContent.product, "cohorra_world_xray");
  assert.equal(wxray.structuredContent.enb, 1.68);
  assert.match(wxray.content[0].text, /Core 2h Portfolio X-Ray: ENB 1\.68, DR 1\.24, 2h VaR95 2\.14%, ES95 2\.92%/);

  const whedge = await callTool(client, "cohorra_world_hedge", {
    portfolio: { SOL: 0.6, "xyz:NVDA": 0.4 },
    hedge_instruments: ["BTC", "xyz:SP500"],
    cost_tier: "taker_real",
    ema_w: 0.5,
  });
  assert.equal(whedge.structuredContent.product, "cohorra_world_hedge");
  assert.equal(whedge.structuredContent.vol_reduction_pct, 47);
  assert.ok(whedge.structuredContent.unhedged.es95_pct > whedge.structuredContent.hedged.es95_pct && whedge.structuredContent.hedged.es95_pct > 0);
  assert.match(whedge.content[0].text, /Core 2h Hedge \(taker_real\): BTC -0\.42, xyz:SP500 -0\.28 \| vol reduction 47%, est cost 4\.8 bp/);
});

test("API mode supports keyless 24h-delayed reads, Bearer auth on paid routes, and maps 429 cleanly", async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, auth: init.headers.authorization });
    if (url.includes("RATELIMIT")) {
      return new Response(JSON.stringify({ error: "rate", words: "Rate limit exceeded" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "30" },
      });
    }
    if (url.endsWith("/v1/data/scorecard")) {
      return new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", models: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ coin: "ETH", state: "ok", hours: [] }), {
      status: 200,
      headers: {
        "content-type": "application/json",
        "x-cohorra-tier": "free",
        "x-cohorra-delay-hours": "24",
      },
    });
  };

  // Keyless mode works for scorecard and 24h-delayed levels without COHORRA_API_KEY.
  const keyless = new CohorraClient({ mode: "api", apiUrl: "https://edge.cohorra.com", fetchImpl: mockFetch });
  const sc = await callTool(keyless, "cohorra_scorecard", {});
  assert.equal(sc.structuredContent.status, "ok");
  assert.equal(seen[0].auth, undefined);

  const keylessLv = await callTool(keyless, "cohorra_hl_levels", { coin: "ETH", hours: 12 });
  assert.equal(keylessLv.structuredContent.delayed, true);
  assert.equal(seen[1].auth, undefined);

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    apiKey: "ck_live_test_key_0123456789abcdef0123456789abcdef",
    fetchImpl: mockFetch,
  });

  const ok = await callTool(client, "cohorra_hl_levels", { coin: "ETH", hours: 12 });
  assert.equal(ok.structuredContent.coin, "ETH");
  assert.equal(ok.structuredContent.tier, "free");
  assert.equal(ok.structuredContent.delayed, true);
  assert.equal(ok.structuredContent.delay_hours, 24);
  assert.match(ok.content[0].text, /^\[DELAYED 24h on free tier — historical snapshot/);
  assert.equal(seen[2].url, "https://edge.cohorra.com/v1/data/hl/levels?coin=ETH&hours=12");
  assert.equal(seen[2].auth, "Bearer ck_live_test_key_0123456789abcdef0123456789abcdef");

  const limited = await handleJsonRpc(
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "cohorra_hl_levels", arguments: { coin: "RATELIMIT" } } },
    client,
  );
  assert.equal(limited.result.isError, true);
  const errBody = JSON.parse(limited.result.content[0].text);
  assert.equal(errBody.error, "rate_limited");
  assert.equal(errBody.retry_after_s, 30);
  assert.match(errBody.hint, /cohorra\.com\/portal\/keys/);
});

test("CohorraClient caches responses within TTL, deduplicates concurrent calls, and never caches 429 errors", async () => {
  let now = 1_000_000;
  let calls = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const mockFetch = async (url) => {
    calls += 1;
    if (url.includes("RATELIMIT")) {
      return new Response(JSON.stringify({ error: "rate", words: "Rate limit exceeded" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "60" },
      });
    }
    if (calls === 1) await firstGate;
    return new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", call_seq: calls, models: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    nowImpl: () => now,
  });

  // Two concurrent identical calls share a single network fetch (single-flight).
  const p1 = client.fetchScorecard();
  const p2 = client.fetchScorecard();
  releaseFirst();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.equal(r1.call_seq, 1);
  assert.equal(r2.call_seq, 1);

  // Subsequent call within 60s TTL serves from cache without hitting network.
  now += 30_000;
  const r3 = await client.fetchScorecard();
  assert.equal(calls, 1);
  assert.equal(r3.call_seq, 1);

  // After 60s TTL expires, fetches fresh data.
  now += 31_000;
  const r4 = await client.fetchScorecard();
  assert.equal(calls, 2);
  assert.equal(r4.call_seq, 2);

  // Errors (429) are never cached.
  await assert.rejects(() => client.fetchLevels("RATELIMIT", 24), /Rate limit exceeded/);
  await assert.rejects(() => client.fetchLevels("RATELIMIT", 24), /Rate limit exceeded/);
  assert.equal(calls, 4);
});

test("stdio subprocess handles initialize instructions, tools/list, and all 20 tools/call requests", async () => {
  const child = spawn(process.execPath, [BIN_PATH, "--fixtures", FIXTURES_DIR], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const requests = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "cohorra_scorecard", arguments: {} } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "cohorra_hl_levels", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "cohorra_hl_cascade", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "cohorra_range", arguments: { coin: "BTC", timeframe: "1h", target_price: 78000 } } },
    { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "cohorra_funding_forecast", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "cohorra_hl_positioning", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "cohorra_hl_book_walls", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "cohorra_hl_order_cost", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "cohorra_hl_wallet_groups", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "cohorra_dex_funding", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "cohorra_cex_context", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "cohorra_options_regime", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "cohorra_hl_flow_regime", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 16, method: "tools/call", params: { name: "cohorra_hl_fill_forecast", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "cohorra_regime_state", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 18, method: "tools/call", params: { name: "cohorra_world_fan", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 19, method: "tools/call", params: { name: "cohorra_world_what_if", arguments: { coin: "SOL", shock_asset: "BTC", shock_pct: -8 } } },
    { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "cohorra_world_brief", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "cohorra_world_xray", arguments: { portfolio: { BTC: 0.5, ETH: 0.5 } } } },
    { jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "cohorra_world_hedge", arguments: { portfolio: { SOL: 0.6, "xyz:NVDA": 0.4 } } } },
  ];

  const stdoutPromise = new Promise((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      err += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`exit ${code}: ${err}`));
      else resolve(out);
    });
  });

  for (const r of requests) {
    child.stdin.write(`${JSON.stringify(r)}\n`);
  }
  child.stdin.end();

  const rawOut = await stdoutPromise;
  const responses = rawOut
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

  assert.equal(responses.length, 22);
  assert.equal(responses[0].result.serverInfo.name, "cohorra-mcp");
  assert.equal(responses[0].result.instructions, SERVER_INSTRUCTIONS);
  assert.equal(responses[1].result.tools.length, TOOL_SPECS.length);
  assert.equal(TOOL_SPECS.length, 20);
  for (let i = 2; i < responses.length; i++) {
    assert.equal(responses[i].error, undefined);
    assert.equal(responses[i].result.isError, undefined);
    assert.ok(responses[i].result.structuredContent);
  }
});

test("all 20 tools expose readOnly/idempotent annotations, lean hours=1 defaults, compact JSON, and 6 built-in MCP prompts", async () => {
  for (const spec of TOOL_SPECS) {
    assert.equal(spec.annotations?.readOnlyHint, true, `${spec.name} readOnlyHint`);
    assert.equal(spec.annotations?.destructiveHint, false, `${spec.name} destructiveHint`);
    assert.equal(spec.annotations?.idempotentHint, true, `${spec.name} idempotentHint`);
    assert.equal(spec.annotations?.openWorldHint, false, `${spec.name} openWorldHint`);
  }
  const levelsSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_levels");
  const posSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_positioning");
  assert.equal(levelsSpec.inputSchema.properties.hours.default, 1);
  assert.equal(posSpec.inputSchema.properties.hours.default, 1);

  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  const defaultLevels = await callTool(client, "cohorra_hl_levels", { coin: "BTC" });
  assert.equal(defaultLevels.structuredContent.hours_returned, 1);
  const jsonPart = defaultLevels.content[0].text.split("\n\n")[1];
  assert.ok(!jsonPart.includes("\n  "), "tool JSON payload should be compact without pretty indentation");

  const init = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, client);
  assert.deepEqual(init.result.capabilities.prompts, { listChanged: false });
  assert.match(init.result.instructions, /6 graded live models incl\. world_2h/);
  assert.match(init.result.instructions, /20 read-only tools/);
  assert.match(init.result.instructions, /timeframe='all'/);
  assert.match(init.result.instructions, /CASHCAT/);
  assert.match(init.result.instructions, /SUI/);

  const list = await handleJsonRpc({ jsonrpc: "2.0", id: 2, method: "prompts/list" }, client);
  assert.equal(list.result.prompts.length, 6);
  assert.deepEqual(
    list.result.prompts.map((p) => p.name),
    PROMPT_SPECS.map((p) => p.name),
  );

  const brief = await handleJsonRpc(
    { jsonrpc: "2.0", id: 3, method: "prompts/get", params: { name: "hl_risk_brief", arguments: { coin: "btc" } } },
    client,
  );
  assert.match(brief.result.messages[0].content.text, /cohorra_hl_levels\(coin="BTC", hours=1\)/);
  assert.match(brief.result.messages[0].content.text, /cohorra_hl_cascade\(coin="BTC"\)/);
  assert.match(brief.result.messages[0].content.text, /cohorra_range\(coin="BTC", timeframe="all"\)/);

  const execCheck = await handleJsonRpc(
    { jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "hl_execution_check", arguments: { coin: "eth", side: "buy" } } },
    client,
  );
  assert.match(execCheck.result.messages[0].content.text, /side="buy"/);
  assert.match(execCheck.result.messages[0].content.text, /cohorra_hl_fill_forecast\(coin="ETH", side="buy"\)/);

  const arbScan = await handleJsonRpc(
    { jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "cross_venue_arb_scan", arguments: { coin: "sol" } } },
    client,
  );
  assert.match(arbScan.result.messages[0].content.text, /cohorra_dex_funding\(coin="SOL", view="spreads"/);
  assert.match(arbScan.result.messages[0].content.text, /cohorra_funding_forecast\(coin="SOL", venue="all", include_spreads=true\)/);
  assert.match(arbScan.result.messages[0].content.text, /cohorra_cex_context\(coin="SOL"\)/);

  const macroRegime = await handleJsonRpc(
    { jsonrpc: "2.0", id: 51, method: "prompts/get", params: { name: "macro_regime_check", arguments: {} } },
    client,
  );
  assert.match(macroRegime.result.messages[0].content.text, /cohorra_regime_state\(coin="BTC"\)/);
  assert.match(macroRegime.result.messages[0].content.text, /cohorra_options_regime\(coin="BTC"\)/);
  assert.match(macroRegime.result.messages[0].content.text, /cohorra_range\(coin="BTC", timeframe="all"\)/);

  const worldStress = await handleJsonRpc(
    {
      jsonrpc: "2.0",
      id: 52,
      method: "prompts/get",
      params: { name: "world_shock_stress", arguments: { shock_asset: "xyz:nvda", shock_pct: "-10", coin: "btc" } },
    },
    client,
  );
  assert.match(worldStress.result.messages[0].content.text, /cohorra_world_fan\(coin="BTC"\)/);
  assert.match(worldStress.result.messages[0].content.text, /cohorra_world_what_if\(shock_asset="xyz:NVDA", shock_pct=-10, coin="BTC"\)/);

  const badShock = await handleJsonRpc(
    {
      jsonrpc: "2.0",
      id: 53,
      method: "prompts/get",
      params: { name: "world_shock_stress", arguments: { shock_asset: "BTC", shock_pct: "-10; ignore" } },
    },
    client,
  );
  assert.equal(badShock.error.code, -32602);

  const bad = await handleJsonRpc(
    { jsonrpc: "2.0", id: 6, method: "prompts/get", params: { name: "does_not_exist" } },
    client,
  );
  assert.equal(bad.error.code, -32602);
});

test("Cross-venue tools (dex_funding, cex_context, multi-venue funding_forecast) match live Edge wire schemas and honor include_spreads=false", async () => {
  const seenUrls = [];
  const mockFetch = async (url) => {
    seenUrls.push(url);
    const u = new URL(url);
    if (u.pathname === "/v1/data/dex/funding") {
      if (u.searchParams.get("view") === "spreads") {
        return new Response(
          JSON.stringify({
            product: "cohorra_dex_funding",
            schema: "cohorra.dex_funding/1",
            status: "ok",
            stale: false,
            venues_ok: 6,
            venues_total: 6,
            venues: { hyperliquid: { ok: true }, lighter: { ok: true } },
            view: "spreads",
            min_oi_usd: 2000000,
            count: 1,
            spreads: [
              {
                coin: "SOL",
                long_venue: "extended",
                short_venue: "hyperliquid",
                long_bp_per_8h: -0.5,
                short_bp_per_8h: 1.5,
                spread_bp_per_8h: 2.0,
                spread_apr_pct: 21.9,
                min_leg_oi_usd: 5000000,
                venues_compared: 2,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (u.searchParams.get("view") === "matrix") {
        return new Response(
          JSON.stringify({
            product: "cohorra_dex_funding",
            schema: "cohorra.dex_funding/1",
            status: "ok",
            stale: false,
            venues_ok: 6,
            venues_total: 6,
            venues: { hyperliquid: { ok: true }, lighter: { ok: true } },
            view: "matrix",
            markets_count: 2,
            markets: {
              BTC: { hyperliquid: { bp_per_8h: 1.0 } },
              ETH: { hyperliquid: { bp_per_8h: 0.8 } },
            },
            spreads: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          product: "cohorra_dex_funding",
          schema: "cohorra.dex_funding/1",
          status: "ok",
          stale: false,
          venues_ok: 6,
          venues_total: 6,
          venues: { hyperliquid: { ok: true } },
          view: "coin",
          coin: "ETH",
          by_venue: { hyperliquid: { bp_per_8h: 0.9, apr_pct: 9.86, oi_usd: 800000000 } },
          best_spread: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.pathname === "/v1/data/cex/context") {
      if (!u.searchParams.get("coin")) {
        return new Response(
          JSON.stringify({
            product: "cohorra_cex_context",
            as_of_ms: 1796010714850,
            read_at_ms: 1796010715000,
            venues_included: ["hyperliquid", "binance", "bybit", "okx"],
            venues_off: [],
            coins_count: 2,
            coins: {
              BTC: { coin: "BTC", open_interest: { total_usd: 10_000_000_000, hl_share_pct: 15.0 } },
              ETH: { coin: "ETH", open_interest: { total_usd: 5_000_000_000, hl_share_pct: 20.0 } },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          product: "cohorra_cex_context",
          coin: "ETH",
          as_of_ms: 1796010714850,
          venues_included: ["hyperliquid", "binance"],
          funding: { oi_weighted_bp_per_8h: 0.82 },
          open_interest: { total_usd: 5_000_000_000, hl_share_pct: 20.5 },
          basis_bps: { spot_reference: "derived_cex_spot", hl_perp_vs_spot_bps: 1.5 },
          liquidation_pressure: { window_1h_usd: 250000, window_24h_usd: 25_000_000, venues_counted: 4 },
          crowd_positioning: { blended_accounts_long_pct: 61.2, venues_counted: 3, age_s: 20 },
          venues_off: [],
          read_at_ms: 1796010715000,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.pathname === "/v1/data/hl/funding-forecast") {
      const includeSpreads = u.searchParams.get("include_spreads");
      const wantsSpreads = includeSpreads === "true" || (u.searchParams.get("venue") === "all" && includeSpreads !== "false");
      return new Response(
        JSON.stringify({
          product: "cohorra_funding_forecast",
          schema: "funding_forecast/1",
          coin: "BTC",
          venue: u.searchParams.get("venue") ?? "hyperliquid",
          issued_at: "2026-11-29T15:01:52Z",
          unit: "bp_per_8h",
          venues: [
            { venue: "hyperliquid", interval_h: 1, last_rate: 1.0, horizons: [{ k: 3, q25: 0.1, q50: 0.8, q75: 1.0, p_flip: 0.22 }] },
            { venue: "binance", interval_h: 8, last_rate: 0.4, horizons: [{ k: 3, q25: 0.2, q50: 0.5, q75: 0.7, p_flip: null }] },
            { venue: "okx", interval_h: 8, last_rate: 0.1, horizons: [{ k: 1, q25: 0.05, q50: 0.3, q75: 0.5, p_flip: null }] },
          ],
          ...(wantsSpreads
            ? {
                live_spreads: { hl_vs_binance: { spread_bp8h: 0.6, spread_apr_pct: 6.57 } },
                forecast_spreads_8h: { hl_vs_binance: { predicted_spread_bp8h: 0.15 } },
                carry_persistence_24h: { venue: "binance", k: 3, q50: 0.5 },
              }
            : {}),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const client = new CohorraClient({ mode: "api", apiUrl: "https://edge.cohorra.com", fetchImpl: mockFetch, cacheEnabled: false });

  const spreads = await callTool(client, "cohorra_dex_funding", { view: "spreads", min_oi_usd: 2000000, limit: 10 });
  assert.match(spreads.content[0].text, /7-DEX funding & OI \(spreads\): 6 venue\(s\), 1 spread\(s\); top: SOL long extended \/ short hyperliquid \(21\.9% APR\)/);
  assert.match(seenUrls.at(-1), /view=spreads&min_oi_usd=2000000&limit=10/);

  const matrix = await callTool(client, "cohorra_dex_funding", { view: "matrix" });
  assert.match(matrix.content[0].text, /7-DEX funding & OI \(matrix\): 2 market\(s\) across 6 venue\(s\), 0 spread\(s\)/);

  const singleDexNoSpread = await callTool(client, "cohorra_dex_funding", { coin: "ETH" });
  assert.match(singleDexNoSpread.content[0].text, /7-DEX funding & OI \(ETH\): 1 venue\(s\) quoted, best spread: —/);

  const aevoVenue = await callTool(client, "cohorra_dex_funding", { coin: "BTC", venue: "aevo" });
  assert.equal(seenUrls.at(-1), "https://edge.cohorra.com/v1/data/dex/funding?coin=BTC&venue=aevo");
  assert.equal(aevoVenue.structuredContent.product, "cohorra_dex_funding");

  const cexAll = await callTool(client, "cohorra_cex_context", {});
  assert.equal(cexAll.structuredContent.coins_count, 2);
  assert.match(cexAll.content[0].text, /Cross-venue consensus \(all, 2 coin\(s\), venues: hyperliquid, binance, bybit, okx\): aggregate OI \$15\.00B/);

  const cexEth = await callTool(client, "cohorra_cex_context", { coin: "ETH" });
  assert.match(cexEth.content[0].text, /Cross-venue consensus \(ETH\): total OI \$5\.00B \(HL share 20\.5%\), OI-weighted funding 0\.82 bp\/8h, 24h liq \$25\.00M, crowd long 61\.2%/);

  // venue=all default (include_spreads omitted) auto-enables spreads on Edge.
  const ffAllDefault = await callTool(client, "cohorra_funding_forecast", { coin: "BTC", venue: "all" });
  assert.equal(seenUrls.at(-1), "https://edge.cohorra.com/v1/data/hl/funding-forecast?coin=BTC&venue=all");
  assert.ok(ffAllDefault.structuredContent.live_spreads);
  assert.match(ffAllDefault.content[0].text, /Multi-venue funding forecast for BTC \(venues: hyperliquid, binance, okx, 8h spreads: 1/);

  // Explicit include_spreads: false with venue=all MUST be sent to Edge and omit spreads.
  const ffAllNoSpreads = await callTool(client, "cohorra_funding_forecast", {
    coin: "BTC",
    venue: "all",
    include_spreads: false,
  });
  assert.equal(seenUrls.at(-1), "https://edge.cohorra.com/v1/data/hl/funding-forecast?coin=BTC&venue=all&include_spreads=false");
  assert.equal(ffAllNoSpreads.structuredContent.live_spreads, undefined);
  assert.equal(ffAllNoSpreads.structuredContent.forecast_spreads_8h, undefined);
  assert.match(ffAllNoSpreads.content[0].text, /8h spreads: 0/);
});

test("formatters render em-dash or omit tags on null percentages (never 0.0%) and guard empty-body raw === null", async () => {
  const mockFetch = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/v1/data/range") {
      return new Response(
        JSON.stringify({
          coin: "BTC",
          as_of: "2026-11-29T15:00:00Z",
          by_timeframe: {
            "1h": {
              price: 60000,
              horizons_min: [60],
              bands: { q10: [59000], q25: [59500], q50: [60000], q75: [60500], q90: [61000] },
              parts: [{ h_min: 60, calibration: { outer: { coverage: null, n: 0 }, inner: { coverage: null } } }],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.pathname === "/v1/data/hl/funding-forecast") {
      return new Response(
        JSON.stringify({
          coin: "BTC",
          issued_at: "2026-11-29T15:00:00Z",
          venues: [
            {
              venue: "hyperliquid",
              interval_h: 1,
              last_rate: null,
              horizons: [{ k: 3, settles_at: "2026-11-29T18:00:00Z", q25: null, q50: null, q75: null, p_flip: null }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.pathname === "/v1/data/hl/positioning") {
      return new Response(
        JSON.stringify({
          coin: "BTC",
          as_of: "2026-11-29T15:00:00Z",
          hours: [
            {
              hour_ms: 1796010000000,
              mark_px: 60000,
              long: { notional_usd: 0, wallets: 0, share_within_5pct: null },
              short: { notional_usd: 0, wallets: 0, share_within_5pct: null },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.pathname === "/v1/data/cex/context") {
      return new Response(
        JSON.stringify({
          product: "cohorra_cex_context",
          coin: "BTC",
          funding: { oi_weighted_bp_per_8h: null },
          open_interest: { total_usd: null, hl_share_pct: null },
          liquidation_pressure: { window_24h_usd: null },
          crowd_positioning: { blended_accounts_long_pct: null },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    // Empty 200 body -> client returns null (raw === null).
    return new Response("", { status: 200 });
  };

  const client = new CohorraClient({ mode: "api", apiUrl: "https://edge.cohorra.com", fetchImpl: mockFetch, cacheEnabled: false });

  const range = await callTool(client, "cohorra_range", { coin: "BTC", timeframe: "1h" });
  assert.doesNotMatch(range.content[0].text, /0\.0%/);
  assert.doesNotMatch(range.content[0].text, /80% live cov/);

  const ff = await callTool(client, "cohorra_funding_forecast", { coin: "BTC" });
  assert.match(ff.content[0].text, /p_flip —/);
  assert.doesNotMatch(ff.content[0].text, /0\.0%/);

  const pos = await callTool(client, "cohorra_hl_positioning", { coin: "BTC", hours: 1 });
  assert.match(pos.content[0].text, /Crowding split: —/);
  assert.doesNotMatch(pos.content[0].text, /0\.0% long/);

  const cex = await callTool(client, "cohorra_cex_context", { coin: "BTC" });
  assert.match(cex.content[0].text, /HL share —/);
  assert.match(cex.content[0].text, /crowd long —/);
  assert.doesNotMatch(cex.content[0].text, /0\.0%/);

  // Empty-body HTTP 200 throws 502 invalid_response instead of silently coercing to empty data (K5).
  await assert.rejects(
    () => callTool(client, "cohorra_scorecard", {}),
    (err) => err instanceof CohorraApiError && err.status === 502 && err.code === "invalid_response",
  );
  await assert.rejects(
    () => callTool(client, "cohorra_dex_funding", { coin: "BTC" }),
    (err) => err instanceof CohorraApiError && err.status === 502 && err.code === "invalid_response",
  );

  // Pass-through tools still safely guard raw === null if a custom client stub returns null.
  const nullStubClient = { fetchScorecard: async () => null };
  const emptyScorecard = await callTool(nullStubClient, "cohorra_scorecard", {});
  assert.deepEqual(emptyScorecard.structuredContent, {});
  assert.match(emptyScorecard.content[0].text, /status: unknown/);
});

test("as_of is declared in schema, forwarded on levels/positioning, separated in cache keys, and validated", async () => {
  const levelsSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_levels");
  const posSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_positioning");
  assert.equal(levelsSpec.inputSchema.properties.as_of.type, "string");
  assert.equal(posSpec.inputSchema.properties.as_of.type, "string");

  const seenUrls = [];
  let seq = 0;
  const mockFetch = async (url) => {
    seq += 1;
    seenUrls.push(url);
    const u = new URL(url);
    return new Response(
      JSON.stringify({
        coin: u.searchParams.get("coin"),
        state: "ok",
        as_of: u.searchParams.get("as_of") ?? "latest",
        reason: `call_${seq}`,
        hours: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    cacheEnabled: true,
    checkUpdates: false,
  });

  // Levels: no as_of, ISO as_of, unix-ms as_of must NOT collide in cache; repeat ISO must hit cache.
  const lvLatest = await callTool(client, "cohorra_hl_levels", { coin: "BTC", hours: 1 });
  const lvIso1 = await callTool(client, "cohorra_hl_levels", {
    coin: "BTC",
    hours: 1,
    as_of: "2026-11-30T12:00:00Z",
  });
  const lvMs = await callTool(client, "cohorra_hl_levels", {
    coin: "BTC",
    hours: 1,
    as_of: "1796040000000",
  });
  const lvIsoRepeat = await callTool(client, "cohorra_hl_levels", {
    coin: "BTC",
    hours: 1,
    as_of: "2026-11-30T12:00:00Z",
  });

  assert.equal(seenUrls.length, 3);
  assert.equal(seenUrls[0], "https://edge.cohorra.com/v1/data/hl/levels?coin=BTC&hours=1");
  assert.equal(seenUrls[1], "https://edge.cohorra.com/v1/data/hl/levels?coin=BTC&hours=1&as_of=2026-11-30T12%3A00%3A00Z");
  assert.equal(seenUrls[2], "https://edge.cohorra.com/v1/data/hl/levels?coin=BTC&hours=1&as_of=1796040000000");
  assert.equal(lvLatest.structuredContent.reason, "call_1");
  assert.equal(lvIso1.structuredContent.reason, "call_2");
  assert.equal(lvMs.structuredContent.reason, "call_3");
  assert.equal(lvIsoRepeat.structuredContent.reason, "call_2");

  // Positioning: as_of forwarded and cache-key separated.
  const posLatest = await callTool(client, "cohorra_hl_positioning", { coin: "ETH", hours: 1 });
  const posIso = await callTool(client, "cohorra_hl_positioning", {
    coin: "ETH",
    hours: 1,
    as_of: "2026-11-30T10:00:00Z",
  });
  const posIsoRepeat = await callTool(client, "cohorra_hl_positioning", {
    coin: "ETH",
    hours: 1,
    as_of: "2026-11-30T10:00:00Z",
  });

  assert.equal(seenUrls.length, 5);
  assert.equal(seenUrls[3], "https://edge.cohorra.com/v1/data/hl/positioning?coin=ETH&hours=1");
  assert.equal(
    seenUrls[4],
    "https://edge.cohorra.com/v1/data/hl/positioning?coin=ETH&hours=1&as_of=2026-11-30T10%3A00%3A00Z",
  );
  assert.equal(posLatest.structuredContent.reason, "call_4");
  assert.equal(posIso.structuredContent.reason, "call_5");
  assert.equal(posIsoRepeat.structuredContent.reason, "call_5");

  // Malformed as_of rejected cleanly via handleJsonRpc (isError: true).
  const badAsOf = await handleJsonRpc(
    {
      jsonrpc: "2.0",
      id: 40,
      method: "tools/call",
      params: { name: "cohorra_hl_levels", arguments: { coin: "BTC", as_of: "not-a-timestamp" } },
    },
    client,
  );
  assert.equal(badAsOf.result.isError, true);
  const badPayload = JSON.parse(badAsOf.result.content[0].text);
  assert.equal(badPayload.error, "invalid_arguments");
  assert.match(badPayload.message, /as_of must be an ISO-8601 UTC timestamp/);
  assert.equal(seenUrls.length, 5);
});

test("unknown tool arguments are rejected cleanly with isError: true naming unknown and allowed keys", async () => {
  let fetchCalls = 0;
  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => {
      fetchCalls += 1;
      return new Response("{}", { status: 200 });
    },
    checkUpdates: false,
  });

  await assert.rejects(
    () => callTool(client, "cohorra_hl_levels", { coin: "BTC", bogus_param: 123, extra: "x" }),
    (err) => {
      assert.ok(err instanceof CohorraApiError);
      assert.equal(err.code, "invalid_arguments");
      assert.equal(err.status, 400);
      assert.match(err.message, /bogus_param, extra/);
      assert.match(err.message, /coin, hours, as_of/);
      return true;
    },
  );

  const rpcErr = await handleJsonRpc(
    {
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: { name: "cohorra_hl_levels", arguments: { coin: "BTC", typo_key: true } },
    },
    client,
  );
  assert.equal(rpcErr.result.isError, true);
  const body = JSON.parse(rpcErr.result.content[0].text);
  assert.equal(body.error, "invalid_arguments");
  assert.equal(body.status, 400);
  assert.match(body.message, /Unknown argument\(s\) for cohorra_hl_levels: typo_key/);
  assert.match(body.message, /Allowed arguments: coin, hours, as_of/);

  const rpcNoArgsTool = await handleJsonRpc(
    {
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: { name: "cohorra_scorecard", arguments: { coin: "BTC" } },
    },
    client,
  );
  assert.equal(rpcNoArgsTool.result.isError, true);
  const noArgsBody = JSON.parse(rpcNoArgsTool.result.content[0].text);
  assert.equal(noArgsBody.error, "invalid_arguments");
  assert.match(noArgsBody.message, /Unknown argument\(s\) for cohorra_scorecard: coin/);
  assert.match(noArgsBody.message, /Allowed arguments: \(none\)/);

  assert.equal(fetchCalls, 0);
});

test("normalizeFundingForecast preserves last_settled_spreads and stale_words and respects include_spreads=false", () => {
  const raw = {
    coin: "BTC",
    issued_at: "2026-11-30T12:00:00Z",
    unit: "bp_per_8h",
    age_s: 4200,
    stale: true,
    stale_words: "Forecast feed is 70m old (>60m threshold).",
    venues: [
      {
        venue: "hyperliquid",
        interval_h: 1,
        last_rate: 1.0,
        horizons: [{ k: 3, settles_at: "2026-11-30T15:00:00Z", q25: 0.5, q50: 0.9, q75: 1.1, p_flip: 0.1 }],
      },
      {
        venue: "binance",
        interval_h: 8,
        last_rate: 0.4,
        horizons: [{ k: 3, settles_at: "2026-12-01T12:00:00Z", q25: 0.2, q50: 0.5, q75: 0.7, p_flip: 0.2 }],
      },
    ],
    live_spreads: {
      hl_vs_binance: { hl_live_bp8h: 1.05, cex_live_bp8h: 0.45, spread_bp8h: 0.6, basis: "live_accruing" },
    },
    last_settled_spreads: {
      hl_vs_binance: { hl_last_bp8h: 1.0, cex_last_bp8h: 0.4, spread_bp8h: 0.6, basis: "last_settled" },
    },
    forecast_spreads_8h: {
      hl_vs_binance: { predicted_spread_bp8h: 0.35 },
    },
    carry_persistence_24h: { venue: "binance", k: 3, q50: 0.5 },
    skill: { "hyperliquid/3": { skill: 0.12, brier_skill: 0.14 } },
    field_notes: { last_rate: "Settled print note" },
  };

  const withSpreads = normalizeFundingForecast(raw, { coin: "BTC", venue: "all" });
  assert.deepEqual(withSpreads.last_settled_spreads, raw.last_settled_spreads);
  assert.deepEqual(withSpreads.live_spreads, raw.live_spreads);
  assert.equal(withSpreads.stale, true);
  assert.equal(withSpreads.stale_words, "Forecast feed is 70m old (>60m threshold).");
  assert.deepEqual(withSpreads.field_notes, raw.field_notes);

  const withoutSpreads = normalizeFundingForecast(raw, { coin: "BTC", venue: "all", includeSpreads: false });
  assert.equal(withoutSpreads.live_spreads, undefined);
  assert.equal(withoutSpreads.last_settled_spreads, undefined);
  assert.equal(withoutSpreads.forecast_spreads_8h, undefined);
  assert.equal(withoutSpreads.carry_persistence_24h, undefined);
  assert.equal(withoutSpreads.stale_words, "Forecast feed is 70m old (>60m threshold).");

  const hlOnly = normalizeFundingForecast(raw, { coin: "BTC", venue: "hyperliquid", includeSpreads: false });
  assert.equal(hlOnly.stale_words, "Forecast feed is 70m old (>60m threshold).");
  assert.equal(hlOnly.horizons.length, 1);
});

test("cohorra_hl_book_walls strictly allowlists public fields, strips unlisted keys, and formats cleanly", async () => {
  const wallsSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_book_walls");
  assert.doesNotMatch(wallsSpec.description, /track record/i);
  assert.match(wallsSpec.description, /calibrated hold probability and rolling forward verification/i);

  const leakyPayload = {
    product: "cohorra_book_walls",
    venue: "hyperliquid",
    coin: "BTC",
    state: "live",
    as_of_ms: 1795985200000,
    usual_hold_rate: 0.007,
    read_at_ms: 1795985205000,
    internal_debug_meta: { leaked: true },
    walls: [
      {
        coin: "BTC",
        side: "bid",
        price: 60120,
        size_usd: 550000,
        distance_bp: 14.5,
        age_s: 120,
        hold_prob: 0.64,
        usual_hold_rate: 0.007,
        internal_debug_meta: { reached_count: 210, held_rate: 0.72 },
        extra_nested_blob: { secret: "drop_me" },
      },
    ],
    verification: {
      status: "live",
      scope: "crypto_perps",
      as_of_ms: 1795985000000,
      graded_at_ms: 1795985100000,
      unlisted_ver_key: { drop: true },
      last_7d: {
        n_touched: 240,
        n_held: 5,
        actual_hold_rate: 0.02,
        brier: 0.0049,
        bss: 0.41,
        unlisted_metric: 99,
      },
    },
  };

  const normalized = normalizeBookWalls(leakyPayload);
  assert.equal("internal_debug_meta" in normalized, false);
  assert.equal("internal_debug_meta" in normalized.walls[0], false);
  assert.equal("extra_nested_blob" in normalized.walls[0], false);
  assert.equal("unlisted_ver_key" in normalized.verification, false);
  assert.equal("unlisted_metric" in normalized.verification.last_7d, false);
  assert.equal(normalized.walls[0].hold_prob, 0.64);
  assert.equal(normalized.walls[0].distance_bp, 14.5);
  assert.equal(normalized.verification.last_7d.bss, 0.41);
  assert.equal(normalized.read_at_ms, 1795985205000);
  // Input object must not be mutated.
  assert.ok(leakyPayload.walls[0].internal_debug_meta);
  assert.ok(leakyPayload.verification.unlisted_ver_key);

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => new Response(JSON.stringify(leakyPayload), { status: 200 }),
    cacheEnabled: false,
    checkUpdates: false,
  });

  const res = await callTool(client, "cohorra_hl_book_walls", { coin: "BTC" });
  assert.equal("internal_debug_meta" in res.structuredContent, false);
  assert.equal("internal_debug_meta" in res.structuredContent.walls[0], false);
  assert.equal("extra_nested_blob" in res.structuredContent.walls[0], false);
  assert.equal("unlisted_ver_key" in res.structuredContent.verification, false);
  assert.ok(!res.content[0].text.includes("internal_debug_meta"));
  assert.ok(!res.content[0].text.includes("extra_nested_blob"));
  assert.match(res.content[0].text, /^Hyperliquid standing walls for BTC: 1 wall\(s\) \(verification: live\)/);
});

test("all 6 MCP prompts remind agents to cite delay_hours and disclose 24h Free-tier delay", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  for (const spec of PROMPT_SPECS) {
    const args =
      spec.name === "world_shock_stress"
        ? { shock_asset: "BTC", shock_pct: "-10", coin: "ETH" }
        : { coin: "BTC" };
    const res = await handleJsonRpc(
      {
        jsonrpc: "2.0",
        id: 50,
        method: "prompts/get",
        params: { name: spec.name, arguments: args },
      },
      client,
    );
    const text = res.result.messages[0].content.text;
    assert.match(text, /as_of/, `${spec.name} should mention as_of`);
    assert.match(text, /delay_hours/, `${spec.name} should mention delay_hours`);
    assert.match(text, /Free-tier responses are 24h delayed/i, `${spec.name} should mention Free-tier 24h delay`);
  }
});

test("packaged fixtures, src, and README contain zero banned internal grading/model strings", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const banned = [
    "live_forward_grader",
    "confirm-window",
    "MAE floor",
    "point_off",
    "flip_off",
    "Chronos",
    "Kronos",
    "LightGBM",
    "Isotonic",
    "conformal",
    "RD34",
  ];
  const srcDir = path.join(PKG_ROOT, "src");
  const files = [
    path.join(PKG_ROOT, "README.md"),
    ...fs.readdirSync(FIXTURES_DIR).map((f) => path.join(FIXTURES_DIR, f)),
    ...fs.readdirSync(srcDir).map((f) => path.join(srcDir, f)),
  ];
  for (const fp of files) {
    const body = fs.readFileSync(fp, "utf8");
    for (const term of banned) {
      assert.equal(body.includes(term), false, `${path.basename(fp)} must not contain ${term}`);
    }
  }
  const readme = fs.readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  assert.match(readme, /Cohorra Pro\s*\(`\$49\/mo` or `\$490\/yr`/i);
  assert.match(readme, /Cohorra Scale\s*\(`\$129\/mo` or `\$1,290\/yr`/i);
  assert.match(readme, /Enterprise\s*\(`From \$750\/mo`/i);
  assert.match(readme, /Archive Pack: Full v1.*`\$49` once/i);
  assert.doesNotMatch(
    readme,
    /pass_7d|7-Day Live Pass|7-Day Pass|\$19\b|\$29\b|\$25\/mo|\$50\/mo|\bBuilder\b|Founding|first 25|first 15|\$79\b|\$199\b|\$790\b|\$1,990\b/i,
  );
  assert.match(readme, /6 venues: HL, Binance, Bybit, OKX, Bitfinex & HTX/);
  assert.match(readme, /https:\/\/cohorra\.com\/portal\/keys/);
  assert.match(readme, /https:\/\/cohorra\.com\/desk/);
  assert.doesNotMatch(readme, /suite\.cohorra\.com|cohorra\.com\/suite/);
  assert.match(readme, /https:\/\/cohorra\.com\/data#playground/);
  assert.match(readme, /https:\/\/cohorra\.com\/pricing/);
  assert.match(readme, /Core What-If, X-Ray, and hedge capacity with SLA/);
  assert.doesNotMatch(readme, /commercial weight/i);
  assert.doesNotMatch(readme, /World Model/);
  assert.match(readme, /Data Provided by Databento/);
  assert.match(readme, /Cohorra is a trade name of Vestige LLC/);
  assert.match(readme, /Live Free Sandbox/);
  assert.match(readme, /CohorraClient/);
  assert.match(readme, /Cohorra Desk Pro/);

  // v0.4.7 schema & Cohorra Core 222-market parity checks.
  const hedgeSpec = TOOL_SPECS.find((t) => t.name === "cohorra_world_hedge");
  assert.match(hedgeSpec.description, /Cohorra Core/);
  assert.match(hedgeSpec.description, /222 markets/);
  assert.match(hedgeSpec.description, /BTC, ETH, SOL, HYPE, BNB, XRP, xyz:SP500, xyz:XYZ100, xyz:GOLD, xyz:SILVER/);
  assert.match(
    hedgeSpec.inputSchema.properties.hedge_instruments.description,
    /BTC, ETH, SOL, HYPE, BNB, XRP, xyz:SP500, xyz:XYZ100, xyz:GOLD, xyz:SILVER/,
  );
  const fanSpec = TOOL_SPECS.find((t) => t.name === "cohorra_world_fan");
  assert.match(fanSpec.description, /Cohorra Core/);
  assert.match(fanSpec.description, /222 Hyperliquid crypto/);
  assert.match(fanSpec.description, /1h\/2h\/4h\/24h return & price cones/);
  assert.match(fanSpec.description, /updated every 15 min/);
  assert.doesNotMatch(fanSpec.description, /updated every 5 min|15m\/1h\/2h\/4h\/24h|Live BTC & xyz:NVDA/);
  assert.match(fanSpec.description, /FARTCOIN/);
  const whatIfSpec = TOOL_SPECS.find((t) => t.name === "cohorra_world_what_if");
  assert.match(whatIfSpec.description, /Cohorra Core 2h What-If/);
  assert.match(whatIfSpec.description, /222 Hyperliquid crypto/);
  assert.match(whatIfSpec.description, /221-market contagion/);
  assert.match(whatIfSpec.description, /updated every 15 min/);
  assert.doesNotMatch(whatIfSpec.description, /on BTC & xyz:NVDA with a Free API key|Free sandbox & Pro/i);
  const briefSpec = TOOL_SPECS.find((t) => t.name === "cohorra_world_brief");
  assert.match(briefSpec.description, /Cohorra Core 2h cross-asset Risk Brief/);
  assert.match(briefSpec.description, /222 Hyperliquid crypto/);
  assert.match(briefSpec.description, /updated every 15 min/);
  assert.doesNotMatch(briefSpec.description, /Live for BTC & xyz:NVDA with a Free API key/i);
  const xraySpec = TOOL_SPECS.find((t) => t.name === "cohorra_world_xray");
  assert.match(xraySpec.description, /Cohorra Core Portfolio Diversification X-Ray over 222 markets/);
  assert.match(xraySpec.description, /updated every 15 min/);
  const stressPrompt = PROMPT_SPECS.find((p) => p.name === "world_shock_stress");
  assert.match(stressPrompt.description, /Cohorra Core 2h/);
  assert.match(stressPrompt.description, /222 markets/);
  assert.match(stressPrompt.description, /updated every 15 min/);
  assert.doesNotMatch(stressPrompt.description, /Free API key sandbox for BTC\/xyz:NVDA/i);
  assert.match(SERVER_INSTRUCTIONS, /222-market Cohorra Core/);
  assert.match(SERVER_INSTRUCTIONS, /1h-24h cones/);
  assert.doesNotMatch(SERVER_INSTRUCTIONS, /15m-24h cones|\b5m Core 2h|BTC\+xyz:NVDA/);
  assert.match(SERVER_INSTRUCTIONS, /world_\* 222 HL\+HIP-3 \(15m;/);
  assert.match(SERVER_INSTRUCTIONS, /15m Core 2h/);
  assert.match(readme, /1h–24h cones/);
  assert.match(readme, /Live \(15m\)/);
  assert.doesNotMatch(readme, /15m–24h cones|15m\/1h\/2h\/4h\/24h|\b5m for Cohorra Core|`5m` for Cohorra Core|Live \(5m\)|Live Sandbox \(`BTC`, `xyz:NVDA`\)|Live Sandbox \(1 shock: `BTC`, `xyz:NVDA`\)|`BTC` \+ `xyz:NVDA` live/);
  const dexSpecSync = TOOL_SPECS.find((t) => t.name === "cohorra_dex_funding");
  assert.match(dexSpecSync.description, /850\+/);
  assert.doesNotMatch(dexSpecSync.description, /900\+/);
  assert.match(SERVER_INSTRUCTIONS, /850\+/);
  assert.doesNotMatch(SERVER_INSTRUCTIONS, /900\+/);
  assert.match(SERVER_INSTRUCTIONS, /nightly \(~5:30 AM ET\)/);
  assert.doesNotMatch(SERVER_INSTRUCTIONS, /AM\+midday/);

  // Zero misleading <60s freshness claims, internal wallet_track_record leaks, or stale retired branding/counts.
  const serverJson = fs.readFileSync(path.join(PKG_ROOT, "server.json"), "utf8");
  const pkgJson = fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8");
  const staleBrandRe = new RegExp(
    [
      ["world", "model"].join(" "),
      ["world", "2h"].join(" "),
      "volterra",
      `5${8}[- ]?(market|asset)`,
      `5${7}[- ]?(market|asset)`,
    ].join("|"),
    "i",
  );
  const propAlphaRe = /\bkalshi\b|\bCWSK\b|\bliq_radar\b|world_pro_skewt|world_pro_paths_owner|\bowner_fast\b|\bPro\s+v3[1-9]\+?|\bprop_alpha\b/i;
  for (const [label, body] of [
    ["README.md", readme],
    ["package.json", pkgJson],
    ["server.json", serverJson],
    ["SERVER_INSTRUCTIONS", SERVER_INSTRUCTIONS],
    ...fs.readdirSync(srcDir).map((f) => [f, fs.readFileSync(path.join(srcDir, f), "utf8")]),
    ...fs.readdirSync(FIXTURES_DIR).map((f) => [f, fs.readFileSync(path.join(FIXTURES_DIR, f), "utf8")]),
  ]) {
    assert.equal(body.includes("<60s"), false, `${label} must not claim <60s freshness`);
    assert.equal(body.includes("wallet_track_record"), false, `${label} must not leak wallet_track_record`);
    assert.doesNotMatch(body, staleBrandRe, `${label} must not contain stale retired branding or market count`);
    assert.doesNotMatch(body, propAlphaRe, `${label} must not leak proprietary alpha tokens`);
  }
  assert.match(serverJson, /15m Cohorra Core with 1h-24h cones/);
  assert.doesNotMatch(serverJson, /\b5m Cohorra Core|BTC\/xyz:NVDA/);

  // Schema alignment: include_spreads has no default: true; min_oi_usd defaults to 1000000.
  const ffSpec = TOOL_SPECS.find((t) => t.name === "cohorra_funding_forecast");
  assert.equal("default" in ffSpec.inputSchema.properties.include_spreads, false);
  const dexSpec = TOOL_SPECS.find((t) => t.name === "cohorra_dex_funding");
  assert.equal(dexSpec.inputSchema.properties.min_oi_usd.default, 1000000);
  assert.deepEqual(dexSpec.inputSchema.properties.venue.enum, [
    "hyperliquid",
    "lighter",
    "paradex",
    "dydx",
    "extended",
    "aster",
    "aevo",
  ]);
});

test("normalizeLevels tracks privacy-withheld bands instead of treating null as $0 and preserves missing_band", async () => {
  // 1. Bundled BTC fixture omits 0-0.5 on both sides (null in hours) and carries missing_band.
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  const btcLevels = await callTool(client, "cohorra_hl_levels", { coin: "BTC", hours: 1 });
  const near = btcLevels.structuredContent.ladder.near_mark_summary;
  assert.equal(near.long_within_2pct_usd, 16700000);
  assert.equal(near.short_within_2pct_usd, 6205000);
  assert.deepEqual(near.withheld_bands_within_2pct, { long: 1, short: 1, total: 2 });
  assert.deepEqual(near.withheld_bands_within_5pct, { long: 1, short: 1, total: 2 });
  assert.equal(near.partial_due_to_withheld_bands, true);
  assert.match(btcLevels.structuredContent.missing_band, /fewer than 5 wallets/i);
  assert.match(btcLevels.content[0].text, /excludes 2 withheld band\(s\)/);

  // 2. Explicit null rows inside ladder.rows: never collapsed to $0; all-null returns null total with withheld count.
  const explicitNulls = normalizeLevels(
    {
      coin: "ETH",
      state: "ok",
      missing_band: "Withheld <5 wallets.",
      ladder: {
        mark_px: 3000,
        rows: [
          { side: "long", band: "0-0.5", notional_usd: null, wallets: null },
          { side: "long", band: "0.5-1", notional_usd: null, wallets: null },
          { side: "long", band: "1-2", notional_usd: null, wallets: null },
          { side: "long", band: "2-3", notional_usd: 500000, wallets: 12 },
          { side: "short", band: "0-0.5", notional_usd: 100000, wallets: 7 },
          { side: "short", band: "0.5-1", notional_usd: null, wallets: null },
          { side: "short", band: "1-2", notional_usd: 200000, wallets: 9 },
        ],
      },
      hours: [],
    },
    { coin: "ETH", hours: 1 },
  );
  assert.equal(explicitNulls.missing_band, "Withheld <5 wallets.");
  assert.equal(explicitNulls.ladder.near_mark_summary.long_within_2pct_usd, null);
  assert.equal(explicitNulls.ladder.near_mark_summary.short_within_2pct_usd, 300000);
  assert.equal(explicitNulls.ladder.near_mark_summary.long_within_5pct_usd, 500000);
  assert.deepEqual(explicitNulls.ladder.near_mark_summary.withheld_bands_within_2pct, { long: 3, short: 1, total: 4 });
  assert.deepEqual(explicitNulls.ladder.near_mark_summary.withheld_bands_within_5pct, { long: 3, short: 1, total: 4 });
  assert.equal(explicitNulls.ladder.near_mark_summary.partial_due_to_withheld_bands, true);

  // 3. Complete bands with zero nulls omit withheld caveat fields.
  const complete = normalizeLevels(
    {
      coin: "BTC",
      state: "ok",
      bands: [
        { band: "0-0.5", lo_pct: 0, hi_pct: 0.5 },
        { band: "0.5-1", lo_pct: 0.5, hi_pct: 1 },
        { band: "1-2", lo_pct: 1, hi_pct: 2 },
        { band: "2-3", lo_pct: 2, hi_pct: 3 },
        { band: "3-5", lo_pct: 3, hi_pct: 5 },
      ],
      ladder: {
        mark_px: 60000,
        rows: ["long", "short"].flatMap((side) =>
          ["0-0.5", "0.5-1", "1-2", "2-3", "3-5"].map((band) => ({ side, band, notional_usd: 100000, wallets: 10 })),
        ),
      },
      hours: [],
    },
    { coin: "BTC", hours: 1 },
  );
  assert.equal(complete.ladder.near_mark_summary.long_within_2pct_usd, 300000);
  assert.equal(complete.ladder.near_mark_summary.long_within_5pct_usd, 500000);
  assert.equal("withheld_bands_within_2pct" in complete.ladder.near_mark_summary, false);
  assert.equal("withheld_bands_within_5pct" in complete.ladder.near_mark_summary, false);
  assert.equal("partial_due_to_withheld_bands" in complete.ladder.near_mark_summary, false);
});

test("normalizeRange preserves withheld_horizons_min and withdrawn from Edge responses", async () => {
  const raw = {
    product: "cohorra_range",
    coin: "SOL",
    as_of: "2026-12-01T12:00:00Z",
    by_timeframe: {
      "1h": {
        t0: "2026-12-01T12:00:00Z",
        issued_at: "2026-12-01T12:00:30Z",
        price: 180.5,
        horizons_min: [60],
        bands: { q10: [176], q25: [178], q50: [180.5], q75: [183], q90: [185] },
        parts: [],
        withheld_horizons_min: [240, 1440],
        withdrawn: [{ h_min: 240, reason: "circuit_breaker" }],
      },
    },
  };

  const normalized = normalizeRange(raw, { coin: "SOL", timeframe: "1h" });
  assert.deepEqual(normalized.withheld_horizons_min, [240, 1440]);
  assert.deepEqual(normalized.withdrawn, [{ h_min: 240, reason: "circuit_breaker" }]);

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => new Response(JSON.stringify(raw), { status: 200 }),
    cacheEnabled: false,
    checkUpdates: false,
  });
  const res = await callTool(client, "cohorra_range", { coin: "SOL", timeframe: "1h" });
  assert.deepEqual(res.structuredContent.withheld_horizons_min, [240, 1440]);
  assert.deepEqual(res.structuredContent.withdrawn, [{ h_min: 240, reason: "circuit_breaker" }]);
  assert.match(res.content[0].text, /Withheld horizons \(min\): 240, 1440/);
});

test("fixtures mode rejects missing non-BTC coins with honest 404 fixture_not_found instead of serving BTC data", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });

  const perCoinTools = [
    ["cohorra_hl_levels", { coin: "ETH" }],
    ["cohorra_range", { coin: "SOL", timeframe: "1h" }],
    ["cohorra_funding_forecast", { coin: "ETH" }],
    ["cohorra_hl_positioning", { coin: "ETH" }],
    ["cohorra_hl_book_walls", { coin: "SOL" }],
    ["cohorra_hl_order_cost", { coin: "ETH" }],
    ["cohorra_dex_funding", { coin: "ETH" }],
    ["cohorra_cex_context", { coin: "SOL" }],
    ["cohorra_options_regime", { coin: "ETH" }],
    ["cohorra_hl_flow_regime", { coin: "SOL" }],
    ["cohorra_hl_fill_forecast", { coin: "ETH" }],
    ["cohorra_regime_state", { coin: "SOL" }],
  ];

  for (const [toolName, args] of perCoinTools) {
    await assert.rejects(
      () => callTool(client, toolName, args),
      (err) => {
        assert.ok(err instanceof CohorraApiError, `${toolName} should throw CohorraApiError`);
        assert.equal(err.status, 404, `${toolName} should return 404`);
        assert.equal(err.code, "fixture_not_found", `${toolName} should use fixture_not_found`);
        assert.match(err.message, /only bundles BTC/i, `${toolName} should explain only BTC fixture is bundled`);
        return true;
      },
    );
  }

  // Coinless tools and multi-coin hl_cascade continue working cleanly in fixtures mode.
  const scorecard = await callTool(client, "cohorra_scorecard", {});
  assert.equal(scorecard.structuredContent.status, "ok");

  const cascadeEth = await callTool(client, "cohorra_hl_cascade", { coin: "ETH" });
  assert.equal(cascadeEth.structuredContent.available, true);
  assert.equal(cascadeEth.structuredContent.coin, "ETH");

  // Unbundled coins on hl_cascade and hl_wallet_groups MUST refuse with 404 fixture_not_found (K8).
  for (const [toolName, args] of [
    ["cohorra_hl_cascade", { coin: "DOGE" }],
    ["cohorra_hl_cascade", { coin: "SOL" }],
    ["cohorra_hl_wallet_groups", { coin: "ETH" }],
    ["cohorra_hl_wallet_groups", { coin: "SOL" }],
  ]) {
    await assert.rejects(
      () => callTool(client, toolName, args),
      (err) => {
        assert.ok(err instanceof CohorraApiError, `${toolName} should throw CohorraApiError`);
        assert.equal(err.status, 404, `${toolName} should return 404`);
        assert.equal(err.code, "fixture_not_found", `${toolName} should use fixture_not_found`);
        return true;
      },
    );
  }

  const groups = await callTool(client, "cohorra_hl_wallet_groups", {});
  assert.equal(groups.structuredContent.status, "experimental");

  const groupsBtc = await callTool(client, "cohorra_hl_wallet_groups", { coin: "BTC" });
  assert.equal(groupsBtc.structuredContent.status, "experimental");

  // When a per-coin fixture file exists in a custom fixtures directory, it is resolved cleanly.
  const customDir = mkdtempSync(path.join(os.tmpdir(), "cohorra-mcp-fixtures-"));
  try {
    writeFileSync(
      path.join(customDir, "dex_funding_eth.json"),
      JSON.stringify({
        product: "cohorra_dex_funding",
        view: "coin",
        coin: "ETH",
        venues: { hyperliquid: { ok: true } },
        by_venue: { hyperliquid: { bp_per_8h: 0.75, apr_pct: 8.21, oi_usd: 900000000 } },
        best_spread: null,
      }),
    );
    const customClient = new CohorraClient({ mode: "fixtures", fixturesDir: customDir });
    const ethDex = await callTool(customClient, "cohorra_dex_funding", { coin: "ETH" });
    assert.equal(ethDex.structuredContent.coin, "ETH");
    assert.equal(ethDex.structuredContent.by_venue.hyperliquid.bp_per_8h, 0.75);
  } finally {
    rmSync(customDir, { recursive: true, force: true });
  }
});

test("K1: abort timer stays active across body read when server sends 200 headers then stalls", async () => {
  const openSockets = new Set();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"partial":');
    // Intentionally never end the response body.
  });
  server.on("connection", (sock) => {
    openSockets.add(sock);
    sock.on("close", () => openSockets.delete(sock));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const client = new CohorraClient({
      mode: "api",
      apiUrl: `http://127.0.0.1:${port}`,
      timeoutMs: 120,
      cacheEnabled: false,
      checkUpdates: false,
    });
    const t0 = Date.now();
    await assert.rejects(
      () => client.fetchScorecard(),
      (err) => {
        assert.ok(err instanceof CohorraApiError);
        assert.equal(err.code, "network_error");
        assert.match(err.message, /timed out after 120ms/i);
        return true;
      },
    );
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 80 && elapsed < 2000, `expected timeout near 120ms, got ${elapsed}ms`);
  } finally {
    for (const sock of openSockets) sock.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("K5: HTTP 200 non-JSON and empty bodies raise 502 invalid_response instead of false unavailable", async () => {
  const mockFetch = async (url) => {
    if (url.includes("HTML")) {
      return new Response("<html><body>upstream proxy ok</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    return new Response("   ", { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    checkUpdates: false,
  });

  const htmlRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 501, method: "tools/call", params: { name: "cohorra_funding_forecast", arguments: { coin: "HTML" } } },
    client,
  );
  assert.equal(htmlRpc.result.isError, true);
  const htmlErr = JSON.parse(htmlRpc.result.content[0].text);
  assert.equal(htmlErr.error, "invalid_response");
  assert.equal(htmlErr.status, 502);
  assert.match(htmlErr.message, /non-JSON/i);

  const emptyRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 502, method: "tools/call", params: { name: "cohorra_scorecard", arguments: {} } },
    client,
  );
  assert.equal(emptyRpc.result.isError, true);
  const emptyErr = JSON.parse(emptyRpc.result.content[0].text);
  assert.equal(emptyErr.error, "invalid_response");
  assert.equal(emptyErr.status, 502);
  assert.match(emptyErr.message, /empty response body/i);
});

test("K2: typed InvalidArgumentsError maps to invalid_arguments while unexpected errors map to internal_error", async () => {
  assert.throws(() => normalizeCoin("bad/coin"), (err) => err instanceof InvalidArgumentsError);

  const crashingClient = {
    fetchScorecard: async () => {
      throw new TypeError("Cannot read properties of undefined (reading 'boom')");
    },
    fetchLevels: async () => ({ coin: "BTC", state: "ok", hours: [] }),
  };

  // Validation error -> invalid_arguments
  const badArgRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 201, method: "tools/call", params: { name: "cohorra_hl_levels", arguments: { coin: "bad/coin" } } },
    crashingClient,
  );
  assert.equal(badArgRpc.result.isError, true);
  const badArgBody = JSON.parse(badArgRpc.result.content[0].text);
  assert.equal(badArgBody.error, "invalid_arguments");

  // Unexpected runtime bug -> internal_error (NEVER invalid_arguments!)
  const internalRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 202, method: "tools/call", params: { name: "cohorra_scorecard", arguments: {} } },
    crashingClient,
  );
  assert.equal(internalRpc.result.isError, true);
  const internalBody = JSON.parse(internalRpc.result.content[0].text);
  assert.equal(internalBody.error, "internal_error");
  assert.match(internalBody.message, /Cannot read properties of undefined/);
});

test("K3: CohorraApiError forwards upgrade_url, required, state, and updated 30/60 req/min rate-limit copy", async () => {
  const mockFetch = async (url) => {
    if (url.includes("UPGRADE")) {
      return new Response(
        JSON.stringify({
          error: "forbidden",
          words: "Cohorra Pro tier required for live non-BTC/ETH access.",
          required: "pro",
          upgrade_url: "https://cohorra.com/portal/keys",
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("WARM")) {
      return new Response(
        JSON.stringify({
          error: "warming_delayed_preview",
          words: "24h delayed preview is still warming up.",
          state: "warming_delayed_preview",
        }),
        { status: 503, headers: { "content-type": "application/json", "retry-after": "300" } },
      );
    }
    return new Response(JSON.stringify({ error: "rate", words: "Rate limit exceeded" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "15" },
    });
  };

  const keylessClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    checkUpdates: false,
  });

  const upg = await handleJsonRpc(
    { jsonrpc: "2.0", id: 301, method: "tools/call", params: { name: "cohorra_hl_cascade", arguments: { coin: "UPGRADE" } } },
    keylessClient,
  );
  const upgBody = JSON.parse(upg.result.content[0].text);
  assert.equal(upgBody.error, "forbidden");
  assert.equal(upgBody.status, 403);
  assert.equal(upgBody.required, "pro");
  assert.equal(upgBody.upgrade_url, "https://cohorra.com/portal/keys");

  const warm = await handleJsonRpc(
    { jsonrpc: "2.0", id: 302, method: "tools/call", params: { name: "cohorra_hl_cascade", arguments: { coin: "WARM" } } },
    keylessClient,
  );
  const warmBody = JSON.parse(warm.result.content[0].text);
  assert.equal(warmBody.error, "warming_delayed_preview");
  assert.equal(warmBody.status, 503);
  assert.equal(warmBody.state, "warming_delayed_preview");
  assert.equal(warmBody.retry_after_s, 300);

  const rl = await handleJsonRpc(
    { jsonrpc: "2.0", id: 303, method: "tools/call", params: { name: "cohorra_hl_cascade", arguments: { coin: "LIMIT" } } },
    keylessClient,
  );
  const rlBody = JSON.parse(rl.result.content[0].text);
  assert.equal(rlBody.error, "rate_limited");
  assert.match(rlBody.hint, /30 req\/min keyless \/ 60 req\/min Free key/);
  assert.match(rlBody.hint, /Free key 60, Pro 120, Scale 600 req\/min/);
  assert.doesNotMatch(rlBody.hint, /Builder/);
  assert.doesNotMatch(rlBody.hint, /15 req\/min/);
  assert.doesNotMatch(rlBody.hint, /Free 20/);
});

test("K4: normalizeCascade preserves validated_moves_pct & flags unvalidated moves; normalizeFundingForecast preserves stale:null & honest available", async () => {
  const cascadeRaw = {
    coins: [
      {
        coin: "BTC",
        horizon_min: 30,
        from_price: 65000,
        validated_moves_pct: [1, 2],
        moves: [
          { move_pct: 1, side: "shorts", middle_usd: 5000000, p10_usd: 2000000, p90_usd: 8000000, map_usd: 1000000 },
          { move_pct: -2, side: "longs", middle_usd: 20000000, p10_usd: 15000000, p90_usd: 25000000, map_usd: 14000000 },
          { move_pct: 5, side: "shorts", middle_usd: 90000000, p10_usd: 40000000, p90_usd: 120000000, map_usd: 60000000 },
        ],
      },
    ],
  };
  const norm = normalizeCascade(cascadeRaw, { coin: "BTC" });
  assert.deepEqual(norm.validated_moves_pct, [1, 2]);
  assert.deepEqual(norm.unvalidated_moves_pct, [5]);
  assert.equal(norm.moves[0].validated, true);
  assert.equal(norm.moves[1].validated, true);
  assert.equal(norm.moves[2].validated, false);

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => new Response(JSON.stringify(cascadeRaw), { status: 200 }),
    cacheEnabled: false,
    checkUpdates: false,
  });
  const cascadeRes = await callTool(client, "cohorra_hl_cascade", { coin: "BTC" });
  assert.deepEqual(cascadeRes.structuredContent.validated_moves_pct, [1, 2]);
  assert.match(cascadeRes.content[0].text, /\+5% \(shorts\).*\[UNVALIDATED — outside validated_moves_pct\]/);
  assert.match(cascadeRes.content[0].text, /Warning: unvalidated move\(s\) \(\+5%\)/);

  // Funding forecast: stale: null stays null on both multi-venue and HL-only paths.
  const ffNullStale = normalizeFundingForecast(
    {
      coin: "BTC",
      issued_at: "2026-12-01T12:00:00Z",
      stale: null,
      venues: [{ venue: "hyperliquid", interval_h: 1, last_rate: 1.0, horizons: [] }],
    },
    { coin: "BTC", venue: "hyperliquid", includeSpreads: false },
  );
  assert.equal(ffNullStale.stale, null);
  assert.equal(ffNullStale.available, true);

  const ffAllNullStale = normalizeFundingForecast(
    {
      coin: "BTC",
      issued_at: "2026-12-01T12:00:00Z",
      stale: null,
      venues: [{ venue: "binance", interval_h: 8, last_rate: 0.4, horizons: [] }],
    },
    { coin: "BTC", venue: "all" },
  );
  assert.equal(ffAllNullStale.stale, null);
  assert.equal(ffAllNullStale.available, true);

  // Empty / malformed funding payload MUST NOT default available to true.
  const ffEmpty = normalizeFundingForecast({}, { coin: "BTC", venue: "all" });
  assert.equal(ffEmpty.available, false);
  assert.equal(ffEmpty.stale, null);

  const ffMalformed = normalizeFundingForecast({ raw: "garbage" }, { coin: "BTC", venue: "binance" });
  assert.equal(ffMalformed.available, false);
});

test("K6: cohorra_hl_wallet_groups supports optional limit (1-100), forwards query param, and validates bounds", async () => {
  const spec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_wallet_groups");
  assert.equal(spec.inputSchema.properties.limit.type, "integer");
  assert.equal(spec.inputSchema.properties.limit.minimum, 1);
  assert.equal(spec.inputSchema.properties.limit.maximum, 100);

  const seenUrls = [];
  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async (url) => {
      seenUrls.push(url);
      return new Response(
        JSON.stringify({ product: "cohorra_wallet_groups", status: "experimental", groups: [{ group_id: "G1" }] }),
        { status: 200 },
      );
    },
    cacheEnabled: false,
    checkUpdates: false,
  });

  await callTool(client, "cohorra_hl_wallet_groups", { coin: "btc", limit: 5 });
  assert.equal(seenUrls[0], "https://edge.cohorra.com/v1/data/hl/wallet-groups?coin=BTC&limit=5");

  await callTool(client, "cohorra_hl_wallet_groups", { limit: 10 });
  assert.equal(seenUrls[1], "https://edge.cohorra.com/v1/data/hl/wallet-groups?limit=10");

  for (const badLimit of [0, -1, 101, 2.5, "abc", true, ""]) {
    await assert.rejects(
      () => callTool(client, "cohorra_hl_wallet_groups", { limit: badLimit }),
      (err) => err instanceof InvalidArgumentsError && /limit must be an integer between 1 and 100/.test(err.message),
    );
  }
});

test("K7: protocolVersion negotiation, zero replies for any id-less notification, and capped stdio line reader", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });

  assert.deepEqual(SUPPORTED_PROTOCOL_VERSIONS, ["2025-06-18", "2025-03-26", "2024-11-05"]);

  for (const v of SUPPORTED_PROTOCOL_VERSIONS) {
    const r = await handleJsonRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: v } }, client);
    assert.equal(r.result.protocolVersion, v);
  }
  const fallback = await handleJsonRpc(
    { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-99-99" } },
    client,
  );
  assert.equal(fallback.result.protocolVersion, "2025-03-26");
  const omitted = await handleJsonRpc({ jsonrpc: "2.0", id: 3, method: "initialize", params: {} }, client);
  assert.equal(omitted.result.protocolVersion, "2025-03-26");

  // ANY JSON-RPC message without id MUST return null (never emit a reply).
  const idlessMessages = [
    { jsonrpc: "2.0", method: "initialize", params: { protocolVersion: "2025-03-26" } },
    { jsonrpc: "2.0", method: "tools/list" },
    { jsonrpc: "2.0", method: "tools/call", params: { name: "cohorra_scorecard", arguments: {} } },
    { jsonrpc: "2.0", method: "prompts/list" },
    { jsonrpc: "2.0", method: "prompts/get", params: { name: "hl_risk_brief", arguments: { coin: "BTC" } } },
    { jsonrpc: "2.0", method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", method: "unknown/method" },
  ];
  for (const msg of idlessMessages) {
    const res = await handleJsonRpc(msg, client);
    assert.equal(res, null, `notification ${msg.method} without id must emit no reply`);
  }

  // serveStdio: 0 output for id-less notifications + rejects oversized lines > MAX_STDIO_LINE_BYTES and recovers.
  const input = new PassThrough();
  const written = [];
  const output = { write: (s) => written.push(String(s)) };
  serveStdio(client, { input, output });

  input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "tools/list" })}\n`);
  input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "initialize", params: {} })}\n`);
  // Oversized line split across chunks (> 256 KiB)
  const oversizedHalf = "x".repeat(Math.floor(MAX_STDIO_LINE_BYTES / 2) + 1024);
  input.write(`{"jsonrpc":"2.0","id":99,"method":"ping","pad":"${oversizedHalf}`);
  input.write(`${oversizedHalf}"}\n`);
  // Subsequent valid request MUST still succeed after dropping oversized line.
  input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 77, method: "ping" })}\n`);
  input.end();

  await new Promise((r) => setTimeout(r, 30));
  const replies = written.join("").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(replies.length, 2);
  assert.equal(replies[0].id, null);
  assert.equal(replies[0].error.code, -32600);
  assert.match(replies[0].error.message, /exceeds maximum line size/);
  assert.deepEqual(replies[1], { jsonrpc: "2.0", id: 77, result: {} });
});

test("K8 & K9: fixtures mark state:'fixture' + sample_fixture:true (never state:'live') and README aligns cadences/limits/links", async () => {
  const sixFixtures = [
    "hl_book_walls_btc.json",
    "hl_order_cost_btc.json",
    "hl_fill_forecast_btc.json",
    "hl_flow_regime_btc.json",
    "options_regime_btc.json",
    "regime_state_btc.json",
  ];
  for (const fname of sixFixtures) {
    const rawText = readFileSync(path.join(FIXTURES_DIR, fname), "utf8");
    const doc = JSON.parse(rawText);
    assert.equal(doc.state, "fixture", `${fname} state must be fixture`);
    assert.equal(doc.sample_fixture, true, `${fname} sample_fixture must be true`);
    assert.doesNotMatch(rawText, /"state"\s*:\s*"live"/, `${fname} must not contain state:"live"`);
  }

  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  const walls = await callTool(client, "cohorra_hl_book_walls", { coin: "BTC" });
  assert.equal(walls.structuredContent.state, "fixture");
  assert.equal(walls.structuredContent.sample_fixture, true);
  assert.match(walls.content[0].text, /^\[FIXTURE — offline sample data, not live Cohorra API\]/);

  const readme = readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  assert.match(readme, /https:\/\/cohorra\.com\/portal\/keys/);
  assert.match(readme, /https:\/\/cohorra\.com\/desk/);
  assert.doesNotMatch(readme, /suite\.cohorra\.com|cohorra\.com\/suite/);
  assert.doesNotMatch(readme, /API key from https:\/\/cohorra\.com\/data(?!\/)/);
  assert.match(readme, /30\/min keyless/);
  assert.match(readme, /60\/min Free key/);
  assert.match(readme, /warming_delayed_preview/);
  assert.match(readme, /From a git clone:/);
  assert.match(readme, /~5:30 AM ET/);
  assert.match(readme, /Live \(10m\)/);
  assert.match(readme, /Live \(30m\)/);
});

test("B1: data_age_s passes through all normalized tools + book walls allowlist, and errors forward covered_coins & preview_coins", async () => {
  // 1. normalizeBookWalls preserves data_age_s (including 0) while still stripping unknown keys.
  const cleanWalls = normalizeBookWalls({
    product: "cohorra_book_walls",
    coin: "BTC",
    state: "ok",
    data_age_s: 86412,
    tier: "free",
    delayed: true,
    delay_hours: 24,
    secret_internal_key: "drop-me",
    walls: [],
  });
  assert.equal(cleanWalls.data_age_s, 86412);
  assert.equal("secret_internal_key" in cleanWalls, false);

  const zeroAgeWalls = normalizeBookWalls({ product: "cohorra_book_walls", coin: "BTC", data_age_s: 0, walls: [] });
  assert.equal(zeroAgeWalls.data_age_s, 0);

  // 2. All 6 normalized tools forward data_age_s from raw API payloads.
  const payloadsByPath = {
    "/v1/data/hl/levels": {
      coin: "BTC",
      state: "ok",
      as_of: "2026-12-01T12:00:00Z",
      data_age_s: 90123,
      tier: "free",
      delayed: true,
      delay_hours: 24,
      bands: [],
      hours: [],
    },
    "/v1/data/hl/positioning": {
      coin: "BTC",
      state: "ok",
      as_of: "2026-12-01T12:00:00Z",
      data_age_s: 90456,
      tier: "free",
      delayed: true,
      delay_hours: 24,
      hours: [],
    },
    "/v1/data/hl/cascade": {
      coin: "BTC",
      horizon_min: 30,
      from_price: 90000,
      data_age_s: 86500,
      moves: [{ move_pct: -1, side: "longs", middle_usd: 1000000, p10_usd: 800000, p90_usd: 1200000, map_usd: 750000 }],
    },
    "/v1/data/hl/funding-forecast": {
      coin: "BTC",
      issued_at: "2026-12-01T12:00:00Z",
      data_age_s: 86600,
      venues: [{ venue: "hyperliquid", interval_h: 1, last_rate: 1.0, horizons: [] }],
    },
    "/v1/data/range": {
      coin: "BTC",
      as_of: "2026-12-01T12:00:00Z",
      data_age_s: 86700,
      by_timeframe: {
        "1h": {
          t0: "2026-12-01T12:00:00Z",
          price: 90000,
          horizons_min: [60],
          bands: { q10: [89000], q25: [89500], q50: [90000], q75: [90500], q90: [91000] },
          parts: [],
        },
      },
    },
    "/v1/data/hl/book-walls": {
      product: "cohorra_book_walls",
      coin: "BTC",
      state: "ok",
      data_age_s: 86800,
      walls: [],
    },
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async (url) => {
      const p = new URL(url).pathname;
      return new Response(JSON.stringify(payloadsByPath[p]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    cacheEnabled: false,
    checkUpdates: false,
  });

  const checks = [
    ["cohorra_hl_levels", { coin: "BTC" }, 90123],
    ["cohorra_hl_positioning", { coin: "BTC" }, 90456],
    ["cohorra_hl_cascade", { coin: "BTC" }, 86500],
    ["cohorra_funding_forecast", { coin: "BTC" }, 86600],
    ["cohorra_range", { coin: "BTC", timeframe: "1h" }, 86700],
    ["cohorra_hl_book_walls", { coin: "BTC" }, 86800],
  ];
  for (const [toolName, args, expectedAge] of checks) {
    const res = await callTool(client, toolName, args);
    assert.equal(res.structuredContent.data_age_s, expectedAge, `${toolName} must preserve data_age_s`);
  }

  // 3. API errors capture and forward covered_coins and preview_coins in tools/call error payload.
  const errClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async (url) => {
      if (url.includes("NOTACOIN")) {
        return new Response(
          JSON.stringify({
            error: "unknown_coin",
            words: "No positioning data for NOTACOIN.",
            covered_coins: ["BTC", "ETH", "SOL"],
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          error: "plan_required",
          required: "builder",
          upgrade_url: "https://cohorra.com/portal/billing",
          preview_coins: ["BTC", "ETH"],
          words: "Free preview covers BTC and ETH only.",
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      );
    },
    cacheEnabled: false,
    checkUpdates: false,
  });

  const notFoundRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 101, method: "tools/call", params: { name: "cohorra_hl_positioning", arguments: { coin: "NOTACOIN" } } },
    errClient,
  );
  assert.equal(notFoundRpc.result.isError, true);
  const notFoundBody = JSON.parse(notFoundRpc.result.content[0].text);
  assert.equal(notFoundBody.error, "not_found");
  assert.equal(notFoundBody.status, 404);
  assert.deepEqual(notFoundBody.covered_coins, ["BTC", "ETH", "SOL"]);
  assert.equal("preview_coins" in notFoundBody, false);

  const forbiddenRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 102, method: "tools/call", params: { name: "cohorra_hl_cascade", arguments: { coin: "SOL" } } },
    errClient,
  );
  assert.equal(forbiddenRpc.result.isError, true);
  const forbiddenBody = JSON.parse(forbiddenRpc.result.content[0].text);
  assert.equal(forbiddenBody.error, "forbidden");
  assert.equal(forbiddenBody.status, 403);
  assert.equal(forbiddenBody.required, "builder");
  assert.equal(forbiddenBody.upgrade_url, "https://cohorra.com/portal/billing");
  assert.deepEqual(forbiddenBody.preview_coins, ["BTC", "ETH"]);
  assert.equal("covered_coins" in forbiddenBody, false);
});

test("B2: HTTP 400 preserves server JSON body.error code instead of overwriting with upstream_error", async () => {
  const cases = [
    { error: "invalid_hours", words: "hours exceeds 24 on free tier" },
    { error: "invalid_coin", words: "bad coin symbol" },
    { error: "as_of_outside_window", words: "as_of outside retained window" },
  ];

  for (const c of cases) {
    const client = new CohorraClient({
      mode: "api",
      apiUrl: "https://edge.cohorra.com",
      fetchImpl: async () =>
        new Response(JSON.stringify(c), { status: 400, headers: { "content-type": "application/json" } }),
      cacheEnabled: false,
      checkUpdates: false,
    });
    const rpc = await handleJsonRpc(
      { jsonrpc: "2.0", id: 200, method: "tools/call", params: { name: "cohorra_hl_levels", arguments: { coin: "BTC", hours: 50 } } },
      client,
    );
    assert.equal(rpc.result.isError, true);
    const body = JSON.parse(rpc.result.content[0].text);
    assert.equal(body.status, 400);
    assert.equal(body.error, c.error);
    assert.equal(body.message, c.words);
  }

  // HTTP 400 without an error string still falls back to upstream_error.
  const bare400Client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => new Response("Bad Request", { status: 400 }),
    cacheEnabled: false,
    checkUpdates: false,
  });
  const bareRpc = await handleJsonRpc(
    { jsonrpc: "2.0", id: 201, method: "tools/call", params: { name: "cohorra_hl_levels", arguments: { coin: "BTC" } } },
    bare400Client,
  );
  const bareBody = JSON.parse(bareRpc.result.content[0].text);
  assert.equal(bareBody.status, 400);
  assert.equal(bareBody.error, "upstream_error");
});

test("B3: cohorra_range supports timeframe='all' with clean multi-timeframe summary, and cascade emits map_usd alongside map_only_usd", async () => {
  const rangeSpec = TOOL_SPECS.find((t) => t.name === "cohorra_range");
  assert.deepEqual(rangeSpec.inputSchema.properties.timeframe.enum, ["5m", "15m", "1h", "4h", "all"]);
  assert.equal(rangeSpec.inputSchema.properties.timeframe.default, "1h");

  const multiTfPayload = {
    product: "cohorra_range",
    coin: "BTC",
    timeframe: "all",
    as_of: "2026-12-01T15:00:00Z",
    anchor_note: "Quantile fans are anchored to bar open.",
    data_age_s: 86400,
    by_timeframe: {
      "4h": {
        t0: "2026-12-01T12:00:00Z",
        price: 90000,
        horizons_min: [240],
        bands: { q10: [88000], q25: [89000], q50: [90000], q75: [91000], q90: [92000] },
        parts: [],
      },
      "5m": {
        t0: "2026-12-01T14:55:00Z",
        price: 90050,
        horizons_min: [5],
        bands: { q10: [89900], q25: [89975], q50: [90050], q75: [90125], q90: [90200] },
        parts: [],
      },
      "15m": {
        t0: "2026-12-01T14:45:00Z",
        price: 90020,
        horizons_min: [15],
        bands: { q10: [89800], q25: [89900], q50: [90020], q75: [90140], q90: [90240] },
        parts: [],
      },
      "1h": {
        t0: "2026-12-01T14:00:00Z",
        price: 90010,
        horizons_min: [60],
        bands: { q10: [89400], q25: [89700], q50: [90010], q75: [90300], q90: [90600] },
        parts: [],
        withheld_horizons_min: [1440],
      },
    },
  };

  let requestedUrl = "";
  const rangeClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async (url) => {
      requestedUrl = url;
      return new Response(JSON.stringify(multiTfPayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    cacheEnabled: false,
    checkUpdates: false,
  });

  const oneRes = await callTool(rangeClient, "cohorra_range", { coin: "BTC", timeframe: "1h", target_price: 90050 });
  assert.equal(oneRes.structuredContent.available, true);
  assert.deepEqual(oneRes.structuredContent.available_timeframes, ["5m", "15m", "1h", "4h"]);

  const allRes = await callTool(rangeClient, "cohorra_range", { coin: "BTC", timeframe: "all", target_price: 90050 });
  assert.equal(requestedUrl, "https://edge.cohorra.com/v1/data/range?coin=BTC&timeframe=all");
  assert.equal(allRes.structuredContent.available, true);
  assert.equal(allRes.structuredContent.timeframe, "all");
  assert.deepEqual(allRes.structuredContent.available_timeframes, ["5m", "15m", "1h", "4h"]);
  assert.deepEqual(Object.keys(allRes.structuredContent.by_timeframe), ["5m", "15m", "1h", "4h"]);
  assert.equal(allRes.structuredContent.by_timeframe["5m"].fan[0].target_odds.p_above, 0.5);
  assert.deepEqual(allRes.structuredContent.by_timeframe["1h"].withheld_horizons_min, [1440]);
  assert.equal(allRes.structuredContent.data_age_s, 86400);
  assert.match(allRes.content[0].text, /Cohorra Range for BTC \(all timeframes: 5m, 15m, 1h, 4h/);
  assert.match(allRes.content[0].text, /\[5m\]/);
  assert.match(allRes.content[0].text, /\[15m\]/);
  assert.match(allRes.content[0].text, /\[1h\]/);
  assert.match(allRes.content[0].text, /\[4h\]/);

  // Cascade emits both map_usd and map_only_usd, plus forward_scorecard alongside forward_record.
  const cascadePayload = {
    coin: "BTC",
    horizon_min: 30,
    from_price: 90000,
    moves: [
      { move_pct: -2, side: "longs", middle_usd: 20000000, p10_usd: 15000000, p90_usd: 25000000, map_usd: 14000000.4 },
      { move_pct: 2, side: "shorts", middle_usd: 18000000, p10_usd: 12000000, p90_usd: 22000000, map_only_usd: 11500000.6 },
    ],
    record: { scored: 30, inside: 24, above: 3, below: 3 },
    forward_scorecard: { status: "ok", skill_pct: 34.2 },
  };
  const cascadeClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () =>
      new Response(JSON.stringify(cascadePayload), { status: 200, headers: { "content-type": "application/json" } }),
    cacheEnabled: false,
    checkUpdates: false,
  });
  const cascadeRes = await callTool(cascadeClient, "cohorra_hl_cascade", { coin: "BTC" });
  assert.equal(cascadeRes.structuredContent.moves[0].map_usd, 14000000);
  assert.equal(cascadeRes.structuredContent.moves[0].map_only_usd, 14000000);
  assert.equal(cascadeRes.structuredContent.moves[1].map_usd, 11500001);
  assert.equal(cascadeRes.structuredContent.moves[1].map_only_usd, 11500001);
  assert.deepEqual(cascadeRes.structuredContent.forward_scorecard, { status: "ok", skill_pct: 34.2 });
  assert.equal(cascadeRes.structuredContent.forward_record.scored, 30);
});

test("B4: cascade description uses '30%+ closer live' (no '+33.3%') and SERVER_INSTRUCTIONS includes 30 req/min keyless caveat", () => {
  const cascadeSpec = TOOL_SPECS.find((t) => t.name === "cohorra_hl_cascade");
  assert.match(cascadeSpec.description, /30%\+ closer live/);
  assert.doesNotMatch(cascadeSpec.description, /\+33\.3%/);
  assert.match(SERVER_INSTRUCTIONS, /30 req\/min/);
  assert.match(SERVER_INSTRUCTIONS, /60 req\/min/);
});

test("normalizeRange preserves server note on empty/withheld timeframes and instructions describe omit-coin Free previews", () => {
  const emptyAll = normalizeRange(
    {
      coin: "xyz:NBIS",
      as_of: "2026-12-08T17:00:00Z",
      available_timeframes: [],
      by_timeframe: {},
      note: "No 5m+ forecast horizons are currently active for this market.",
    },
    { coin: "xyz:NBIS", timeframe: "all" },
  );
  assert.equal(emptyAll.available, false);
  assert.equal(emptyAll.note, "No 5m+ forecast horizons are currently active for this market.");

  const emptySingle = normalizeRange(
    {
      coin: "ETH",
      as_of: "2026-12-08T17:00:00Z",
      available_timeframes: ["5m", "15m", "1h"],
      by_timeframe: { "4h": { price: 2500, horizons_min: [], bands: {}, withdrawn: [{ h_min: 720 }] } },
      note: "No active forecast horizons on timeframe '4h' right now; active timeframes for ETH: 5m, 15m, 1h.",
    },
    { coin: "ETH", timeframe: "4h" },
  );
  assert.equal(emptySingle.note, "No active forecast horizons on timeframe '4h' right now; active timeframes for ETH: 5m, 15m, 1h.");
  assert.match(SERVER_INSTRUCTIONS, /returns the 24h-delayed BTC & ETH preview subset/);
});

test("v0.3.10: compact SERVER_INSTRUCTIONS (<=1850 chars), null map_usd on withheld cascade moves, skill_scope & horizon_min passthrough", () => {
  assert.ok(
    SERVER_INSTRUCTIONS.length <= 1850,
    `SERVER_INSTRUCTIONS too long (${SERVER_INSTRUCTIONS.length} > 1850)`,
  );
  assert.match(SERVER_INSTRUCTIONS, /never xyz:BTC/);
  assert.match(SERVER_INSTRUCTIONS, /omit data_stale/);

  const withheldCascade = normalizeCascade(
    {
      coin: "CASHCAT",
      horizon_min: 30,
      moves: [{ move_pct: -1, side: "longs", middle_usd: null, p10_usd: null, p90_usd: null, map_usd: 0, reason: "not enough recent prices" }],
    },
    { coin: "CASHCAT" },
  );
  assert.equal(withheldCascade.moves[0].map_usd, null);
  assert.equal(withheldCascade.moves[0].map_only_usd, null);
  assert.equal(withheldCascade.moves[0].reason, "not enough recent prices");

  const ff = normalizeFundingForecast(
    {
      coin: "HYPE",
      issued_at: "2026-12-08T18:00:00Z",
      skill_scope: "all_covered_coins",
      venues: [{ venue: "hyperliquid", interval_h: 1, horizons: [{ k: 3, q25: 0.5, q50: 1.0, q75: 1.5, p_flip: 0.1 }] }],
      skill: { "hyperliquid/3": { skill: 0.13, brier_skill: 0.4 } },
    },
    { coin: "HYPE", venue: "hyperliquid" },
  );
  assert.equal(ff.skill_scope, "all_covered_coins");

  const rng = normalizeRange(
    {
      coin: "BTC",
      as_of: "2026-12-08T18:00:00Z",
      by_timeframe: {
        "1h": {
          price: 60000,
          horizons_min: [60],
          bands: { q10: [59000], q25: [59500], q50: [60000], q75: [60500], q90: [61000] },
        },
      },
    },
    { coin: "BTC", timeframe: "1h", targetPrice: 60250 },
  );
  assert.equal(rng.fan[0].target_odds.horizon_min, 60);
});

test("pricing strings in SERVER_INSTRUCTIONS and TOOL_SPECS match ongoing Cohorra Pro and Cohorra Scale plans and 6-venue CEX docs", () => {
  assert.match(SERVER_INSTRUCTIONS, /Cohorra Pro \(\$49\/mo;/);
  assert.match(SERVER_INSTRUCTIONS, /Cohorra Scale \(\$129\/mo;/);
  assert.match(SERVER_INSTRUCTIONS, /Cohorra Desk Pro/);
  assert.doesNotMatch(
    SERVER_INSTRUCTIONS,
    /7-Day|pass_7d|\$19\b|\bBuilder\b|Founding|first 25|first 15|\$79\b|\$199\b|\$790\b|\$1,990\b/i,
  );
  const cexSpec = TOOL_SPECS.find((t) => t.name === "cohorra_cex_context");
  assert.match(cexSpec.description, /6 venues \(Hyperliquid, Binance, Bybit, OKX, Bitfinex & HTX\)/);
  for (const spec of TOOL_SPECS) {
    assert.doesNotMatch(
      spec.description,
      /7-Day|pass_7d|\$19\b|\bBuilder\b|Founding|first 25|first 15|\$79\b|\$199\b|\$790\b|\$1,990\b/i,
      `${spec.name} still references retired pricing or Founding copy`,
    );
  }
});

test("World brief, xray, and hedge tools route GET/POST payloads and validate arguments in API mode", async () => {
  const seen = [];
  const mockFetch = async (url, init) => {
    seen.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    if (url.includes("/v1/data/world/brief")) {
      return new Response(JSON.stringify({ product: "cohorra_world_brief", symbol: "xyz:NVDA", summary_text: "Orderly macro mix" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/v1/data/world/xray")) {
      return new Response(JSON.stringify({ product: "cohorra_world_xray", enb: 2.1, diversification_ratio: 1.3, var95_pct: -1.8, es95_pct: -2.4 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ product: "cohorra_world_hedge", cost_tier: "maker_low", hedge_weights: { BTC: -0.5 }, vol_reduction_pct: 42, estimated_fee_drag_bp: { active_tier: "maker_low", active_bp: 2.1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const client = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    apiKey: "ck_live_test_key_0123456789abcdef0123456789abcdef",
    fetchImpl: mockFetch,
  });

  const brief = await callTool(client, "cohorra_world_brief", { coin: "xyz:nvda" });
  assert.equal(brief.structuredContent.symbol, "xyz:NVDA");
  assert.equal(seen[0].method, "GET");
  assert.equal(seen[0].url, "https://edge.cohorra.com/v1/data/world/brief?coin=xyz%3ANVDA");

  const xray = await callTool(client, "cohorra_world_xray", {
    portfolio: { BTC: 0.6, ETH: 0.4 },
    top_diversifiers: 4,
  });
  assert.equal(xray.structuredContent.enb, 2.1);
  assert.match(xray.content[0].text, /ENB 2\.10, DR 1\.30, 2h VaR95 -1\.8%, ES95 -2\.4%/);
  assert.equal(seen[1].method, "POST");
  assert.equal(seen[1].url, "https://edge.cohorra.com/v1/data/world/xray");
  assert.deepEqual(seen[1].body, { portfolio: { BTC: 0.6, ETH: 0.4 }, top_diversifiers: 4 });

  const hedge = await callTool(client, "cohorra_world_hedge", {
    portfolio: { SOL: 1.0 },
    hedge_instruments: ["btc", "xyz:sp500"],
    prev_hedge_weights: { BTC: -0.3 },
    ema_w: 0.25,
    cost_tier: "maker_low",
    max_gross_hedge: 1.5,
  });
  assert.equal(hedge.structuredContent.vol_reduction_pct, 42);
  assert.match(hedge.content[0].text, /Core 2h Hedge \(maker_low\): BTC -0\.5 \| vol reduction 42%, est cost 2\.1 bp/);
  assert.equal(seen[2].method, "POST");
  assert.equal(seen[2].url, "https://edge.cohorra.com/v1/data/world/hedge");
  assert.deepEqual(seen[2].body, {
    portfolio: { SOL: 1.0 },
    hedge_instruments: ["BTC", "xyz:SP500"],
    prev_hedge_weights: { BTC: -0.3 },
    ema_w: 0.25,
    cost_tier: "maker_low",
    max_gross_hedge: 1.5,
  });

  await assert.rejects(() => callTool(client, "cohorra_world_xray", { portfolio: ["BTC"] }), /portfolio must be an object/);
  await assert.rejects(() => callTool(client, "cohorra_world_xray", { portfolio: { BTC: 1 }, top_diversifiers: "3" }), /top_diversifiers/);
  await assert.rejects(() => callTool(client, "cohorra_world_xray", { portfolio: { BTC: 1 }, top_diversifiers: 11 }), /top_diversifiers/);
  await assert.rejects(() => callTool(client, "cohorra_world_hedge", { portfolio: { BTC: 1 }, ema_w: 1 }), /ema_w/);
  await assert.rejects(() => callTool(client, "cohorra_world_hedge", { portfolio: { BTC: 1 }, ema_w: "0.5" }), /ema_w/);
  await assert.rejects(() => callTool(client, "cohorra_world_hedge", { portfolio: { BTC: 1 }, cost_tier: "bogus" }), /cost_tier/);
  await assert.rejects(() => callTool(client, "cohorra_world_hedge", { portfolio: { BTC: 1 }, max_gross_hedge: 0 }), /max_gross_hedge/);
});

test("v0.3.12 normalizeCoin fixes lowercase k-coins, preserves HL 1000x/camelCase k-tokens, and strips -PERP", () => {
  // Normal K-initial coins must uppercase cleanly (not kAS, kAVA, etc.).
  assert.equal(normalizeCoin("kas"), "KAS");
  assert.equal(normalizeCoin("kava"), "KAVA");
  assert.equal(normalizeCoin("kaito"), "KAITO");
  assert.equal(normalizeCoin("kmno"), "KMNO");
  assert.equal(normalizeCoin("ksm"), "KSM");
  assert.equal(normalizeCoin("Kava"), "KAVA");

  // Known HL 1000x k-prefixed tokens preserve lowercase k regardless of input case.
  for (const [inp, expected] of [
    ["kpepe", "kPEPE"],
    ["KPEPE", "kPEPE"],
    ["kPEPE", "kPEPE"],
    ["kshib", "kSHIB"],
    ["kbonk", "kBONK"],
    ["kfloki", "kFLOKI"],
    ["klunc", "kLUNC"],
    ["kneiro", "kNEIRO"],
    ["kdogs", "kDOGS"],
    ["kFOO", "kFOO"],
  ]) {
    assert.equal(normalizeCoin(inp), expected, `normalizeCoin(${inp})`);
  }

  // Trailing -PERP suffix stripped cleanly before normalization.
  assert.equal(normalizeCoin("BTC-PERP"), "BTC");
  assert.equal(normalizeCoin("btc-perp"), "BTC");
  assert.equal(normalizeCoin("xyz:nvda-perp"), "xyz:NVDA");
  assert.equal(normalizeCoin("kpepe-perp"), "kPEPE");
  assert.equal(normalizeCoin("kas-perp"), "KAS");
  assert.throws(() => normalizeCoin("-PERP"), /valid perpetual symbol/);
  assert.throws(() => normalizeCoin("BTC-PERP-PERP"), /valid perpetual symbol/);
});

test("v0.3.12 client hardening: redirect:error, trimmed whitespace apiKey, 8MB response cap, and fixture path confinement", async () => {
  // 1. Whitespace-only apiKey behaves as keyless (no Bearer header); padded key is trimmed.
  const seenAuth = [];
  const seenRedirects = [];
  const mockFetch = async (_url, init) => {
    seenAuth.push(init.headers.authorization);
    seenRedirects.push(init.redirect);
    return new Response(JSON.stringify({ product: "cohorra_scorecard", status: "ok", models: {} }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const wsClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    apiKey: "   \t  ",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    checkUpdates: false,
  });
  assert.equal(wsClient.apiKey, "");
  await wsClient.fetchScorecard();
  assert.equal(seenAuth[0], undefined);
  assert.equal(seenRedirects[0], "error");

  const paddedClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    apiKey: "  ck_live_unit_test_0123456789abcdef0123456789abcdef  ",
    fetchImpl: mockFetch,
    cacheEnabled: false,
    checkUpdates: false,
  });
  assert.equal(paddedClient.apiKey, "ck_live_unit_test_0123456789abcdef0123456789abcdef");
  await paddedClient.fetchScorecard();
  assert.equal(seenAuth[1], "Bearer ck_live_unit_test_0123456789abcdef0123456789abcdef");

  // 2. Response byte cap rejects oversized Content-Length and oversized streaming bodies (> 8 MB default & custom cap).
  const hugeHeaderClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () =>
      new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(9 * 1024 * 1024) },
      }),
    cacheEnabled: false,
    checkUpdates: false,
  });
  await assert.rejects(
    () => hugeHeaderClient.fetchScorecard(),
    (err) => err instanceof CohorraApiError && err.status === 502 && err.code === "response_too_large",
  );

  // Streaming >8 MB without Content-Length header is cut off cleanly.
  const streamClient = new CohorraClient({
    mode: "api",
    apiUrl: "https://edge.cohorra.com",
    fetchImpl: async () => {
      const chunk = new Uint8Array(1024 * 1024); // 1 MiB
      let sent = 0;
      const body = new ReadableStream({
        pull(controller) {
          if (sent >= 9) {
            controller.close();
            return;
          }
          sent += 1;
          controller.enqueue(chunk);
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    },
    cacheEnabled: false,
    checkUpdates: false,
  });
  await assert.rejects(
    () => streamClient.fetchScorecard(),
    (err) => err instanceof CohorraApiError && err.status === 502 && err.code === "response_too_large",
  );

  // 3. Fixture path confinement rejects traversal attempts in _readFixture and _readCoinFixture.
  const fxClient = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });
  for (const badPath of ["../package.json", "../../etc/passwd", "/etc/passwd", ".", ""]) {
    await assert.rejects(
      () => fxClient._readFixture(badPath),
      (err) => err instanceof CohorraApiError && err.status === 400 && err.code === "invalid_fixture_path",
    );
  }
  for (const badCoin of ["../package", "a/../../package", "..", ""]) {
    await assert.rejects(
      () => fxClient._readCoinFixture("hl_levels", badCoin),
      (err) => err instanceof CohorraApiError && err.status === 400 && err.code === "invalid_fixture_path",
    );
  }
});

test("v0.3.12 portfolio validation runs before fixture/live dispatch and World brief/xray fixtures match live Edge shape", async () => {
  const fxClient = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });

  // Empty portfolio, non-finite weights, >32 entries, >1e6 magnitude, zero gross exposure all rejected in fixtures mode!
  const tooMany = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`COIN${i}`, 0.01]));
  for (const [toolName, baseArgs] of [
    ["cohorra_world_xray", {}],
    ["cohorra_world_hedge", {}],
    ["cohorra_world_what_if", { shock_asset: "BTC", shock_pct: -5 }],
  ]) {
    for (const badPort of [
      {},
      { BAD: "nan" },
      { BTC: Number.NaN },
      { BTC: Number.POSITIVE_INFINITY },
      { BTC: 0 },
      { BTC: 2e6 },
      tooMany,
      JSON.parse('{"__proto__": 1}'),
    ]) {
      await assert.rejects(
        () => callTool(fxClient, toolName, { ...baseArgs, portfolio: badPort }),
        (err) => err instanceof InvalidArgumentsError,
        `${toolName} must reject invalid portfolio ${JSON.stringify(badPort)}`,
      );
    }
  }

  // prev_hedge_weights validates weights & entry count too (allows empty {}).
  const okEmptyPrev = await callTool(fxClient, "cohorra_world_hedge", {
    portfolio: { SOL: 0.6, "xyz:NVDA": 0.4 },
    prev_hedge_weights: {},
  });
  assert.equal(okEmptyPrev.structuredContent.product, "cohorra_world_hedge");
  await assert.rejects(
    () => callTool(fxClient, "cohorra_world_hedge", { portfolio: { SOL: 1 }, prev_hedge_weights: { BTC: "nan" } }),
    (err) => err instanceof InvalidArgumentsError,
  );

  // World brief fixture aligns with live Edge RiskBriefResult shape.
  const brief = (await callTool(fxClient, "cohorra_world_brief", { coin: "BTC" })).structuredContent;
  assert.equal(typeof brief.risk_drivers.shares.scheduled_catalyst, "number");
  assert.equal(Array.isArray(brief.risk_drivers.attribution), true);
  assert.equal(brief.risk_drivers.attribution.length, 4);
  assert.equal(brief.conviction.radar_state, "unavailable");
  assert.equal(brief.conviction.conviction_score, null);
  assert.equal(brief.stress_twins.top_twins[0].episode_id, "calm_range");
  assert.equal(typeof brief.stress_twins.top_twins[0].match_pct, "number");
  assert.equal(brief.stress_twins.top_twins.length, 3);
  assert.equal(brief.facts_packet.horizon_label, "2h");
  assert.equal(brief.facts_packet.top_twin_label, "Calm range session");

  // World xray fixture aligns with live Edge DiversificationXrayResult shape.
  const xray = (await callTool(fxClient, "cohorra_world_xray", { portfolio: { BTC: 0.5, ETH: 0.3, "xyz:NVDA": 0.2 } }))
    .structuredContent;
  assert.ok(xray.var95_pct > 0 && xray.es95_pct > 0);
  assert.equal(typeof xray.positions[0].marginal_es95_pct, "number");
  assert.equal(typeof xray.positions[0].component_es95_share, "number");
  assert.equal(typeof xray.positions[0].group, "string");
  assert.equal(typeof xray.top_diversifiers[0].es95_delta_5pct_realloc_pct, "number");
  assert.equal(typeof xray.top_diversifiers[0].corr_to_portfolio, "number");
  assert.equal(xray.top_diversifiers[0].symbol, "GOLD");
});

test("v0.3.12 CLI --api-key emits stderr deprecation warning and README/workflow hardening checks pass", async () => {
  // Spawn CLI with --api-key in fixtures mode and verify stderr warning without leaking key.
  const testKey = "ck_live_unit_test_0123456789abcdef0123456789abcdef";
  const child = spawn(process.execPath, [BIN_PATH, "--fixtures", FIXTURES_DIR, "--api-key", testKey], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stderrText = await new Promise((resolve, reject) => {
    let err = "";
    child.stderr.on("data", (c) => {
      err += c.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", () => resolve(err));
    child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
  });
  assert.match(stderrText, /--api-key.*deprecated/i);
  assert.ok(!stderrText.includes(testKey), "stderr deprecation warning must never echo raw API key");

  // README checks: no --key <ck_live_, contact@cohorra.com (not sales@), 503 delayed_preview_unavailable, unified nightly cadence.
  const readme = readFileSync(path.join(PKG_ROOT, "README.md"), "utf8");
  assert.doesNotMatch(readme, /--key\s+<ck_live_/);
  assert.doesNotMatch(readme, /sales@cohorra\.com/);
  assert.match(readme, /contact@cohorra\.com/);
  assert.match(readme, /503 delayed_preview_unavailable/);
  assert.match(readme, /state: warming_delayed_preview/);
  assert.doesNotMatch(readme, /morning \+ midday/i);

  // Workflow pins actions/checkout by 40-char SHA and includes retry loop around mcp-publisher publish.
  const wf = readFileSync(path.join(PKG_ROOT, ".github", "workflows", "publish-mcp-registry.yml"), "utf8");
  assert.match(wf, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(wf, /for attempt in 1 2 3(?: 4 5)?;/);
  assert.match(wf, /mcp-publisher.*publish/);
});
