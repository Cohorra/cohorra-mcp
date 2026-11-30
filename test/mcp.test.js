import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CohorraClient,
  PROMPT_SPECS,
  SERVER_INSTRUCTIONS,
  TOOL_SPECS,
  callTool,
  handleJsonRpc,
  normalizeCascade,
  normalizeCoin,
  priceChanceFromQuantiles,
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

test("all 9 tools execute cleanly in fixtures mode", async () => {
  const client = new CohorraClient({ mode: "fixtures", fixturesDir: FIXTURES_DIR });

  const scorecard = await callTool(client, "cohorra_scorecard", {});
  assert.equal(scorecard.structuredContent.status, "ok");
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

  const funding = await callTool(client, "cohorra_funding_forecast", { coin: "BTC" });
  assert.equal(funding.structuredContent.available, true);
  assert.deepEqual(
    funding.structuredContent.horizons.map((h) => h.k_settlements),
    [3, 8],
  );
  assert.equal(funding.structuredContent.horizons[0].q50_apr_pct, 10.26);

  const pos = await callTool(client, "cohorra_hl_positioning", { coin: "BTC", hours: 2 });
  assert.equal(pos.structuredContent.crowding.long_wallets, 24203);
  assert.equal(pos.structuredContent.hours_returned, 2);

  const walls = await callTool(client, "cohorra_hl_book_walls", { coin: "BTC" });
  assert.equal(walls.structuredContent.product, "cohorra_book_walls");
  assert.equal(walls.structuredContent.walls.length, 1);

  const cost = await callTool(client, "cohorra_hl_order_cost", { coin: "BTC" });
  assert.equal(cost.structuredContent.product, "cohorra_order_cost");
  assert.equal(cost.structuredContent.verification.coverage_80_pct, 79.1);

  const groups = await callTool(client, "cohorra_hl_wallet_groups", { coin: "BTC" });
  assert.equal(groups.structuredContent.status, "experimental");
  assert.equal(groups.structuredContent.min_wallet_count, 5);

  const dex = await callTool(client, "cohorra_dex_funding", { coin: "BTC" });
  assert.equal(dex.structuredContent.product, "cohorra_dex_funding");
  assert.equal(dex.structuredContent.venues.length, 6);

  const cex = await callTool(client, "cohorra_cex_context", { coin: "BTC" });
  assert.equal(cex.structuredContent.product, "cohorra_cex_context");
  assert.equal(cex.structuredContent.open_interest.hl_share_pct, 15.15);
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
  assert.match(errBody.hint, /suite\.cohorra\.com\/data\/keys/);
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

test("stdio subprocess handles initialize instructions, tools/list, and all 9 tools/call requests", async () => {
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

  assert.equal(responses.length, 13);
  assert.equal(responses[0].result.serverInfo.name, "cohorra-mcp");
  assert.equal(responses[0].result.instructions, SERVER_INSTRUCTIONS);
  assert.equal(responses[1].result.tools.length, TOOL_SPECS.length);
  assert.equal(TOOL_SPECS.length, 11);
  for (let i = 2; i < responses.length; i++) {
    assert.equal(responses[i].error, undefined);
    assert.equal(responses[i].result.isError, undefined);
    assert.ok(responses[i].result.structuredContent);
  }
});

test("all 9 tools expose readOnly/idempotent annotations, lean hours=1 defaults, compact JSON, and 3 built-in MCP prompts", async () => {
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

  const list = await handleJsonRpc({ jsonrpc: "2.0", id: 2, method: "prompts/list" }, client);
  assert.equal(list.result.prompts.length, 4);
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

  const execCheck = await handleJsonRpc(
    { jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "hl_execution_check", arguments: { coin: "eth", side: "buy" } } },
    client,
  );
  assert.match(execCheck.result.messages[0].content.text, /side="buy"/);

  const bad = await handleJsonRpc(
    { jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "does_not_exist" } },
    client,
  );
  assert.equal(bad.error.code, -32602);
});
