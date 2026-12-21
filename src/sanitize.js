// Input validation and lightweight response formatting for @cohorra/mcp.

export class InvalidArgumentsError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidArgumentsError";
    this.code = "invalid_arguments";
    this.status = 400;
  }
}

export const ALLOWED_TIMEFRAMES = ["5m", "15m", "1h", "4h", "all"];

const COIN_RE = /^(?:[A-Za-z0-9]{1,12}:)?[A-Za-z0-9]{1,20}$/;
const HL_1000X_K_COINS = new Set(["KPEPE", "KSHIB", "KBONK", "KFLOKI", "KLUNC", "KNEIRO", "KDOGS"]);
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

const ISO_UTC_PARTS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?Z$/;

export function normalizeAsOf(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw !== "string" && typeof raw !== "number") {
    throw new InvalidArgumentsError(
      "as_of must be an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ) or 13-digit unix ms",
    );
  }
  const s = String(raw).trim();
  if (!s) return "";
  if (/^\d{10}$/.test(s)) {
    throw new InvalidArgumentsError(
      `as_of (${s}) looks like Unix seconds (10 digits); pass Unix milliseconds (13 digits, e.g. ${s}000) or an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ)`,
    );
  }
  if (/^\d{13}$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n) && n > 0) return s;
    throw new InvalidArgumentsError(
      "as_of must be an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ) or 13-digit unix ms",
    );
  }
  const m = ISO_UTC_PARTS_RE.exec(s);
  if (m && ISO_UTC_RE.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms) && ms > 0) {
      const d = new Date(ms);
      if (
        d.getUTCFullYear() === Number(m[1]) &&
        d.getUTCMonth() + 1 === Number(m[2]) &&
        d.getUTCDate() === Number(m[3]) &&
        d.getUTCHours() === Number(m[4]) &&
        d.getUTCMinutes() === Number(m[5]) &&
        d.getUTCSeconds() === Number(m[6])
      ) {
        return s;
      }
    }
  }
  throw new InvalidArgumentsError(
    "as_of must be an ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ) or 13-digit unix ms",
  );
}

export function normalizeCoin(raw) {
  let s = String(raw ?? "").trim();
  if (/-perp$/i.test(s)) {
    s = s.slice(0, -5);
  }
  if (!s || !COIN_RE.test(s)) {
    throw new InvalidArgumentsError("coin must be a valid perpetual symbol such as BTC, ETH, kPEPE, or xyz:NVDA");
  }
  const colon = s.indexOf(":");
  if (colon !== -1) {
    const dex = s.slice(0, colon).toLowerCase();
    const sym = s.slice(colon + 1).toUpperCase();
    return `${dex}:${sym}`;
  }
  const upper = s.toUpperCase();
  if (HL_1000X_K_COINS.has(upper) || /^k[A-Z]{2,}$/.test(s)) {
    return `k${upper.slice(1)}`;
  }
  return upper;
}

export function clampHours(raw, defaultHours = 24, maxHours = 96) {
  if (raw === undefined || raw === null) return defaultHours;
  if (typeof raw === "boolean" || raw === "") {
    throw new InvalidArgumentsError(`hours must be an integer between 1 and ${maxHours}`);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > maxHours) {
    throw new InvalidArgumentsError(`hours must be an integer between 1 and ${maxHours}`);
  }
  return n;
}

