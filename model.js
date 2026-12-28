// Pricing and payoff logic. Works in the browser (window.Model) and in Node.
(function (root) {
  const DAY = 86400000, YEAR = 365 * DAY;
  const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const OSCILLON_CUT = 0.1;

  // Deribit book summary rows -> options that have a real bid. Deribit expiries are 08:00 UTC.
  function parseQuotes(rows) {
    return rows.flatMap((r) => {
      const m = /^ETH-(\d{1,2})([A-Z]{3})(\d{2})-(\d+)-([PC])$/.exec(r.instrument_name);
      if (!m || !(r.bid_price > 0)) return [];
      return [{
        name: r.instrument_name, expiry: Date.UTC(2000 + +m[3], MONTHS[m[2]], +m[1], 8),
        strike: +m[4], type: m[5], bidUsd: r.bid_price * r.underlying_price, iv: r.mark_iv / 100,
      }];
    });
  }

  function normCdf(x) {
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const p = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * t *
      (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - p : p;
  }

  // Expected share of the period the price spends inside [a, b]: lognormal, no drift.
  function timeInRange(spot, a, b, iv, years) {
    const n = 200;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const t = years * (i + 0.5) / n, sd = iv * Math.sqrt(t);
      const z = (k) => (Math.log(k / spot) + sd * sd / 2) / sd;
      sum += normCdf(z(b)) - normCdf(z(a));
    }
    return sum / n;
  }

  // Sample position, placed out of range relative to the current price.
  function samplePosition(side, spot) {
    const r = (x) => Math.round(x / 10) * 10;
    if (side === "above") { // price rose above the range: position is all USDC
      const a = r(spot * 0.86), b = r(spot * 0.96), usdc = 10000;
      return { side, a, b, usdc, eth: 0, L: usdc / (Math.sqrt(b) - Math.sqrt(a)) };
    }
    const a = r(spot * 1.04), b = r(spot * 1.14), eth = 6.5; // price fell below: all ETH
    return { side, a, b, usdc: 0, eth, L: eth / (1 / Math.sqrt(a) - 1 / Math.sqrt(b)) };
  }

  // Value of a concentrated liquidity position at price s, before fees.
  function lpValue(p, s) {
    const ra = Math.sqrt(p.a), rb = Math.sqrt(p.b), r = Math.min(Math.max(Math.sqrt(s), ra), rb);
    return p.L * (r - ra) + p.L * (1 / r - 1 / rb) * s;
  }

  function expiries(quotes, now) {
    return [...new Set(quotes.map((q) => q.expiry))].sort((x, y) => x - y)
      .filter((e) => e - now >= 2 * DAY && e - now <= 35 * DAY);
  }

  // All USDC -> sell a put at the nearest strike at/below the top of the range.
  // All ETH  -> sell a call at the nearest strike at/above the bottom of the range.
  function makeOffer(p, quotes, expiry, spot, feeApr, now, step = 0) {
    const put = p.side === "above";
    const list = quotes.filter((q) => q.expiry === expiry && q.type === (put ? "P" : "C") &&
      (put ? q.strike <= p.b : q.strike >= p.a))
      .sort((x, y) => put ? y.strike - x.strike : x.strike - y.strike);
    const q = list[step]; // step 0 is the range edge, higher steps are further from the price
    if (!q) return null;
    const qty = put ? p.usdc / q.strike : p.eth;
    const gross = q.bidUsd * qty, cut = gross * OSCILLON_CUT, net = gross - cut;
    const years = (expiry - now) / YEAR, value = lpValue(p, spot);
    const share = timeInRange(spot, p.a, p.b, q.iv, years);
    const missed = value * feeApr * share * years;
    return { put, q, qty, gross, cut, net, missed, share, value, days: (expiry - now) / DAY, worthIt: net > missed };
  }

  function settle(p, o, s) {
    const k = o.q.strike, used = o.put ? s < k : s > k;
    const base = o.put ? p.usdc - o.qty * Math.max(k - s, 0) : p.eth * Math.min(s, k);
    return { used, earn: base + o.net, wait: lpValue(p, s) };
  }

  // Largest shortfall against leaving the position idle, for ETH ending 50% down to 50% up.
  function worstGap(p, o, spot) {
    let w = { gap: Infinity };
    for (let m = 50; m <= 150; m++) {
      const s = spot * m / 100, r = settle(p, o, s);
      if (r.earn - r.wait < w.gap) w = { gap: r.earn - r.wait, price: s };
    }
    return w;
  }

  root.Model = { worstGap, parseQuotes, timeInRange, samplePosition, lpValue, expiries, makeOffer, settle, DAY };
  if (typeof module !== "undefined") module.exports = root.Model;
})(typeof window !== "undefined" ? window : globalThis);
