/**
 * In-memory job registry + demo settlement.
 *
 * In LIVE mode the BondMarket contract on Hedera is the source of truth and
 * this registry is a write-through cache mirroring contract events (read via
 * the mirror node REST API). In DEMO mode (no keys) this file IS the state,
 * and settlement uses the verified core in settlement.js so the demo math is
 * byte-identical to the contract math.
 */
const { Side, newJob, settle } = require("./settlement.js");
const { sizeBond, openingOdds } = require("./bondPricing.js");

class Registry {
  constructor() {
    this.jobs = new Map();
    this.nextId = 1;
    this.stats = { delivered: 0, missed: 0, total: 0, bondTotal: 0n };
    this.feeBps = 500;
    this.treasuryGain = 0n;
  }

  postJob({ buyer, price, deadlineSeconds, specURI, graceSeconds = 3600 }) {
    const jobId = this.nextId++;
    const job = newJob({
      jobId, buyer, seller: null,
      price, bond: 0n,
      deadline: Math.floor(Date.now() / 1000) + deadlineSeconds,
      grace: graceSeconds,
      specURI,
    });
    job.stats = this.stats; // shared agent record: settle() updates the registry
    this.jobs.set(jobId, job);
    return job;
  }

  lockBond({ jobId, seller }) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "OPEN") throw new Error("job not OPEN");
    const { bond, multiplier, reliability } = sizeBond(this.stats, job.price);
    job.seller = seller;
    job.bond = bond;
    job.status = "LOCKED";
    job.bondMultiplier = multiplier;
    return { job, bondQuote: { bond, multiplier, reliability } };
  }

  stake({ jobId, staker, side, amount }) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "LOCKED") throw new Error("job not LOCKED");
    if (Math.floor(Date.now() / 1000) > job.deadline) throw new Error("deadline passed");
    if (!(side === "DELIVER" || side === "MISS")) throw new Error("bad side");
    const s = job.stakes[staker] || { [Side.DELIVER]: 0n, [Side.MISS]: 0n };
    s[side === "DELIVER" ? Side.DELIVER : Side.MISS] += BigInt(amount);
    job.stakes[staker] = s;
    job.pools[side === "DELIVER" ? Side.DELIVER : Side.MISS] += BigInt(amount);
    return job;
  }

  submitProof({ jobId, proofHash }) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "LOCKED") throw new Error("job not LOCKED");
    job.proofHash = proofHash;
    job.proofSubmitted = true;
    return job;
  }

  confirmDelivery({ jobId }) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "LOCKED") throw new Error("job not LOCKED");
    return settle(job, { outcome: "DELIVERED", feeBps: this.feeBps });
  }

  claimTimeout({ jobId }) {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "LOCKED") throw new Error("job not LOCKED");
    const now = Math.floor(Date.now() / 1000);
    if (now <= job.deadline + job.grace) throw new Error("grace window still open");
    const r = settle(job, { outcome: "MISSED", feeBps: this.feeBps });
    this.treasuryGain += r.treasuryGain;
    return r;
  }

  odds(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    const d = Number(job.pools[Side.DELIVER]);
    const m = Number(job.pools[Side.MISS]);
    const total = d + m;
    const prior = openingOdds(this.stats);
    return {
      jobId, status: job.status,
      deadline: job.deadline,
      pools: { deliver: d, miss: m },
      implied: total === 0
        ? { deliverPct: prior.deliverPct, missPct: prior.missPct }
        : { deliverPct: Math.round(d * 100 / total), missPct: Math.round(m * 100 / total) },
    };
  }

  toJSON(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return {
      jobId: job.jobId, buyer: job.buyer, seller: job.seller,
      price: Number(job.price), bond: Number(job.bond),
      deadline: job.deadline, specURI: job.specURI, status: job.status,
      proofSubmitted: !!job.proofSubmitted, proofHash: job.proofHash,
      pools: { deliver: Number(job.pools[Side.DELIVER]), miss: Number(job.pools[Side.MISS]) },
    };
  }
}

module.exports = { Registry };
