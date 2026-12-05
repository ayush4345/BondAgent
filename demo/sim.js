/**
 * Offline simulation of the two demo scenes + settlement edge cases.
 * Runs with plain node (no deps):  node demo/sim.js
 * The Solidity test suite (contracts/test/) must mirror these numbers.
 */
const { Side, newJob, payouts, settle } = require("../agent/src/settlement.js");
const { sizeBond, openingOdds } = require("../agent/src/bondPricing.js");

const USDC = (n) => BigInt(Math.round(n * 1_000_000)); // 6 decimals like USDC-HTS
let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? " :: " + detail : ""}`); }
}
function eq(a, b) { return a === b; }

// ---------- Scene 1: delivered job ----------
console.log("\nScene 1: DELIVERED (bond unlocks, DELIVER stakers win)");
{
  const job = newJob({
    jobId: 1, buyer: "buyer", seller: "agent.eth",
    price: USDC(100), bond: USDC(300), deadline: 1_000_000,
    specURI: "ipfs://job-spec-1",
  });
  job.status = "LOCKED";
  // stakers
  job.stakes["hedger"] = { [Side.DELIVER]: 0n, [Side.MISS]: USDC(50) };
  job.pools[Side.MISS] += USDC(50);
  job.stakes["bull"] = { [Side.DELIVER]: USDC(100), [Side.MISS]: 0n };
  job.pools[Side.DELIVER] += USDC(100);
  job.stakes["bull2"] = { [Side.DELIVER]: USDC(50), [Side.MISS]: 0n };
  job.pools[Side.DELIVER] += USDC(50);

  const r = settle(job, { outcome: "DELIVERED", feeBps: 500 }); // 5% fee on winnings

  assert("seller gets price + bond", eq(r.escrow["agent.eth"], USDC(400)), String(r.escrow["agent.eth"]));
  // MISS pool 50 USDC, fee 5% = 2.5 USDC, prize 47.5 split 2:1 (bull 100, bull2 50)
  assert("fee is 2.5 USDC", eq(r.fee, USDC(2.5) ), String(r.fee));
  const bullWin = USDC(100) + USDC(47.5) * 100n / 150n;
  const bull2Win = USDC(50) + USDC(47.5) * 50n / 150n;
  assert("bull paid out (100 + 31.666)", eq(r.market["bull"], bullWin), String(r.market["bull"]));
  assert("bull2 paid out (50 + 15.833)", eq(r.market["bull2"], bull2Win), String(r.market["bull2"]));
  assert("hedger loses 50 stake", eq(r.market["hedger"], undefined) && !(job.stakes["hedger"][Side.DELIVER] > 0n), "");
  assert("agent stats delivered=1", job.stats.delivered === 1 && job.stats.total === 1, "");
  assert("job status SETTLED", job.status === "SETTLED", job.status);
  assert("payouts conserve: pools+prize == payouts sum",
    (() => {
      const sum = Object.values(r.market).reduce((a, b) => a + b, 0n);
      const expect = job.pools[Side.DELIVER] + (job.pools[Side.MISS] - r.fee);
      // integer division truncates: allow 1 unit of dust per winner (swept to treasury in Solidity)
      return expect - sum <= BigInt(Object.keys(r.market).length);
    })(), "");
}

// ---------- Scene 2: timed-out job ----------
console.log("\nScene 2: MISSED (buyer refunded + bond, MISS stakers win)");
{
  const job = newJob({
    jobId: 2, buyer: "buyer2", seller: "agent.eth",
    price: USDC(100), bond: USDC(300), deadline: 2_000_000,
    specURI: "ipfs://job-spec-2",
  });
  job.status = "LOCKED";
  job.stakes["insurer"] = { [Side.DELIVER]: 0n, [Side.MISS]: USDC(60) };
  job.pools[Side.MISS] += USDC(60);
  job.stakes["fan"] = { [Side.DELIVER]: USDC(40), [Side.MISS]: 0n };
  job.pools[Side.DELIVER] += USDC(40);

  const r = settle(job, { outcome: "MISSED", feeBps: 500 });

  assert("buyer refunded price + bond", eq(r.escrow["buyer2"], USDC(400)), String(r.escrow["buyer2"]));
  // DELIVER pool 40, fee 2, prize 38 -> insurer gets 60 + 38
  assert("fee is 2 USDC", eq(r.fee, USDC(2)), String(r.fee));
  assert("insurer hedged: 60 + 38", eq(r.market["insurer"], USDC(98)), String(r.market["insurer"]));
  assert("fan loses 40", eq(r.market["fan"], undefined), "");
  assert("stats missed=1", job.stats.missed === 1, "");
}

// ---------- Edge cases ----------
console.log("\nEdge cases");
{
  // No losers: DELIVER side only
  const j = newJob({ jobId: 3, buyer: "b", seller: "s", price: USDC(10), bond: USDC(20), deadline: 1, specURI: "x" });
  j.stakes["only"] = { [Side.DELIVER]: USDC(30), [Side.MISS]: 0n };
  j.pools[Side.DELIVER] = USDC(30);
  const r = settle(j, { outcome: "DELIVERED", feeBps: 500 });
  assert("no losers -> principal back, no fee", eq(r.market["only"], USDC(30)) && eq(r.fee, 0n), "");

  const j2 = newJob({ jobId: 4, buyer: "b", seller: "s", price: USDC(10), bond: USDC(20), deadline: 1, specURI: "x" });
  j2.stakes["only"] = { [Side.DELIVER]: 0n, [Side.MISS]: USDC(30) };
  j2.pools[Side.MISS] = USDC(30);
  const r2 = settle(j2, { outcome: "DELIVERED", feeBps: 500 });
  assert("no winners -> losing pool to treasury", eq(r2.treasuryGain, USDC(30)) && Object.keys(r2.market).length === 0, "");

  // double settle must throw
  let threw = false;
  try { settle(j2, { outcome: "MISSED", feeBps: 500 }); } catch { threw = true; }
  assert("double settlement rejected", threw, "");

  // empty market on a delivered job
  const j3 = newJob({ jobId: 5, buyer: "b", seller: "s", price: USDC(10), bond: USDC(20), deadline: 1, specURI: "x" });
  const r3 = settle(j3, { outcome: "DELIVERED", feeBps: 500 });
  assert("empty pools settle cleanly", eq(r3.escrow["s"], USDC(30)) && Object.keys(r3.market).length === 0, "");
}

// ---------- Bond pricing ----------
console.log("\nBond pricing (smart agent sizes its own collateral)");
{
  const fresh = { delivered: 0, missed: 0, total: 0, bondTotal: 0n };
  const p0 = sizeBond(fresh, USDC(100));
  assert("new agent: 3x bond (rel 0.5)", eq(p0.bond, USDC(300)), `${p0.multiplier}`);

  const good = { delivered: 9, missed: 1, total: 10, bondTotal: 0n };
  const p1 = sizeBond(good, USDC(100));
  assert("90% reliable: 2.2x bond", eq(p1.bond, USDC(220)), `${p1.multiplier}`);

  const bad = { delivered: 2, missed: 8, total: 10, bondTotal: 0n };
  const p2 = sizeBond(bad, USDC(100));
  assert("20% reliable: 3.6x bond", eq(p2.bond, USDC(360)), `${p2.multiplier}`);

  const terrible = { delivered: 0, missed: 10, total: 10, bondTotal: 0n };
  const p3 = sizeBond(terrible, USDC(100));
  assert("0% reliable: 4x bond", eq(p3.bond, USDC(400)), `${p3.multiplier}`);

  const odds = openingOdds(good);
  assert("opening odds 90/10", odds.deliverPct === 90 && odds.missPct === 10, JSON.stringify(odds));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
