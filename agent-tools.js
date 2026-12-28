// The agent's tools and hard limits. Shared by the server (Claude) and the browser (fixed-rules fallback).
(function (root) {
  const M = root.Model || require("./model.js");
  const round = (n) => Math.round(n * 100) / 100, day = (t) => new Date(t).toISOString().slice(0, 10);

  function createTools(task, log) {
    const { mkt } = task, p = M.samplePosition(task.side, mkt.spot), value = M.lpValue(p, mkt.spot);
    const offers = new Map();
    for (const e of M.expiries(mkt.quotes, mkt.now).slice(0, 5)) for (let step = 0; step < 3; step++) {
      const o = M.makeOffer(p, mkt.quotes, e, mkt.spot, task.feeApr, mkt.now, step);
      if (o) offers.set(o.q.name, o);
    }
    // Checked in code, so the model can't talk its way past them.
    const problems = (o) => {
      const out = [], w = -M.worstGap(p, o, mkt.spot).gap / value * 100;
      if (o.days > task.maxDays) out.push(`locks funds for ${o.days.toFixed(1)} days, limit is ${task.maxDays}`);
      if (w > task.maxLoss) out.push(`could fall ${w.toFixed(1)}% behind waiting, limit is ${task.maxLoss}%`);
      if (!o.worthIt) out.push("premium is below the fees likely missed");
      return out;
    };
    const find = (id) => { const o = offers.get(id); if (!o) throw new Error(`Unknown offer_id: ${id}`); return o; };
    const api = {
      offers, problems, proposal: null,
      get_position() {
        log(`Read your position: ${p.usdc ? "$" + p.usdc.toLocaleString("en-US") + " USDC" : p.eth + " ETH"}, out of range`);
        return { holds: p.usdc ? { usdc: p.usdc } : { eth: p.eth }, value_usd: round(value), range_usd: [p.a, p.b],
          eth_price_usd: round(mkt.spot), today: day(mkt.now), limits: { max_lock_days: task.maxDays, max_percent_behind_waiting: task.maxLoss } };
      },
      list_offers() {
        const list = [...offers.values()];
        log(`Compared ${list.length} offers: ${list.filter((o) => !problems(o).length).length} within your limits`);
        return list.map((o) => ({ offer_id: o.q.name, promise: o.put ? "buy ETH at strike if below it" : "sell ETH at strike if above it",
          strike_usd: o.q.strike, ends: day(o.q.expiry), lock_days: round(o.days), you_collect_usd: round(o.net),
          fees_likely_missed_usd: round(o.missed), breaks_limits: problems(o) }));
      },
      stress_test({ offer_id }) {
        const o = find(offer_id), w = M.worstGap(p, o, mkt.spot);
        log(`Stress-tested $${o.q.strike.toLocaleString("en-US")} ending ${day(o.q.expiry)}: at worst ${w.gap < 0 ? "$" + Math.round(-w.gap) + " behind" : "$" + Math.round(w.gap) + " ahead of"} waiting`);
        return { offer_id, worst_vs_waiting_usd: round(w.gap), worst_at_eth_price: round(w.price),
          outcomes: [0.7, 0.85, 1, 1.15, 1.3].map((m) => { const r = M.settle(p, o, mkt.spot * m);
            return { eth_price: round(mkt.spot * m), total_with_option_usd: round(r.earn), total_waiting_usd: round(r.wait) }; }) };
      },
      propose({ action, offer_id, reason }) {
        if (action === "wait") { api.proposal = { offer: null, reason }; return { accepted: true }; }
        const o = find(offer_id), bad = problems(o);
        if (bad.length) { log(`Blocked by your limits: ${bad.join("; ")}`); throw new Error(`Rejected: ${bad.join("; ")}`); }
        api.proposal = { offer: o, reason };
        return { accepted: true };
      },
    };
    return api;
  }

  // No AI: take the highest premium that fits the limits.
  function runRules(task, log) {
    const t = createTools(task, log);
    t.get_position(); t.list_offers();
    const best = [...t.offers.values()].filter((o) => !t.problems(o).length).sort((a, b) => b.net - a.net)[0];
    if (best) { t.stress_test({ offer_id: best.q.name }); t.propose({ action: "sell_option", offer_id: best.q.name, reason: "Highest premium that fits your limits." }); }
    else t.propose({ action: "wait", reason: "No offer fits your limits right now." });
    return t.proposal;
  }

  root.AgentTools = { createTools, runRules };
  if (typeof module !== "undefined") module.exports = root.AgentTools;
})(typeof window !== "undefined" ? window : globalThis);
