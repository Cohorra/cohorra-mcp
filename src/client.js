// HTTP and fixture backends for @cohorra/mcp.
// Talks strictly to the Cohorra public Data API (/v1/data/*) or a local fixtures directory.
// Keyless mode works out of the box for cohorra_scorecard and 24h-delayed levels/positioning.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { PACKAGE_VERSION, UpdateNotifier } from "./update.js";

export class CohorraApiError extends Error {
  constructor(
    message,
    {
      status = null,
      code = "api_error",
      retryAfterS = null,
      state = null,
      required = null,
      upgradeUrl = null,
      coveredCoins = null,
      coveredCoinsCount = null,
      coveredCoinsTruncated = false,
      previewCoins = null,
    } = {},
  ) {
    super(message);
    this.name = "CohorraApiError";
    this.status = status;
    this.code = code;
    this.retryAfterS = retryAfterS;
    if (state) this.state = state;
    if (required) this.required = required;
    if (upgradeUrl) this.upgradeUrl = upgradeUrl;
    if (Array.isArray(coveredCoins)) this.coveredCoins = coveredCoins;
    if (typeof coveredCoinsCount === "number" && Number.isFinite(coveredCoinsCount)) this.coveredCoinsCount = coveredCoinsCount;
    if (coveredCoinsTruncated === true) this.coveredCoinsTruncated = true;
    if (Array.isArray(previewCoins)) this.previewCoins = previewCoins;
  }
}

export const DEFAULT_API_ORIGIN = "https://edge.cohorra.com";
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isCustomUrlAllowed(env = process.env) {
  const raw = env?.COHORRA_ALLOW_CUSTOM_URL;
  if (raw === undefined || raw === null) return false;
  const normalized = String(raw).trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function validateApiUrl(raw, { allowCustomUrl = false } = {}) {
  const rawStr = String(raw ?? "");
  if (CONTROL_CHAR_RE.test(rawStr)) {
    throw new Error("Cohorra API URL must not contain control characters");
  }
  const trimmed = rawStr.trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Cohorra API URL must be a valid https:// URL (or http:// on loopback)");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Cohorra API URL must not contain embedded credentials");
  }
  if (parsed.search || parsed.hash || trimmed.includes("?") || trimmed.includes("#")) {
    throw new Error("Cohorra API URL must not contain query parameters or fragments");
  }
  const proto = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);
  if (proto !== "https:" && !(proto === "http:" && isLoopback)) {
    throw new Error(
      `Insecure Cohorra API URL (${trimmed}): remote endpoints must use https:// (plain http:// is allowed only for localhost, 127.0.0.1, or [::1])`,
    );
  }
  const isTrustedOrigin = parsed.origin === DEFAULT_API_ORIGIN || isLoopback;
  if (!isTrustedOrigin && !allowCustomUrl) {
    throw new Error(
      `Untrusted Cohorra API URL (${trimmed}): only ${DEFAULT_API_ORIGIN} and loopback hosts are allowed by default (pass --allow-custom-url or set COHORRA_ALLOW_CUSTOM_URL=1 to opt in)`,
    );
  }
  return trimmed;
}

export async function readResponseTextCapped(res, maxBytes = MAX_RESPONSE_BYTES) {
  const contentLength = res?.headers?.get?.("content-length");
  if (contentLength && /^\d+$/.test(contentLength.trim())) {
    const declared = Number(contentLength.trim());
    if (declared > maxBytes) {
      try {
        await res.body?.cancel?.();
      } catch {
        // ignore body cancel error
      }
      throw new CohorraApiError(`Upstream response from Cohorra API exceeded maximum size of ${maxBytes} bytes`, {
        status: 502,
        code: "response_too_large",
      });
    }
  }
  if (res?.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const buf = value instanceof Uint8Array ? value : Buffer.from(value);
        totalBytes += buf.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel error
          }
          throw new CohorraApiError(`Upstream response from Cohorra API exceeded maximum size of ${maxBytes} bytes`, {
            status: 502,
            code: "response_too_large",
          });
        }
        chunks.push(buf);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // ignore releaseLock error
      }
    }
    return totalBytes === 0 ? "" : Buffer.concat(chunks, totalBytes).toString("utf8");
  }
  if (typeof res?.text === "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new CohorraApiError(`Upstream response from Cohorra API exceeded maximum size of ${maxBytes} bytes`, {
        status: 502,
        code: "response_too_large",
      });
    }
    return text;
  }
  return "";
}

