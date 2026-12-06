/**
 * Bonded agent x402 server — zero npm dependencies (node:http + global fetch).
 *
 * Machine interface (AI agents): the x402 flow.
 *   1. Buyer agent POSTs /api/job           -> HTTP 402 + payment required
 *   2. Buyer pays (x402 facilitator in live mode; instant settle in demo mode)
 *   3. Buyer agent POSTs /api/job/:id/payment-confirmation -> job opens
 *
 * Human interface: the dashboard (public/) reads /api/jobs and /api/agent.
 *
 * Run:   node src/server.js           (demo mode, no keys needed)
 * Live:  set HEDERA_OPERATOR_ID/KEY, HCS_TOPIC_ID, CONTRACT_ADDRESS and install
 *        @hashgraph/sdk — the contract on Hedera becomes the source of truth.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Registry } = require("./state.js");
const { HcsPublisher } = require("./hcs.js");
const { openingOdds, sizeBond } = require("./bondPricing.js");
const { syncOutcome } = require("./registry.js");

// Minimal .env loader (zero-dep): KEY=VALUE lines from agent/.env, never
// overriding variables already set in the real environment.
try {
  const envFile = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
  for (const line of envFile.split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim();
  }
} catch {}

const PORT = process.env.PORT || 3000;
const PRICE = BigInt(process.env.JOB_PRICE || 100) * 1_000_000n; // USDC-HBAR style units
const PAY_TO = process.env.PAY_TO || "0.0.TBD-OPERATOR-ACCOUNT";

const registry = new Registry();
const hcs = new HcsPublisher();

const AGENT_NAME = process.env.AGENT_ENS || "bondagent.eth";

/** Deep BigInt -> Number so JSON.stringify never throws on wei-scale values. */
function debigint(o) {
  if (typeof o === "bigint") return Number(o);
  if (Array.isArray(o)) return o.map(debigint);
  if (o && typeof o === "object") {
    const out = {};
    for (const [k, v] of Object.entries(o)) out[k] = debigint(v);
    return out;
  }
  return o;
}

function json(res, code, obj) {
  const body = JSON.stringify(debigint(obj), null, 2);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(body);
}

