/**
 * HCS publisher — the audit trail + neutral clock story.
 *
 * Every job lifecycle event is a JSON message on a Hedera Consensus Service
 * topic. LIVE mode requires the hedera npm package + operator credentials;
 * DEV mode (no keys / no package) appends the same schema to a local log so
 * the whole demo runs with zero dependencies.
 *
 * Event schema: see docs/HCS_EVENT_SCHEMA.md
 */

const DEV_LOG = process.env.HCS_DEV_LOG || "./hcs-dev.log";
const SCHEMA_VERSION = 1;

class HcsPublisher {
  constructor() {
    this.topicId = process.env.HCS_TOPIC_ID || null;
    this.client = null;
    this.live = false;
  }

  /** Lazy init: only requires the Hedera SDK when credentials exist. */
  async init() {
    const { HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, HCS_TOPIC_ID } = process.env;
    if (!HEDERA_OPERATOR_ID || !HEDERA_OPERATOR_KEY || !HCS_TOPIC_ID) {
      console.log("[hcs] DEV mode: events go to", DEV_LOG);
      return this;
    }
    try {
      const hedera = require("@hashgraph/sdk");
      this.client = hedera.Client.forTestnet()
        .setOperator(HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY);
      this.topicId = hedera.TopicId.fromString(HCS_TOPIC_ID);
      this.live = true;
      console.log("[hcs] LIVE mode: topic", HCS_TOPIC_ID);
    } catch (e) {
      console.log("[hcs] SDK not installed, falling back to DEV mode:", e.message);
    }
    return this;
  }

  /** Publish one lifecycle event. DEV mode returns a fake sequence number. */
  async publish(event) {
    const msg = JSON.stringify({
      v: SCHEMA_VERSION,
      ts: new Date().toISOString(),
      contract: process.env.CONTRACT_ADDRESS || null,
      ...event,
    });
    if (this.live) {
      const { TopicMessageSubmitTransaction } = require("@hashgraph/sdk");
      const tx = await new TopicMessageSubmitTransaction()
        .setTopicId(this.topicId)
        .setMessage(msg)
        .execute(this.client);
      const rec = await tx.getRecord(this.client);
      return { live: true, txId: String(tx.transactionId), seq: rec.topicSequenceNumber };
    }
    const fs = require("fs");
    fs.appendFileSync(DEV_LOG, msg + "\n");
    return { live: false, devLog: DEV_LOG, seq: null };
  }

  /** Convenience wrappers so call sites read like the lifecycle. */
  jobPosted(job) { return this.publish({ type: "JOB_POSTED", jobId: job.jobId, buyer: job.buyer, price: Number(job.price), deadline: job.deadline, specURI: job.specURI }); }
  bondLocked(job, quote) { return this.publish({ type: "BOND_LOCKED", jobId: job.jobId, seller: job.seller, bond: Number(job.bond), bondMultiplier: job.bondMultiplier, reliability: quote ? quote.reliability : null }); }
  staked(job, staker, side, amount) { return this.publish({ type: "STAKED", jobId: job.jobId, staker, side, amount: Number(amount) }); }
  proofSubmitted(job) { return this.publish({ type: "PROOF_SUBMITTED", jobId: job.jobId, proofHash: job.proofHash, submittedAt: Math.floor(Date.now() / 1000) }); }
  settled(result, hcsProofTs) {
    return this.publish({
      type: "SETTLED", jobId: result.jobId, outcome: result.outcome,
      fee: Number(result.fee), escrow: mapBig(result.escrow),
      market: mapBig(result.market), hcsProofTs: hcsProofTs || null,
    });
  }
}

function mapBig(o) {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) out[k] = typeof v === "bigint" ? Number(v) : v;
  return out;
}

module.exports = { HcsPublisher };