export class CohorraClient {
  constructor({
    mode = "api",
    apiUrl = "https://edge.cohorra.com",
    apiKey = "",
    allowCustomUrl = undefined,
    fixturesDir = "",
    timeoutMs = 15000,
    maxResponseBytes = MAX_RESPONSE_BYTES,
    fetchImpl = globalThis.fetch,
    cacheEnabled = true,
    maxCacheEntries = 200,
    nowImpl = () => Date.now(),
    currentVersion = PACKAGE_VERSION,
    checkUpdates = true,
    updateFetchImpl = undefined,
    updateCheckTimeoutMs = 2500,
    npmLatestUrl = undefined,
    stderr = process.stderr,
    env = process.env,
  } = {}) {
    this.mode = mode;
    const resolvedAllowCustomUrl = allowCustomUrl === undefined ? isCustomUrlAllowed(env) : Boolean(allowCustomUrl);
    this.apiUrl =
      mode === "fixtures"
        ? String(apiUrl ?? "").replace(/\/+$/, "")
        : validateApiUrl(apiUrl, { allowCustomUrl: resolvedAllowCustomUrl });
    this.apiKey = String(apiKey ?? "").trim();
    this.allowCustomUrl = resolvedAllowCustomUrl;
    this.fixturesDir = fixturesDir;
    this.timeoutMs = timeoutMs;
    this.maxResponseBytes = maxResponseBytes;
    this.fetch = fetchImpl;
    this.cacheEnabled = cacheEnabled;
    this.maxCacheEntries = maxCacheEntries;
    this.now = nowImpl;
    this.currentVersion = currentVersion;
    this.checkUpdates = checkUpdates;
    this._cache = new Map();
    this._inflight = new Map();
    this.updateNotifier = new UpdateNotifier({
      currentVersion,
      fetchImpl: updateFetchImpl ?? fetchImpl,
      timeoutMs: updateCheckTimeoutMs,
      ...(npmLatestUrl ? { npmLatestUrl } : {}),
      stderr,
      env,
    });
  }

  startBackgroundUpdateCheck() {
    if (this.mode !== "api" || !this.checkUpdates) {
      return Promise.resolve(null);
    }
    return this.updateNotifier.checkNpmInBackground();
  }

  abortBackgroundUpdateCheck() {
    this.updateNotifier.abort();
  }

  consumeUpdateNotice() {
    return this.updateNotifier.consumeToolFooter();
  }

  async _getJson(url, headers = {}, ttlMs = 0) {
    const useCache = this.cacheEnabled && ttlMs > 0;
    const cacheKey = useCache ? `${url}|${headers.authorization ? "auth" : "anon"}` : "";

    if (useCache) {
      const hit = this._cache.get(cacheKey);
      if (hit && hit.expiresAt > this.now()) {
        return structuredClone(hit.value);
      }
      if (hit) this._cache.delete(cacheKey);

      const pending = this._inflight.get(cacheKey);
      if (pending) {
        return structuredClone(await pending);
      }
    }

    const fetchPromise = this._fetchJsonUncached(url, headers);
    if (useCache) {
      this._inflight.set(cacheKey, fetchPromise);
    }

    try {
      const body = await fetchPromise;
      if (useCache) {
        if (this._cache.size >= this.maxCacheEntries) {
          const oldest = this._cache.keys().next().value;
          if (oldest !== undefined) this._cache.delete(oldest);
        }
        this._cache.set(cacheKey, { expiresAt: this.now() + ttlMs, value: structuredClone(body) });
      }
      return body;
    } finally {
      if (useCache) {
        this._inflight.delete(cacheKey);
      }
    }
  }

