import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CohorraClient,
  InvalidArgumentsError,
  callTool,
  normalizeAsOf,
  parseCliQueryArgs,
  resolveToolName,
  runCliQuery,
} from "../src/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const BIN_PATH = path.join(PKG_ROOT, "bin", "cohorra-mcp.js");

function captureOut() {
  let buf = "";
  return {
    write(chunk) {
      buf += String(chunk);
    },
    text() {
      return buf;
    },
  };
}

function runBin(args, env = {}) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [BIN_PATH, ...args], { env: { ...process.env, ...env } }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") return reject(err);
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

test("normalizeAsOf rejects 10-digit Unix seconds with clear hint and rejects impossible calendar rollover dates", () => {
  // 10-digit Unix seconds rejected cleanly with ms hint
  assert.throws(
    () => normalizeAsOf("1766000000"),
    (err) => err instanceof InvalidArgumentsError && /Unix seconds \(10 digits\)/.test(err.message) && /1766000000000/.test(err.message),
  );
  assert.throws(
    () => normalizeAsOf(1766000000),
    (err) => err instanceof InvalidArgumentsError && /Unix seconds \(10 digits\)/.test(err.message),
  );

  // Impossible calendar date (Feb 31) rejected instead of rolling to March 3
  assert.throws(() => normalizeAsOf("2026-02-31T12:00:00Z"), InvalidArgumentsError);
  assert.throws(() => normalizeAsOf("2026-04-31T00:00:00Z"), InvalidArgumentsError);

  // 13-digit Unix ms and valid ISO-8601 UTC pass cleanly
  assert.equal(normalizeAsOf("1766000000000"), "1766000000000");
  assert.equal(normalizeAsOf(1766000000000), "1766000000000");
  assert.equal(normalizeAsOf("2026-12-20T12:00:00Z"), "2026-12-20T12:00:00Z");
});

test("cohorra_hl_levels and cohorra_hl_positioning summaries display data age and daily-batch cadence", async () => {
  const fakeClient = {
    mode: "api",
    async fetchLevels() {
      return {
        product: "cohorra_hl_levels",
        coin: "BTC",
        tier: "builder",
        delayed: false,
        delay_hours: 0,
        data_age_s: 50400,
        data_age_hours: 14.0,
        data_stale: false,
        stale_after_s: 108000,
        refresh_cadence: "daily_batch",
        cadence: "hourly point-in-time snapshots",
        state: "ok",
        as_of: "2026-12-20T08:58:21.000Z",
        as_of_ms: 1797757101000,
        bands: [{ band: "0-0.5", lo_pct: 0, hi_pct: 0.5 }],
        ladder: { mark_px: 88000, rows: [{ side: "long", band: "0-0.5", price: 87800, notional_usd: 1500000, wallets: 20 }] },
        hours: [{ hour_ms: 1797753600000, ts_ms: 1797757101000, mark_px: 88000, long: [1500000], short: [1200000] }],
      };
    },
    async fetchPositioning() {
      return {
        product: "cohorra_hl_positioning",
        coin: "BTC",
        tier: "builder",
        delayed: false,
        delay_hours: 0,
        data_age_s: 50400,
        data_age_hours: 14.0,
        data_stale: false,
        stale_after_s: 108000,
        refresh_cadence: "daily_batch",
        state: "ok",
        as_of: "2026-12-20T08:58:21.000Z",
        as_of_ms: 1797757101000,
        hours: [
          {
            hour_ms: 1797753600000,
            ts_ms: 1797757101000,
            mark_px: 88000,
            long: { all: { wallets: 500, notional_usd: 100_000_000, share_within_5pct: 0.05 } },
            short: { all: { wallets: 400, notional_usd: 90_000_000, share_within_5pct: 0.04 } },
          },
        ],
      };
    },
  };

  const lv = await callTool(fakeClient, "cohorra_hl_levels", { coin: "BTC" });
  assert.equal(lv.structuredContent.data_age_hours, 14.0);
  assert.equal(lv.structuredContent.stale_after_s, 108000);
  assert.equal(lv.structuredContent.refresh_cadence, "daily_batch");
  assert.match(lv.content[0].text, /14h old · daily batch/);

  const pos = await callTool(fakeClient, "cohorra_hl_positioning", { coin: "BTC" });
  assert.equal(pos.structuredContent.data_age_hours, 14.0);
  assert.equal(pos.structuredContent.refresh_cadence, "daily_batch");
  assert.match(pos.content[0].text, /14h old · daily batch/);
});

