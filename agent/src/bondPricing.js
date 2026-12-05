/**
 * Bond sizing — the "smart agent" logic for the Hedera Smartest DeFi Agent track.
 * The agent prices its own collateral from its own on-chain record:
 * a less reliable agent must post a bigger bond to win the same trust.
 */

const DEFAULT_RELIABILITY = 0.5; // new agent: no history, mid prior

function reliability(stats) {
  const { delivered, missed } = stats;
  const n = delivered + missed;
  if (n === 0) return DEFAULT_RELIABILITY;
  return delivered / n;
}

/** bond = price * (base + risk * (1 - rel)), capped at capMult.
 *  base 2.0: even a perfect agent posts 2x skin in the game.
 *  risk 2.0: at rel=0.5 -> 3x, at rel=0 -> 4x, at rel=1 -> 2x.
 */
function sizeBond(stats, price, { base = 2.0, risk = 2.0, cap = 4.0 } = {}) {
  const rel = reliability(stats);
  const mult = Math.min(base + risk * (1 - rel), cap);
  return { bond: BigInt(Math.round(Number(price) * mult)), multiplier: mult, reliability: rel };
}

/** Suggested parimutuel quote shown in the UI before pools move: prior odds. */
function openingOdds(stats) {
  const rel = reliability(stats);
  return { deliverPct: Math.round(rel * 100), missPct: Math.round((1 - rel) * 100) };
}

module.exports = { reliability, sizeBond, openingOdds, DEFAULT_RELIABILITY };
