/**
 * Settlement core — single source of truth for the parimutuel reliability market.
 * The Solidity BondMarket.sol is a direct transcription of this logic.
 * Used by: demo/sim.js (local), agent/src/server.js (live quoting + mirror checks).
 */

const Side = { DELIVER: 0, MISS: 1 };

function newJob({ jobId, buyer, seller, price, bond, deadline, grace = 3600, specURI }) {
  return {
    jobId, buyer, seller, price, bond,
    deadline,                    // unix seconds
    grace,                       // confirm window after deadline (matches contract defaultGrace)
    specURI,                     // what is being delivered
    status: "OPEN",              // OPEN -> LOCKED -> DELIVERED | MISSED -> SETTLED
    proofHash: null,             // HCS message hash of the delivery proof
    confirmedAt: null,
    pools: { [Side.DELIVER]: 0n, [Side.MISS]: 0n },
    stakes: {},                  // staker -> { [side]: amount }
    stats: { delivered: 0, missed: 0, total: 0, bondTotal: 0n },
  };
}

/** Parimutuel payout math for one side winning.
 *  Winners keep principal; the losing pool is split pro-rata minus feeBps on winnings.
 *  Edge cases: no losers -> principal back, no fee. No winners -> losing pool to treasury.
 */
function payouts(job, winningSide, feeBps) {
  const W = job.pools[winningSide];
  const L = job.pools[1 - winningSide];
  if (W === 0n && L === 0n) return { payouts: {}, fee: 0n, treasury: 0n };

  if (L === 0n) {
    // No losers: everyone takes principal back.
    const out = {};
    for (const [who, s] of Object.entries(job.stakes)) {
      const amt = s[winningSide] || 0n;
      if (amt > 0n) out[who] = amt;
    }
    return { payouts: out, fee: 0n, treasury: 0n };
  }

  if (W === 0n) {
    // No winners: losing pool goes to the protocol treasury.
    return { payouts: {}, fee: 0n, treasury: L };
  }

  const fee = (L * BigInt(feeBps)) / 10000n;
  const prize = L - fee;
  const out = {};
  for (const [who, s] of Object.entries(job.stakes)) {
    const amt = s[winningSide] || 0n;
    if (amt > 0n) out[who] = amt + (amt * prize) / W; // principal + pro-rata share
  }
  return { payouts: out, fee, treasury: 0n };
}

/** Resolve a job. Returns the full settlement: who gets what, and new agent stats. */
function settle(job, { outcome, feeBps, treasury }) {
  if (job.status === "DELIVERED" || job.status === "MISSED" || job.status === "SETTLED")
    throw new Error(`job ${job.jobId} already resolved (${job.status})`);

  const winningSide = outcome === "DELIVERED" ? Side.DELIVER : Side.MISS;
  const { payouts: marketPayouts, fee, treasury: orphanPool } = payouts(job, winningSide, feeBps);

  const result = {
    jobId: job.jobId,
    outcome,
    escrow: {},      // principal flows
    market: marketPayouts,
    fee,
    treasuryGain: fee + orphanPool, // fees + pools with no winners side
  };

  if (outcome === "DELIVERED") {
    // Seller earns the price, bond unlocks.
    result.escrow[job.seller] = job.price + job.bond;
    job.stats.delivered += 1;
  } else {
    // Buyer is refunded price AND compensated with the bond.
    result.escrow[job.buyer] = job.price + job.bond;
    job.stats.missed += 1;
  }
  job.stats.total += 1;
  job.status = "SETTLED";
  return result;
}

module.exports = { Side, newJob, payouts, settle };