test("CLI query runner resolves aliases, parses flags/negative numbers/JSON, and formats summary & --json", async () => {
  assert.equal(resolveToolName("levels"), "cohorra_hl_levels");
  assert.equal(resolveToolName("cohorra_hl_levels"), "cohorra_hl_levels");
  assert.equal(resolveToolName("what-if"), "cohorra_world_what_if");
  assert.equal(resolveToolName("scorecard"), "cohorra_scorecard");
  assert.equal(resolveToolName("nonexistent"), null);

  // Negative number (--shock-pct -5) & JSON object (--portfolio) & comma array (--hedge-instruments)
  const parsedWhatIf = parseCliQueryArgs(["what-if", "--shock-asset", "BTC", "--shock-pct", "-5", "--coin", "ETH", "--json"], {});
  assert.equal(parsedWhatIf.toolName, "cohorra_world_what_if");
  assert.deepEqual(parsedWhatIf.toolArgs, { shock_asset: "BTC", shock_pct: -5, coin: "ETH" });
  assert.equal(parsedWhatIf.outputOpts.json, true);

  const parsedHedge = parseCliQueryArgs(
    ["hedge", "--portfolio", '{"BTC":0.6,"ETH":0.4}', "--hedge-instruments", "BTC,xyz:SP500", "--ema-w", "0.5"],
    {},
  );
  assert.deepEqual(parsedHedge.toolArgs, {
    portfolio: { BTC: 0.6, ETH: 0.4 },
    hedge_instruments: ["BTC", "xyz:SP500"],
    ema_w: 0.5,
  });

  // `tools` subcommand lists all 20 tools
  const outTools = captureOut();
  const rTools = await runCliQuery(["tools"], { stdout: outTools, stderr: captureOut() });
  assert.equal(rTools.exitCode, 0);
  assert.match(outTools.text(), /Available CLI data queries \(20 tools\)/);
  assert.match(outTools.text(), /cohorra_hl_levels/);

  // Tool-specific --help
  const outHelp = captureOut();
  const rHelp = await runCliQuery(["levels", "--help"], { stdout: outHelp, stderr: captureOut() });
  assert.equal(rHelp.exitCode, 0);
  assert.match(outHelp.text(), /--hours/);
  assert.match(outHelp.text(), /--as-of/);

  // Direct query in fixtures mode (human summary + --json)
  const fixturesDir = path.join(PKG_ROOT, "fixtures");
  const outSummary = captureOut();
  const rSummary = await runCliQuery(["levels", "BTC", "--hours", "2", "--fixtures", fixturesDir], {
    stdout: outSummary,
    stderr: captureOut(),
  });
  assert.equal(rSummary.exitCode, 0);
  assert.match(outSummary.text(), /Hyperliquid liquidation levels for BTC/);

  const outJson = captureOut();
  const rJson = await runCliQuery(["query", "range", "BTC", "--timeframe", "1h", "--fixtures", fixturesDir, "--json"], {
    stdout: outJson,
    stderr: captureOut(),
  });
  assert.equal(rJson.exitCode, 0);
  const parsedRange = JSON.parse(outJson.text());
  assert.equal(parsedRange.product, "cohorra_range");
  assert.equal(parsedRange.coin, "BTC");

  // 10-digit Unix seconds fails cleanly with exitCode 2
  const errSec = captureOut();
  const rSec = await runCliQuery(["levels", "BTC", "--as-of", "1766000000", "--fixtures", fixturesDir], {
    stdout: captureOut(),
    stderr: errSec,
  });
  assert.equal(rSec.exitCode, 2);
  assert.match(errSec.text(), /Unix seconds \(10 digits\)/);

  // Unknown option fails with exitCode 2
  const errOpt = captureOut();
  const rOpt = await runCliQuery(["levels", "BTC", "--bogus", "1"], { stdout: captureOut(), stderr: errOpt });
  assert.equal(rOpt.exitCode, 2);
  assert.match(errOpt.text(), /Unknown option '--bogus'/);
});

test("CLI subprocess supports `cohorra-mcp levels BTC --fixtures --json` and `cohorra-mcp tools`", async () => {
  const rTools = await runBin(["tools"]);
  assert.equal(rTools.code, 0);
  assert.match(rTools.stdout, /cohorra_scorecard/);

  const rLevels = await runBin(["levels", "BTC", "--hours", "1", "--fixtures", "--json"]);
  assert.equal(rLevels.code, 0);
  const parsed = JSON.parse(rLevels.stdout);
  assert.equal(parsed.product, "cohorra_hl_levels");
  assert.equal(parsed.coin, "BTC");
  assert.equal(parsed.hours_returned, 1);

  const rBadSec = await runBin(["levels", "BTC", "--as-of", "1766000000", "--fixtures"]);
  assert.equal(rBadSec.code, 2);
  assert.match(rBadSec.stderr, /Unix seconds \(10 digits\)/);
});