  async _fetchJsonUncached(url, headers = {}, { method = "GET", bodyPayload = undefined } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res;
    let text;
    try {
      const reqHeaders = {
        accept: "application/json",
        "user-agent": `cohorra-mcp/${this.currentVersion}`,
        ...headers,
      };
      const init = {
        method,
        headers: reqHeaders,
        signal: controller.signal,
        redirect: "error",
      };
      if (bodyPayload !== undefined) {
        reqHeaders["content-type"] = "application/json";
        init.body = JSON.stringify(bodyPayload);
      }
      res = await this.fetch(url, init);
      text = await readResponseTextCapped(res, this.maxResponseBytes);
    } catch (err) {
      if (err instanceof CohorraApiError) throw err;
      const isAbort = err?.name === "AbortError" || controller.signal.aborted;
      const msg = isAbort ? `Request timed out after ${this.timeoutMs}ms` : err?.message ?? String(err);
      throw new CohorraApiError(`Network error reaching Cohorra API: ${msg}`, { code: "network_error" });
    } finally {
      clearTimeout(timer);
    }

    const latestHeader = res.headers?.get?.("x-cohorra-mcp-latest");
    if (latestHeader) {
      this.updateNotifier.recordLatest(latestHeader);
    }

    let body = null;
    if (res.ok) {
      if (!text || !text.trim()) {
        throw new CohorraApiError(
          `Invalid upstream response from Cohorra API: empty response body on HTTP ${res.status} (expected JSON)`,
          { status: 502, code: "invalid_response" },
        );
      }
      try {
        body = JSON.parse(text);
      } catch {
        throw new CohorraApiError(
          `Invalid upstream response from Cohorra API: non-JSON response body on HTTP ${res.status}`,
          { status: 502, code: "invalid_response" },
        );
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new CohorraApiError(
          `Invalid upstream response from Cohorra API: expected JSON object on HTTP ${res.status}`,
          { status: 502, code: "invalid_response" },
        );
      }
    } else if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { raw: text.slice(0, 200) };
      }
    }

    if (!res.ok) {
      const retryHeader = res.headers?.get?.("retry-after");
      const retryAfterS = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : null;
      const detail = body?.words ?? body?.error ?? body?.detail ?? `HTTP ${res.status}`;
      const bodyError = typeof body?.error === "string" && body.error.trim() ? body.error.trim() : null;
      const code =
        res.status === 400 && bodyError
          ? bodyError
          : res.status === 401
            ? "unauthorized"
            : res.status === 403
              ? "forbidden"
              : res.status === 404
                ? "not_found"
                : res.status === 429
                  ? "rate_limited"
                  : res.status === 503 && bodyError
                    ? bodyError
                    : "upstream_error";
      const err = new CohorraApiError(String(detail), { status: res.status, code, retryAfterS });
      if (body && typeof body === "object" && !Array.isArray(body)) {
        if (typeof body.state === "string") err.state = body.state;
        if (typeof body.required === "string") err.required = body.required;
        if (typeof body.upgrade_url === "string") err.upgradeUrl = body.upgrade_url;
        if (Array.isArray(body.covered_coins)) {
          const coins = body.covered_coins.filter((c) => typeof c === "string");
          if (coins.length > 0) err.coveredCoins = coins;
        }
        if (typeof body.covered_coins_count === "number" && Number.isFinite(body.covered_coins_count)) {
          err.coveredCoinsCount = body.covered_coins_count;
        }
        if (body.covered_coins_truncated === true) {
          err.coveredCoinsTruncated = true;
        }
        if (Array.isArray(body.preview_coins)) {
          const coins = body.preview_coins.filter((c) => typeof c === "string");
          if (coins.length > 0) err.previewCoins = coins;
        }
      }
      throw err;
    }
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const tier = res.headers?.get?.("x-cohorra-tier");
      const delayH = res.headers?.get?.("x-cohorra-delay-hours");
      if (tier && body.tier === undefined) body.tier = tier;
      if (delayH && /^\d+$/.test(delayH) && body.delay_hours === undefined) {
        body.delay_hours = Number(delayH);
        body.delayed = body.delay_hours > 0;
      }
    }
    return body;
  }

  _apiHeaders() {
    if (!this.apiKey) return {};
    return { authorization: `Bearer ${this.apiKey}` };
  }

  async _readFixture(name) {
    if (!this.fixturesDir) {
      throw new CohorraApiError("fixturesDir is required in fixtures mode", { code: "config_error" });
    }
    const resolvedDir = path.resolve(this.fixturesDir);
    const file = path.resolve(resolvedDir, String(name ?? ""));
    const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`;
    if (!file.startsWith(dirPrefix)) {
      throw new CohorraApiError(`Invalid fixture path: ${name}`, { status: 400, code: "invalid_fixture_path" });
    }
    try {
      const raw = await readFile(file, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.sample_fixture === undefined) {
        parsed.sample_fixture = true;
      }
      return parsed;
    } catch (err) {
      if (err?.code === "ENOENT") {
        throw new CohorraApiError(`No fixture file found for ${name}`, { status: 404, code: "fixture_not_found" });
      }
      throw new CohorraApiError(`Failed reading fixture ${name}: ${err?.message ?? err}`, { code: "fixture_error" });
    }
  }

  async _readCoinFixture(base, coin) {
    const slug = String(coin ?? "").toLowerCase().replaceAll(":", "_");
    if (!slug || !/^[a-z0-9_-]+$/.test(slug) || slug.includes("..")) {
      throw new CohorraApiError(`Invalid fixture coin: ${coin}`, { status: 400, code: "invalid_fixture_path" });
    }
    const filename = `${base}_${slug}.json`;
    if (this.fixturesDir) {
      const resolvedDir = path.resolve(this.fixturesDir);
      const resolvedFile = path.resolve(resolvedDir, filename);
      const dirPrefix = resolvedDir.endsWith(path.sep) ? resolvedDir : `${resolvedDir}${path.sep}`;
      if (!resolvedFile.startsWith(dirPrefix)) {
        throw new CohorraApiError(`Invalid fixture path: ${filename}`, { status: 400, code: "invalid_fixture_path" });
      }
    }
    try {
      return await this._readFixture(filename);
    } catch (err) {
      if (err instanceof CohorraApiError && err.code === "fixture_not_found") {
        throw new CohorraApiError(
          `No fixture bundled for ${coin} (${filename}). Offline fixtures mode only bundles BTC sample fixtures; pass coin="BTC" or connect to the live API for ${coin}.`,
          { status: 404, code: "fixture_not_found" },
        );
      }
      throw err;
    }
  }

  async fetchScorecard() {
    if (this.mode === "fixtures") {
      return this._readFixture("scorecard.json");
    }
    return this._getJson(`${this.apiUrl}/v1/data/scorecard`, this._apiHeaders({ allowKeyless: true }), 60_000);
  }

  async fetchLevels(coin, hours, { asOf = "" } = {}) {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("hl_levels", coin);
    }
    const qs = new URLSearchParams({ coin, hours: String(hours) });
    if (asOf) qs.set("as_of", asOf);
    return this._getJson(`${this.apiUrl}/v1/data/hl/levels?${qs}`, this._apiHeaders({ allowKeyless: true }), 120_000);
  }

  async fetchCascade(coin) {
    if (this.mode === "fixtures") {
      const doc = await this._readFixture("hl_cascade.json");
      const target = String(coin ?? "").toUpperCase();
      const coins = Array.isArray(doc?.coins) ? doc.coins : [];
      const hasCoin =
        coins.some((c) => String(c?.coin ?? "").toUpperCase() === target) ||
        (typeof doc?.coin === "string" && doc.coin.toUpperCase() === target);
      if (!hasCoin) {
        const bundled = coins.map((c) => c?.coin).filter(Boolean);
        const bundledText = bundled.length > 0 ? bundled.join(", ") : "BTC, ETH";
        throw new CohorraApiError(
          `No cascade fixture bundled for ${coin} (bundled coins: ${bundledText}). Pass a bundled coin or connect to the live API for ${coin}.`,
          { status: 404, code: "fixture_not_found" },
        );
      }
      return doc;
    }
    const qs = new URLSearchParams({ coin });
    return this._getJson(`${this.apiUrl}/v1/data/hl/cascade?${qs}`, this._apiHeaders(), 30_000);
  }

  async fetchRange(coin, timeframe) {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("range", coin);
    }
    const qs = new URLSearchParams({ coin, timeframe });
    return this._getJson(`${this.apiUrl}/v1/data/range?${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchFundingForecast(coin, { venue = "hyperliquid", includeSpreads = undefined } = {}) {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("funding_forecast", coin);
    }
    const qs = new URLSearchParams({ coin });
    if (venue && venue !== "hyperliquid") qs.set("venue", venue);
    if (includeSpreads === true) {
      qs.set("include_spreads", "true");
    } else if (includeSpreads === false) {
      qs.set("include_spreads", "false");
    }
    return this._getJson(`${this.apiUrl}/v1/data/hl/funding-forecast?${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchPositioning(coin, hours, { asOf = "" } = {}) {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("hl_positioning", coin);
    }
    const qs = new URLSearchParams({ coin, hours: String(hours) });
    if (asOf) qs.set("as_of", asOf);
    return this._getJson(`${this.apiUrl}/v1/data/hl/positioning?${qs}`, this._apiHeaders({ allowKeyless: true }), 120_000);
  }

  async fetchBookWalls(coin) {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("hl_book_walls", coin);
    }
    const qs = new URLSearchParams({ coin });
    return this._getJson(`${this.apiUrl}/v1/data/hl/book-walls?${qs}`, this._apiHeaders(), 30_000);
  }

  async fetchOrderCost(coin, side = "") {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("hl_order_cost", coin);
    }
    const qs = new URLSearchParams({ coin });
    if (side) qs.set("side", side);
    return this._getJson(`${this.apiUrl}/v1/data/hl/order-cost?${qs}`, this._apiHeaders(), 30_000);
  }

  async fetchWalletGroups(coinOrOpts = "") {
    const opts =
      typeof coinOrOpts === "string"
        ? { coin: coinOrOpts, limit: null }
        : coinOrOpts && typeof coinOrOpts === "object"
          ? { coin: coinOrOpts.coin ?? "", limit: coinOrOpts.limit ?? null }
          : { coin: "", limit: null };
    const { coin, limit } = opts;

    if (this.mode === "fixtures") {
      const doc = await this._readFixture("hl_wallet_groups.json");
      const groups = Array.isArray(doc?.groups) ? doc.groups : [];
      if (coin) {
        const target = String(coin).toUpperCase();
        const bundledSet = new Set();
        for (const g of groups) {
          for (const lvl of Array.isArray(g?.forced_liq_levels) ? g.forced_liq_levels : []) {
            if (typeof lvl?.market === "string" && lvl.market) {
              bundledSet.add(lvl.market.toUpperCase());
            }
          }
        }
        if (!bundledSet.has(target)) {
          const bundledText = bundledSet.size > 0 ? [...bundledSet].join(", ") : "BTC";
          throw new CohorraApiError(
            `No wallet_groups fixture bundled for ${coin} (bundled markets: ${bundledText}). Pass coin="BTC", omit coin, or connect to the live API for ${coin}.`,
            { status: 404, code: "fixture_not_found" },
          );
        }
      }
      if (limit !== null && limit !== undefined && Array.isArray(doc?.groups)) {
        return { ...doc, groups: doc.groups.slice(0, limit) };
      }
      return doc;
    }

    const qs = new URLSearchParams();
    if (coin) qs.set("coin", coin);
    if (limit !== null && limit !== undefined) qs.set("limit", String(limit));
    const suffix = qs.toString() ? `?${qs}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/hl/wallet-groups${suffix}`, this._apiHeaders(), 60_000);
  }

  async fetchDexFunding({ coin = "", venue = "", view = "", minOiUsd = null, limit = null } = {}) {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("dex_funding", coin) : this._readFixture("dex_funding_btc.json");
    }
    const qs = new URLSearchParams();
    if (coin) qs.set("coin", coin);
    if (venue) qs.set("venue", venue);
    if (view) qs.set("view", view);
    if (minOiUsd !== null && minOiUsd !== undefined) qs.set("min_oi_usd", String(minOiUsd));
    if (limit !== null && limit !== undefined) qs.set("limit", String(limit));
    const suffix = qs.toString() ? `?${qs}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/dex/funding${suffix}`, this._apiHeaders(), 60_000);
  }

  async fetchCexContext(coin = "") {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("cex_context", coin) : this._readFixture("cex_context_btc.json");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/cex/context${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchOptionsRegime(coin = "") {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("options_regime", coin) : this._readFixture("options_regime_btc.json");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/options/regime${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchHlFlowRegime(coin = "") {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("hl_flow_regime", coin) : this._readFixture("hl_flow_regime_btc.json");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/hl/flow-regime${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchHlFillForecast(coin = "", side = "") {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("hl_fill_forecast", coin) : this._readFixture("hl_fill_forecast_btc.json");
    }
    const qs = new URLSearchParams();
    if (coin) qs.set("coin", coin);
    if (side) qs.set("side", side);
    const suffix = qs.toString() ? `?${qs}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/hl/fill-forecast${suffix}`, this._apiHeaders(), 60_000);
  }

  async fetchRegimeState(coin = "") {
    if (this.mode === "fixtures") {
      return coin ? this._readCoinFixture("regime_state", coin) : this._readFixture("regime_state_btc.json");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/regime/state${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchWorldFan(coin = "BTC") {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("world_fan", coin || "BTC");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/world/fan${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchWorldWhatIf(payload = {}) {
    if (this.mode === "fixtures") {
      return this._readFixture("world_what_if_sol.json");
    }
    return this._fetchJsonUncached(`${this.apiUrl}/v1/data/world/what-if`, this._apiHeaders(), {
      method: "POST",
      bodyPayload: payload,
    });
  }

  async fetchWorldBrief(coin = "BTC") {
    if (this.mode === "fixtures") {
      return this._readCoinFixture("world_brief", coin || "BTC");
    }
    const qs = coin ? `?${new URLSearchParams({ coin })}` : "";
    return this._getJson(`${this.apiUrl}/v1/data/world/brief${qs}`, this._apiHeaders(), 60_000);
  }

  async fetchWorldXray(payload = {}) {
    if (this.mode === "fixtures") {
      return this._readFixture("world_xray_btc.json");
    }
    return this._fetchJsonUncached(`${this.apiUrl}/v1/data/world/xray`, this._apiHeaders(), {
      method: "POST",
      bodyPayload: payload,
    });
  }

  async fetchWorldHedge(payload = {}) {
    if (this.mode === "fixtures") {
      return this._readFixture("world_hedge_sol.json");
    }
    return this._fetchJsonUncached(`${this.apiUrl}/v1/data/world/hedge`, this._apiHeaders(), {
      method: "POST",
      bodyPayload: payload,
    });
  }
}