export function normalizeTimeframe(raw, defaultTf = "1h") {
  if (raw === undefined || raw === null || raw === "") return defaultTf;
  const tf = String(raw).trim().toLowerCase();
  if (!ALLOWED_TIMEFRAMES.includes(tf)) {
    throw new InvalidArgumentsError(`timeframe must be one of ${ALLOWED_TIMEFRAMES.join(", ")}`);
  }
  return tf;
}

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function toIsoMs(ms) {
  if (!isFiniteNum(ms)) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

const BANDS_2PCT = new Set(["0-0.5", "0.5-1", "1-2"]);
const BANDS_5PCT = new Set(["0-0.5", "0.5-1", "1-2", "2-3", "3-5"]);

function sumBands(rows, side, bandNames, knownBands = null) {
  let found = false;
  let total = 0;
  let withheld = 0;
  const seen = new Set();
  for (const r of rows) {
    if (r.side !== side || !bandNames.has(r.band)) continue;
    seen.add(r.band);
    if (isFiniteNum(r.notional_usd)) {
      total += r.notional_usd;
      found = true;
    } else {
      withheld += 1;
    }
  }
  if (knownBands && knownBands.size > 0) {
    for (const b of bandNames) {
      if (knownBands.has(b) && !seen.has(b)) {
        withheld += 1;
      }
    }
  }
  return { total: found ? total : null, withheld };
}

export function normalizeLevels(raw, { coin, hours }) {
  const clean = raw && typeof raw === "object" ? raw : {};
  const bands = Array.isArray(clean.bands)
    ? clean.bands.map((b) => ({
        band: String(b.band),
        lo_pct: isFiniteNum(b.lo_pct) ? b.lo_pct : null,
        hi_pct: isFiniteNum(b.hi_pct) ? b.hi_pct : null,
      }))
    : [];
  const knownBands = new Set(bands.map((b) => b.band));

  const allHours = Array.isArray(clean.hours) ? clean.hours : [];
  const slicedHours = allHours.slice(-hours).map((h) => ({
    hour_ms: isFiniteNum(h.hour_ms) ? h.hour_ms : null,
    as_of: toIsoMs(h.ts_ms ?? h.hour_ms),
    mark_px: isFiniteNum(h.mark_px) ? h.mark_px : null,
    long: Array.isArray(h.long) ? h.long.map((x) => (isFiniteNum(x) ? x : null)) : [],
    short: Array.isArray(h.short) ? h.short.map((x) => (isFiniteNum(x) ? x : null)) : [],
  }));

  let ladder = null;
  if (clean.ladder && typeof clean.ladder === "object") {
    const rows = Array.isArray(clean.ladder.rows)
      ? clean.ladder.rows
          .filter((r) => r && (r.side === "long" || r.side === "short"))
          .map((r) => ({
            side: r.side,
            band: String(r.band),
            price: isFiniteNum(r.price) ? r.price : null,
            price_far: isFiniteNum(r.price_far) ? r.price_far : null,
            notional_usd: isFiniteNum(r.notional_usd) ? r.notional_usd : null,
            wallets: Number.isInteger(r.wallets) ? r.wallets : null,
          }))
      : [];

    const long2 = sumBands(rows, "long", BANDS_2PCT, knownBands);
    const short2 = sumBands(rows, "short", BANDS_2PCT, knownBands);
    const long5 = sumBands(rows, "long", BANDS_5PCT, knownBands);
    const short5 = sumBands(rows, "short", BANDS_5PCT, knownBands);
    const withheld2Total = long2.withheld + short2.withheld;
    const withheld5Total = long5.withheld + short5.withheld;

    ladder = {
      as_of: toIsoMs(clean.ladder.ts_ms ?? clean.ladder.hour_ms),
      height: isFiniteNum(clean.ladder.height) ? clean.ladder.height : null,
      mark_px: isFiniteNum(clean.ladder.mark_px) ? clean.ladder.mark_px : null,
      wallets_polled: isFiniteNum(clean.ladder.wallets_polled) ? clean.ladder.wallets_polled : null,
      ...(typeof clean.ladder.source === "string" ? { source: clean.ladder.source } : {}),
      near_mark_summary: {
        long_within_2pct_usd: long2.total,
        short_within_2pct_usd: short2.total,
        long_within_5pct_usd: long5.total,
        short_within_5pct_usd: short5.total,
        ...(withheld2Total > 0
          ? {
              withheld_bands_within_2pct: {
                long: long2.withheld,
                short: short2.withheld,
                total: withheld2Total,
              },
            }
          : {}),
        ...(withheld5Total > 0
          ? {
              withheld_bands_within_5pct: {
                long: long5.withheld,
                short: short5.withheld,
                total: withheld5Total,
              },
            }
          : {}),
        ...(withheld2Total > 0 || withheld5Total > 0 ? { partial_due_to_withheld_bands: true } : {}),
      },
      rows,
    };
  }

  return {
    product: "cohorra_hl_levels",
    coin: clean.coin ?? coin,
    venue: "hyperliquid",
    state: clean.state ?? "unknown",
    ...(typeof clean.reason === "string" ? { reason: clean.reason } : {}),
    ...(typeof clean.cadence === "string" ? { cadence: clean.cadence } : {}),
    ...(typeof clean.refresh_cadence === "string" ? { refresh_cadence: clean.refresh_cadence } : {}),
    ...(isFiniteNum(clean.data_age_hours) ? { data_age_hours: clean.data_age_hours } : {}),
    ...(isFiniteNum(clean.stale_after_s) ? { stale_after_s: clean.stale_after_s } : {}),
    ...(typeof clean.requested_as_of === "string" ? { requested_as_of: clean.requested_as_of } : {}),
    as_of: toIsoMs(clean.as_of_ms) ?? (typeof clean.as_of === "string" ? clean.as_of : null),
    as_of_ms: isFiniteNum(clean.as_of_ms) ? clean.as_of_ms : null,
    ...(typeof clean.missing_band === "string" ? { missing_band: clean.missing_band } : {}),
    bands,
    ladder,
    ...(typeof clean.ladder_note === "string" ? { ladder_note: clean.ladder_note } : {}),
    hours_returned: slicedHours.length,
    hours: slicedHours,
  };
}

export function normalizeCascade(raw, { coin }) {
  const clean = raw && typeof raw === "object" ? raw : {};
  let doc = null;
  if (Array.isArray(clean.coins)) {
    doc = clean.coins.find((c) => String(c.coin ?? "").toUpperCase() === coin.toUpperCase()) ?? null;
  } else if (clean.coin && Array.isArray(clean.moves)) {
    doc = clean;
  }

  const record =
    clean.record && typeof clean.record === "object"
      ? {
          scored: clean.record.scored ?? null,
          inside_10_90: clean.record.inside ?? clean.record.inside_10_90 ?? null,
          above_p90: clean.record.above ?? clean.record.above_p90 ?? null,
          below_p10: clean.record.below ?? clean.record.below_p10 ?? null,
          since: toIsoMs(clean.record.since_ms) ?? clean.record.since ?? null,
          as_of: toIsoMs(clean.record.as_of_ms) ?? clean.record.as_of ?? null,
        }
      : null;

  if (!doc) {
    const available = Array.isArray(clean.coins) ? clean.coins.map((c) => c.coin).filter(Boolean) : [];
    return {
      product: "cohorra_cascade",
      coin,
      venue: "hyperliquid",
      available: false,
      reason: `No cascade estimate available for ${coin}.`,
      covered_coins: available,
      forward_record: record,
    };
  }

  const rawValidated = Array.isArray(doc.validated_moves_pct)
    ? doc.validated_moves_pct
    : Array.isArray(clean.validated_moves_pct)
      ? clean.validated_moves_pct
      : null;
  const validatedMovesPct = rawValidated ? rawValidated.filter((x) => isFiniteNum(x)) : null;
  const validatedSet = validatedMovesPct ? new Set(validatedMovesPct) : null;

  const moves = Array.isArray(doc.moves)
    ? doc.moves.map((m) => {
        const movePct = isFiniteNum(m.move_pct) ? m.move_pct : null;
        const isValidated =
          validatedSet !== null && movePct !== null
            ? validatedSet.has(movePct) || validatedSet.has(Math.abs(movePct))
            : null;
        const middleUsd = isFiniteNum(m.middle_usd) ? Math.round(m.middle_usd) : null;
        const reason = typeof m.reason === "string" ? m.reason : null;
        const rawMapUsd = isFiniteNum(m.map_usd ?? m.map_only_usd) ? Math.round(m.map_usd ?? m.map_only_usd) : null;
        const mapUsd = middleUsd === null && reason !== null && rawMapUsd === 0 ? null : rawMapUsd;
        return {
          move_pct: movePct,
          side: m.side === "longs" || m.side === "shorts" ? m.side : null,
          middle_usd: middleUsd,
          p10_usd: isFiniteNum(m.p10_usd) ? Math.round(m.p10_usd) : null,
          p90_usd: isFiniteNum(m.p90_usd) ? Math.round(m.p90_usd) : null,
          map_usd: mapUsd,
          map_only_usd: mapUsd,
          reason,
          ...(isValidated !== null ? { validated: isValidated } : {}),
        };
      })
    : [];

  const unvalidatedMovesPct =
    validatedSet !== null ? moves.filter((m) => m.validated === false && m.move_pct !== null).map((m) => m.move_pct) : [];

  return {
    product: "cohorra_cascade",
    coin: doc.coin ?? coin,
    venue: "hyperliquid",
    available: true,
    horizon_min: isFiniteNum(doc.horizon_min) ? doc.horizon_min : 30,
    from_price: isFiniteNum(doc.from_price) ? doc.from_price : null,
    as_of: toIsoMs(doc.computed_at_ms) ?? doc.as_of ?? null,
    age_s: isFiniteNum(doc.age_s) ? doc.age_s : null,
    ...(validatedMovesPct !== null ? { validated_moves_pct: validatedMovesPct } : {}),
    ...(unvalidatedMovesPct.length > 0 ? { unvalidated_moves_pct: unvalidatedMovesPct } : {}),
    moves,
    forward_record: record,
  };
}

export function priceChanceFromQuantiles(targetPrice, qs, probs = [0.1, 0.25, 0.5, 0.75, 0.9]) {
  if (!isFiniteNum(targetPrice) || !Array.isArray(qs) || qs.length !== probs.length || qs.some((x) => !isFiniteNum(x))) {
    return null;
  }
  if (targetPrice < qs[0]) {
    return {
      target_price: targetPrice,
      p_below: null,
      p_above: null,
      p_below_upper_bound: probs[0],
      p_above_lower_bound: round4(1 - probs[0]),
      tail: "below_q10",
    };
  }
  const last = qs.length - 1;
  if (targetPrice > qs[last]) {
    return {
      target_price: targetPrice,
      p_below: null,
      p_above: null,
      p_below_lower_bound: probs[last],
      p_above_upper_bound: round4(1 - probs[last]),
      tail: "above_q90",
    };
  }
  for (let i = 0; i < last; i++) {
    const lo = qs[i];
    const hi = qs[i + 1];
    if (targetPrice >= lo && targetPrice <= hi) {
      const frac = hi === lo ? 0.5 : (targetPrice - lo) / (hi - lo);
      const pBelow = probs[i] + frac * (probs[i + 1] - probs[i]);
      return {
        target_price: targetPrice,
        p_below: round4(pBelow),
        p_above: round4(1 - pBelow),
        tail: "interior",
      };
    }
  }
  return null;
}

const CANONICAL_RANGE_TIMEFRAMES = ["5m", "15m", "1h", "4h"];

function normalizeRangeTimeframeDoc(tfDoc, { clean, targetPrice = null, fallbackTopLevelWithheld = false }) {
  const horizons = Array.isArray(tfDoc.horizons_min) ? tfDoc.horizons_min : [];
  const bands = tfDoc.bands && typeof tfDoc.bands === "object" ? tfDoc.bands : {};
  const partsByH = new Map();
  if (Array.isArray(tfDoc.parts)) {
    for (const p of tfDoc.parts) {
      if (isFiniteNum(p?.h_min)) partsByH.set(p.h_min, p);
    }
  }

  const fan = horizons.map((hMin, idx) => {
    const q10 = isFiniteNum(bands.q10?.[idx]) ? bands.q10[idx] : null;
    const q25 = isFiniteNum(bands.q25?.[idx]) ? bands.q25[idx] : null;
    const q50 = isFiniteNum(bands.q50?.[idx]) ? bands.q50[idx] : null;
    const q75 = isFiniteNum(bands.q75?.[idx]) ? bands.q75[idx] : null;
    const q90 = isFiniteNum(bands.q90?.[idx]) ? bands.q90[idx] : null;
    const part = partsByH.get(hMin);
    const outer = part?.calibration?.outer ?? null;
    const inner = part?.calibration?.inner ?? null;
    const entry = {
      horizon_min: hMin,
      q10,
      q25,
      q50,
      q75,
      q90,
      calibration: outer
        ? {
            outer_80_coverage: isFiniteNum(outer.coverage) ? outer.coverage : null,
            outer_n: isFiniteNum(outer.n) ? outer.n : null,
            inner_50_coverage: isFiniteNum(inner?.coverage) ? inner.coverage : null,
          }
        : null,
    };
    if (isFiniteNum(targetPrice)) {
      const odds = priceChanceFromQuantiles(targetPrice, [q10, q25, q50, q75, q90]);
      entry.target_odds = odds ? { horizon_min: hMin, ...odds } : null;
    }
    return entry;
  });

  const withheldHorizons = Array.isArray(tfDoc.withheld_horizons_min)
    ? tfDoc.withheld_horizons_min.filter((x) => isFiniteNum(x))
    : fallbackTopLevelWithheld && Array.isArray(clean.withheld_horizons_min)
      ? clean.withheld_horizons_min.filter((x) => isFiniteNum(x))
      : null;
  const withdrawn = Array.isArray(tfDoc.withdrawn)
    ? tfDoc.withdrawn
    : fallbackTopLevelWithheld && Array.isArray(clean.withdrawn)
      ? clean.withdrawn
      : null;

  return {
    t0: tfDoc.t0 ?? null,
    as_of: typeof tfDoc.issued_at === "string" ? tfDoc.issued_at : typeof clean.as_of === "string" ? clean.as_of : null,
    price: isFiniteNum(tfDoc.price) ? tfDoc.price : null,
    fan,
    ...(withheldHorizons !== null ? { withheld_horizons_min: withheldHorizons } : {}),
    ...(withdrawn !== null ? { withdrawn } : {}),
  };
}

export function normalizeRange(raw, { coin, timeframe, targetPrice = null }) {
  const clean = raw && typeof raw === "object" ? raw : {};
  const byTf = clean.by_timeframe && typeof clean.by_timeframe === "object" ? clean.by_timeframe : {};

  if (timeframe === "all") {
    const tfKeys = [
      ...CANONICAL_RANGE_TIMEFRAMES.filter((k) => byTf[k] && typeof byTf[k] === "object" && !Array.isArray(byTf[k])),
      ...Object.keys(byTf)
        .filter((k) => !CANONICAL_RANGE_TIMEFRAMES.includes(k) && byTf[k] && typeof byTf[k] === "object" && !Array.isArray(byTf[k]))
        .sort(),
    ];
    if (tfKeys.length === 0) {
      return {
        product: "cohorra_range",
        coin: clean.coin ?? coin,
        timeframe: "all",
        available: false,
        available_timeframes: [],
        as_of: typeof clean.as_of === "string" ? clean.as_of : null,
        ...(typeof clean.note === "string" ? { note: clean.note } : {}),
        reason: `No Range forecast available for ${coin} on any timeframe.`,
      };
    }
    const normalizedByTf = {};
    let refPrice = null;
    for (const k of tfKeys) {
      const entry = normalizeRangeTimeframeDoc(byTf[k], { clean, targetPrice, fallbackTopLevelWithheld: false });
      normalizedByTf[k] = entry;
      if (refPrice === null && isFiniteNum(entry.price)) {
        refPrice = entry.price;
      }
    }
    return {
      product: "cohorra_range",
      coin: clean.coin ?? coin,
      timeframe: "all",
      available: true,
      available_timeframes: tfKeys,
      as_of: typeof clean.as_of === "string" ? clean.as_of : normalizedByTf[tfKeys[0]]?.as_of ?? null,
      ...(typeof clean.anchor_note === "string" ? { anchor_note: clean.anchor_note } : {}),
      ...(typeof clean.note === "string" ? { note: clean.note } : {}),
      price: refPrice,
      by_timeframe: normalizedByTf,
    };
  }

  const tfDoc = byTf[timeframe] ?? null;

  const availableTimeframes = [
    ...CANONICAL_RANGE_TIMEFRAMES.filter((k) => byTf[k] && typeof byTf[k] === "object" && !Array.isArray(byTf[k])),
    ...Object.keys(byTf)
      .filter((k) => !CANONICAL_RANGE_TIMEFRAMES.includes(k) && byTf[k] && typeof byTf[k] === "object" && !Array.isArray(byTf[k]))
      .sort(),
  ];
  const reportedTimeframes = Array.isArray(clean.available_timeframes)
    ? clean.available_timeframes.filter((x) => typeof x === "string")
    : availableTimeframes;

  if (!tfDoc) {
    return {
      product: "cohorra_range",
      coin,
      timeframe,
      available: false,
      available_timeframes: reportedTimeframes,
      as_of: typeof clean.as_of === "string" ? clean.as_of : null,
      ...(typeof clean.note === "string" ? { note: clean.note } : {}),
      reason: `No Range forecast available for ${coin} on ${timeframe}.`,
    };
  }

  const normalized = normalizeRangeTimeframeDoc(tfDoc, { clean, targetPrice, fallbackTopLevelWithheld: true });
  return {
    product: "cohorra_range",
    coin: clean.coin ?? coin,
    timeframe,
    available: true,
    available_timeframes: reportedTimeframes,
    as_of: typeof clean.as_of === "string" ? clean.as_of : tfDoc.issued_at ?? null,
    ...(typeof clean.anchor_note === "string" ? { anchor_note: clean.anchor_note } : {}),
    ...(typeof clean.note === "string" ? { note: clean.note } : {}),
    t0: normalized.t0,
    price: normalized.price,
    fan: normalized.fan,
    ...(normalized.withheld_horizons_min !== undefined ? { withheld_horizons_min: normalized.withheld_horizons_min } : {}),
    ...(normalized.withdrawn !== undefined ? { withdrawn: normalized.withdrawn } : {}),
  };
}

export function normalizeFundingForecast(raw, { coin, venue = "hyperliquid", includeSpreads = undefined } = {}) {
  const clean = raw && typeof raw === "object" ? raw : {};
  const reqVenue = String(venue || "hyperliquid").toLowerCase();
  const suppressSpreads = includeSpreads === false;
  const wantsSpreads = includeSpreads === true || (reqVenue === "all" && !suppressSpreads);
  if (
    reqVenue !== "hyperliquid" ||
    wantsSpreads ||
    (!suppressSpreads && (clean.live_spreads || clean.last_settled_spreads || clean.forecast_spreads_8h))
  ) {
    const hasVenues = Array.isArray(clean.venues) && clean.venues.length > 0;
    const hasSpreads = Boolean(
      (clean.live_spreads && typeof clean.live_spreads === "object" && Object.keys(clean.live_spreads).length > 0) ||
        (clean.last_settled_spreads &&
          typeof clean.last_settled_spreads === "object" &&
          Object.keys(clean.last_settled_spreads).length > 0) ||
        (clean.forecast_spreads_8h &&
          typeof clean.forecast_spreads_8h === "object" &&
          Object.keys(clean.forecast_spreads_8h).length > 0),
    );
    const available = Array.isArray(clean.venues)
      ? hasVenues && clean.available !== false
      : clean.available === true || (clean.available !== false && hasSpreads);
    return {
      product: "cohorra_funding_forecast",
      coin: clean.coin ?? coin,
      requested_venue: reqVenue,
      available,
      unit: clean.unit ?? "bp_per_8h",
      as_of: typeof clean.issued_at === "string" ? clean.issued_at : clean.as_of ?? null,
      age_s: isFiniteNum(clean.age_s) ? clean.age_s : null,
      stale: typeof clean.stale === "boolean" ? clean.stale : null,
      ...(typeof clean.stale_words === "string" || clean.stale_words === null ? { stale_words: clean.stale_words } : {}),
      ...(Array.isArray(clean.venues) ? { venues: clean.venues } : {}),
      ...(!suppressSpreads && clean.live_spreads ? { live_spreads: clean.live_spreads } : {}),
      ...(!suppressSpreads && clean.last_settled_spreads ? { last_settled_spreads: clean.last_settled_spreads } : {}),
      ...(!suppressSpreads && clean.forecast_spreads_8h ? { forecast_spreads_8h: clean.forecast_spreads_8h } : {}),
      ...(!suppressSpreads && clean.carry_persistence_24h ? { carry_persistence_24h: clean.carry_persistence_24h } : {}),
      ...(typeof clean.skill_scope === "string" ? { skill_scope: clean.skill_scope } : {}),
      ...(clean.skill ? { skill: clean.skill } : {}),
      ...(typeof clean.skill_scope === "string" ? { skill_scope: clean.skill_scope } : {}),
    ...(clean.field_notes && typeof clean.field_notes === "object" ? { field_notes: clean.field_notes } : {}),
    };
  }
  const venues = Array.isArray(clean.venues) ? clean.venues : [];
  const hl = venues.find((v) => String(v?.venue ?? "").toLowerCase() === "hyperliquid") ?? null;

  if (!hl) {
    return {
      product: "cohorra_funding_forecast",
      coin: clean.coin ?? coin,
      venue: "hyperliquid",
      available: false,
      as_of: typeof clean.issued_at === "string" ? clean.issued_at : null,
      reason: `No Hyperliquid funding forecast available for ${coin}.`,
    };
  }

  const toAprPct = (bpPer8h) => (isFiniteNum(bpPer8h) ? Math.round(bpPer8h * 10.95 * 100) / 100 : null);
  const skillMap = clean.skill && typeof clean.skill === "object" ? clean.skill : {};
  const horizons = Array.isArray(hl.horizons)
    ? hl.horizons.map((h) => {
        const sk = skillMap[`hyperliquid/${h.k}`] ?? null;
        return {
          k_settlements: h.k,
          settles_at: h.settles_at ?? null,
          q25_bp_8h: isFiniteNum(h.q25) ? h.q25 : null,
          q50_bp_8h: isFiniteNum(h.q50) ? h.q50 : null,
          q75_bp_8h: isFiniteNum(h.q75) ? h.q75 : null,
          q50_apr_pct: toAprPct(h.q50),
          p_flip: isFiniteNum(h.p_flip) ? h.p_flip : null,
          held_out_skill: sk
            ? {
                skill: isFiniteNum(sk.skill) ? sk.skill : null,
                brier_skill: isFiniteNum(sk.brier_skill) ? sk.brier_skill : null,
              }
            : null,
        };
      })
    : [];

  return {
    product: "cohorra_funding_forecast",
    coin: clean.coin ?? coin,
    venue: "hyperliquid",
    available: true,
    unit: clean.unit ?? "bp_per_8h",
    interval_h: isFiniteNum(hl.interval_h) ? hl.interval_h : 1.0,
    from_ts: hl.from_ts ?? null,
    last_rate_bp_8h: isFiniteNum(hl.last_rate) ? hl.last_rate : null,
    last_rate_apr_pct: toAprPct(hl.last_rate),
    as_of: typeof clean.issued_at === "string" ? clean.issued_at : null,
    age_s: isFiniteNum(clean.age_s) ? clean.age_s : null,
    stale: typeof clean.stale === "boolean" ? clean.stale : null,
    ...(typeof clean.stale_words === "string" || clean.stale_words === null ? { stale_words: clean.stale_words } : {}),
    ...(typeof clean.skill_scope === "string" ? { skill_scope: clean.skill_scope } : {}),
    ...(clean.field_notes && typeof clean.field_notes === "object" ? { field_notes: clean.field_notes } : {}),
    horizons,
  };
}

const BOOK_WALL_TOP_KEYS = [
  "product",
  "venue",
  "coin",
  "state",
  "sample_fixture",
  "as_of",
  "as_of_ms",
  "usual_hold_rate",
  "note",
  "read_at_ms",
  "tier",
  "delayed",
  "delay_hours",
  "data_age_s",
  "preview_scope",
];

const BOOK_WALL_ITEM_KEYS = [
  "coin",
  "side",
  "price",
  "size_usd",
  "distance_bp",
  "age_s",
  "hold_prob",
  "usual_hold_rate",
];

const BOOK_WALL_VERIFICATION_KEYS = [
  "status",
  "stale",
  "note",
  "scope",
  "as_of_ms",
  "graded_at_ms",
];

const BOOK_WALL_VERIFICATION_BUCKET_KEYS = [
  "n_touched",
  "n_held",
  "actual_hold_rate",
  "brier",
  "bss",
];

function isPrimitiveOrNull(v) {
  return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function pickAllowedPrimitives(obj, allowedKeys) {
  const out = {};
  for (const k of allowedKeys) {
    if (Object.hasOwn(obj, k) && isPrimitiveOrNull(obj[k])) {
      out[k] = obj[k];
    }
  }
  return out;
}

function sanitizeBookWallsVerificationBucket(rawBucket) {
  if (rawBucket === null) return null;
  if (!rawBucket || typeof rawBucket !== "object" || Array.isArray(rawBucket)) return undefined;
  return pickAllowedPrimitives(rawBucket, BOOK_WALL_VERIFICATION_BUCKET_KEYS);
}

function sanitizeBookWallsVerification(rawVer) {
  if (rawVer === null) return null;
  if (!rawVer || typeof rawVer !== "object" || Array.isArray(rawVer)) return undefined;
  const out = pickAllowedPrimitives(rawVer, BOOK_WALL_VERIFICATION_KEYS);
  if (Object.hasOwn(rawVer, "last_7d")) {
    const bucket = sanitizeBookWallsVerificationBucket(rawVer.last_7d);
    if (bucket !== undefined) out.last_7d = bucket;
  }
  if (Object.hasOwn(rawVer, "all_time")) {
    const bucket = sanitizeBookWallsVerificationBucket(rawVer.all_time);
    if (bucket !== undefined) out.all_time = bucket;
  }
  if (rawVer.by_group && typeof rawVer.by_group === "object" && !Array.isArray(rawVer.by_group)) {
    const cryptoGroup = rawVer.by_group.crypto;
    if (cryptoGroup && typeof cryptoGroup === "object" && !Array.isArray(cryptoGroup)) {
      const cleanCrypto = {};
      if (Object.hasOwn(cryptoGroup, "last_7d")) {
        const bucket = sanitizeBookWallsVerificationBucket(cryptoGroup.last_7d);
        if (bucket !== undefined) cleanCrypto.last_7d = bucket;
      }
      if (Object.hasOwn(cryptoGroup, "all_time")) {
        const bucket = sanitizeBookWallsVerificationBucket(cryptoGroup.all_time);
        if (bucket !== undefined) cleanCrypto.all_time = bucket;
      }
      out.by_group = { crypto: cleanCrypto };
    }
  }
  return out;
}

export function normalizeBookWalls(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = pickAllowedPrimitives(raw, BOOK_WALL_TOP_KEYS);
  if (Array.isArray(raw.walls)) {
    out.walls = raw.walls
      .filter((w) => w && typeof w === "object" && !Array.isArray(w))
      .map((w) => pickAllowedPrimitives(w, BOOK_WALL_ITEM_KEYS));
  }
  if (Object.hasOwn(raw, "verification")) {
    const ver = sanitizeBookWallsVerification(raw.verification);
    if (ver !== undefined) out.verification = ver;
  }
  return out;
}

export function normalizePositioning(raw, { coin, hours }) {
  const clean = raw && typeof raw === "object" ? raw : {};
  const allHours = Array.isArray(clean.hours) ? clean.hours : [];
  const sliced = allHours.slice(-hours).map((h) => ({
    hour_ms: isFiniteNum(h.hour_ms) ? h.hour_ms : null,
    as_of: toIsoMs(h.ts_ms ?? h.hour_ms),
    mark_px: isFiniteNum(h.mark_px) ? h.mark_px : null,
    long: h.long?.all ?? h.long ?? null,
    short: h.short?.all ?? h.short ?? null,
  }));

  const latest = sliced.length ? sliced[sliced.length - 1] : null;
  let crowding = null;
  if (isFiniteNum(latest?.long?.notional_usd) && isFiniteNum(latest?.short?.notional_usd)) {
    const total = latest.long.notional_usd + latest.short.notional_usd;
    crowding = {
      total_notional_usd: total,
      long_share: total > 0 ? round4(latest.long.notional_usd / total) : null,
      short_share: total > 0 ? round4(latest.short.notional_usd / total) : null,
      long_wallets: latest.long.wallets ?? null,
      short_wallets: latest.short.wallets ?? null,
    };
  }

  return {
    product: "cohorra_hl_positioning",
    coin: clean.coin ?? coin,
    venue: "hyperliquid",
    state: clean.state ?? "unknown",
    ...(typeof clean.reason === "string" ? { reason: clean.reason } : {}),
    ...(typeof clean.cadence === "string" ? { cadence: clean.cadence } : {}),
    ...(typeof clean.refresh_cadence === "string" ? { refresh_cadence: clean.refresh_cadence } : {}),
    ...(isFiniteNum(clean.data_age_hours) ? { data_age_hours: clean.data_age_hours } : {}),
    ...(isFiniteNum(clean.stale_after_s) ? { stale_after_s: clean.stale_after_s } : {}),
    ...(typeof clean.requested_as_of === "string" ? { requested_as_of: clean.requested_as_of } : {}),
    as_of: toIsoMs(clean.as_of_ms) ?? (typeof clean.as_of === "string" ? clean.as_of : null),
    as_of_ms: isFiniteNum(clean.as_of_ms) ? clean.as_of_ms : null,
    latest,
    crowding,
    hours_returned: sliced.length,
    hours: sliced,
  };
}