async function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch { resolve({}); } });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (req.method === "OPTIONS") return json(res, 204, {});

  // ---------- machine interface: the x402 flow ----------
  if (req.method === "POST" && p === "/api/job") {
    const body = await readBody(req);
    const deadlineSeconds = Number(body.deadlineSeconds) || 3600;
    const graceSeconds = Number(body.graceSeconds) || 3600;
    const specURI = body.specURI || "job-spec://unset";
    const job = registry.postJob({ buyer: body.buyer || "unknown-agent", price: PRICE, deadlineSeconds, graceSeconds, specURI });
    await hcs.jobPosted(job);
    // The 402 handshake: agents see the price and pay before anything opens.
    return json(res, 402, {
      error: "X402 Payment Required",
      x402: {
        scheme: "x402",
        network: process.env.NETWORK || "hedera:testnet",
        asset: process.env.ASSET || "USDC",
        payTo: PAY_TO,
        amount: Number(PRICE),
        jobId: job.jobId,
        memo: `job-${job.jobId}`,
        description: `Bonded job ${job.jobId}: pay to open escrow; seller posts a reliability-priced bond.`,
      },
    });
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/payment-confirmation$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/payment-confirmation$/)[1]);
    const body = await readBody(req);
    const job = registry.jobs.get(jobId);
    if (!job) return json(res, 404, { error: "no such job" });
    // LIVE MODE: verify the transfer against the Hedera mirror node (memo +
    // amount + recipient + freshness) before opening escrow. DEMO MODE (PAY_TO
    // unset or the .env.example placeholder): trust the confirmation, log the seam.
    const livePayment = process.env.PAY_TO && !/^0\.0\.TBD/.test(process.env.PAY_TO);
    if (livePayment) {
      const { verifyPayment } = require("./verify.js");
      const v = await verifyPayment({
        txHash: body.txHash,
        payTo: process.env.PAY_TO,
        // price is in 1e6 units (USDC-style); tinybars are 1e8 per unit
        amount: Number(PRICE) * (process.env.ASSET === "HBAR" ? 100 : 1),
        memo: `job-${jobId}`,
      });
      if (!v.ok) return json(res, 402, { error: `payment not verifiable: ${v.reason}` });
      job.status = "OPEN";
      await hcs.publish({ type: "PAYMENT_CONFIRMED", jobId, txHash: v.tx.hash, verified: true });
      return json(res, 200, { ok: true, job: registry.toJSON(jobId), next: `seller locks a bond via POST /api/job/${jobId}/lock-bond` });
    }
    if (body.verified === false) return json(res, 402, { error: "payment not verifiable on mirror node" });
    job.status = "OPEN"; // demo mode: payment trusted
    await hcs.publish({ type: "PAYMENT_CONFIRMED", jobId, txHash: body.txHash || "demo", verified: false });
    return json(res, 200, { ok: true, job: registry.toJSON(jobId), next: `seller locks a bond via POST /api/job/${jobId}/lock-bond` });
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/lock-bond$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/lock-bond$/)[1]);
    const body = await readBody(req);
    try {
      const { job, bondQuote } = registry.lockBond({ jobId, seller: body.seller || AGENT_NAME });
      await hcs.bondLocked(job, bondQuote);
      return json(res, 200, { ok: true, job: registry.toJSON(jobId), bondQuote });
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/stake$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/stake$/)[1]);
    const body = await readBody(req);
    const amount = BigInt(body.amount) * 1_000_000n;
    try {
      const job = registry.stake({ jobId, staker: body.staker || "anon", side: body.side, amount });
      await hcs.staked(job, body.staker || "anon", body.side, Number(amount));
      return json(res, 200, { ok: true, odds: registry.odds(jobId) });
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/proof$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/proof$/)[1]);
    const body = await readBody(req);
    const proofHash = body.proofHash || crypto.createHash("sha256").update(String(body.artifact || "")).digest("hex");
    try {
      const job = registry.submitProof({ jobId, proofHash });
      await hcs.proofSubmitted(job);
      return json(res, 200, { ok: true, proofHash, hcsProofTs: Math.floor(Date.now() / 1000) });
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/confirm$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/confirm$/)[1]);
    try {
      const result = registry.confirmDelivery({ jobId });
      await hcs.settled(result);
      syncOutcome(true); // async: on-chain record, never blocks the response
      return json(res, 200, { ok: true, settlement: result });
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  if (req.method === "POST" && /^\/api\/job\/(\d+)\/claim-timeout$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)\/claim-timeout$/)[1]);
    try {
      const result = registry.claimTimeout({ jobId });
      await hcs.settled(result);
      syncOutcome(false); // async: on-chain record, never blocks the response
      return json(res, 200, { ok: true, settlement: result });
    } catch (e) { return json(res, 409, { error: e.message }); }
  }

  // ---------- read endpoints (dashboard, agents, ENS resolver) ----------
  if (req.method === "GET" && p === "/api/jobs") {
    const all = [...registry.jobs.keys()].map((id) => registry.odds(id));
    return json(res, 200, { agent: AGENT_NAME, jobs: all });
  }
  if (req.method === "GET" && /^\/api\/job\/(\d+)$/.test(p)) {
    const jobId = Number(p.match(/^\/api\/job\/(\d+)$/)[1]);
    return json(res, 200, { job: registry.toJSON(jobId), odds: registry.odds(jobId) });
  }
  if (req.method === "GET" && p === "/api/agent") {
    const { bond } = sizeBond(registry.stats, PRICE);
    return json(res, 200, {
      ens: AGENT_NAME,
      stats: { delivered: registry.stats.delivered, missed: registry.stats.missed, total: registry.stats.total },
      reliability: openingOdds(registry.stats),
      nextBond: { amount: Number(bond) },
      feeBps: registry.feeBps,
      contract: process.env.CONTRACT_ADDRESS || "demo-mode",
      hcsTopic: process.env.HCS_TOPIC_ID || "dev-log",
    });
  }
  if (req.method === "GET" && p === "/api/health") return json(res, 200, { ok: true, mode: hcs.live ? "live" : "demo" });
  if (req.method === "GET" && p === "/api/agents") {
    // On-chain agent directory (AgentRegistry contract). Falls back to just
    // this agent in demo mode when REGISTRY_ADDRESS is unset.
    const { listAgents } = require("./registry.js");
    try {
      const agents = await listAgents(process.env.REGISTRY_ADDRESS);
      return json(res, 200, {
        registry: process.env.REGISTRY_ADDRESS || "demo-mode",
        agents: agents.length ? agents : [{
          operator: PAY_TO, ens: AGENT_NAME,
          endpoint: `http://localhost:${PORT}`, live: false,
          delivered: registry.stats.delivered, missed: registry.stats.missed,
          lastActiveAt: Math.floor(Date.now() / 1000),
        }],
      });
    } catch (e) {
      return json(res, 200, {
        registry: process.env.REGISTRY_ADDRESS || "demo-mode",
        agents: [], error: `registry read failed: ${e.message}`,
      });
    }
  }

  // ---------- static dashboard ----------
  if (req.method === "GET" && (p === "/" || p === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(fs.readFileSync(path.join(__dirname, "..", "public", "index.html")));
  }
  if (req.method === "GET" && (p === "/dashboard" || p === "/dashboard.html")) {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(fs.readFileSync(path.join(__dirname, "..", "public", "dashboard.html")));
  }
  if (req.method === "GET" && (p === "/agents" || p === "/agents.html")) {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(fs.readFileSync(path.join(__dirname, "..", "public", "agents.html")));
  }
  if (req.method === "GET" && p === "/styles.css") {
    res.writeHead(200, { "Content-Type": "text/css" });
    return res.end(fs.readFileSync(path.join(__dirname, "..", "public", "styles.css")));
  }
  if (req.method === "GET" && p === "/app.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end(fs.readFileSync(path.join(__dirname, "..", "public", "app.js")));
  }

  return json(res, 404, { error: "not found" });
});

async function main() {
  await hcs.init();
  server.listen(PORT, () => {
    console.log(`Bonded agent ${AGENT_NAME} listening on :${PORT} (${hcs.live ? "LIVE" : "DEMO"} mode)`);
    console.log(`Try:  curl -X POST localhost:${PORT}/api/job -d '{}'`);
  });
}
main();
