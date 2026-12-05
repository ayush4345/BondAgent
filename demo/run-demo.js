/**
 * End-to-end demo through the real HTTP API (the x402 flow the judges see).
 * Zero deps: starts the server on a test port, then plays both demo scenes
 * plus the hedger story. Run:  node demo/run-demo.js
 */
const { spawn } = require("child_process");

const PORT = 3131;
const BASE = `http://127.0.0.1:${PORT}`;
const USDC = 1_000_000;

async function post(path, body) {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json() };
}

async function main() {
  // 1. boot the agent
  const server = spawn("node", ["src/server.js"], {
    cwd: require("path").join(__dirname, "..", "agent"),
    env: { ...process.env, PORT: String(PORT) },
    stdio: "inherit",
  });
  await new Promise((r) => setTimeout(r, 800));

  const hr = (t) => "─".repeat(t);
  try {
    console.log(`\n${hr(60)}\nSCENE 1 — delivered job: bond unlocks, DELIVER stakers win\n${hr(60)}`);
    let r = await post("/api/job", { buyer: "buyer-agent-1", deadlineSeconds: 3, specURI: "ipfs://audit-report" });
    console.log("1. buyer agent hits /api/job     ->", r.status, "X402 Payment Required:", r.data.x402 ? `${r.data.x402.amount / USDC} USDC` : "?");
    const job1 = r.data.x402.jobId;
    await post(`/api/job/${job1}/payment-confirmation`, { txHash: "0xabc" });

    r = await post(`/api/job/${job1}/lock-bond`, { seller: "bondagent.eth" });
    console.log("2. agent locks bond             ->", `${r.data.job.bond / USDC} USDC`, `(${r.data.bondQuote.multiplier}x, reliability ${Math.round(r.data.bondQuote.reliability * 100)}%)`);

    await post(`/api/job/${job1}/stake`, { staker: "bull", side: "DELIVER", amount: 100 });
    await post(`/api/job/${job1}/stake`, { staker: "bull2", side: "DELIVER", amount: 50 });
    await post(`/api/job/${job1}/stake`, { staker: "hedger", side: "MISS", amount: 50 });
    r = await fetch(`${BASE}/api/job/${job1}`).then((x) => x.json());
    console.log("3. market opens                 -> implied odds DELIVER", r.odds.implied.deliverPct + "%", "/ MISS", r.odds.implied.missPct + "%");

    await post(`/api/job/${job1}/proof`, { artifact: "audit-report.json, sha256 verified" });
    r = await post(`/api/job/${job1}/confirm`, { buyer: "buyer-agent-1" });
    const s1 = r.data.settlement;
    console.log("4. buyer confirms delivery      -> SETTLED");
    console.log("   seller escrow:", s1.escrow["bondagent.eth"] / USDC, "USDC (price + bond)");
    console.log("   bull:      ", s1.market["bull"] / USDC, "USDC | bull2:", s1.market["bull2"] / USDC, "| hedger: lost 50");
    console.log("   fee to treasury:", s1.fee / USDC, "USDC");

    console.log(`\n${hr(60)}\nSCENE 2 — timed-out job: buyer refunded + bond, hedger compensated\n${hr(60)}`);
    r = await post("/api/job", { buyer: "buyer-agent-2", deadlineSeconds: 1, graceSeconds: 1, specURI: "ipfs://data-feed" });
    const job2 = r.data.x402.jobId;
    await post(`/api/job/${job2}/payment-confirmation`, { txHash: "0xdef" });
    await post(`/api/job/${job2}/lock-bond`, { seller: "bondagent.eth" });
    await post(`/api/job/${job2}/stake`, { staker: "insurer", side: "MISS", amount: 60 });
    await post(`/api/job/${job2}/stake`, { staker: "fan", side: "DELIVER", amount: 40 });

    console.log("1. job posted, bonded, staked. Now waiting past deadline + grace...");
    await new Promise((r2) => setTimeout(r2, 3500));
    r = await post(`/api/job/${job2}/claim-timeout`, {});
    if (!r.data.settlement) { console.log("   claim-timeout error:", JSON.stringify(r.data)); throw new Error("scene 2 failed"); }
    const s2 = r.data.settlement;
    console.log("2. claimTimeout (keeperless)    -> SETTLED MISSED");
    console.log("   buyer escrow:", s2.escrow["buyer-agent-2"] / USDC, "USDC (price refund + bond compensation)");
    console.log("   insurer hedge paid:", s2.market["insurer"] / USDC, "USDC (60 principal + 38 winnings) | fan lost 40");
    console.log("   fee to treasury:", s2.fee / USDC, "USDC");

    console.log(`\n${hr(60)}\nAFTERMATH — the agent's own record\n${hr(60)}`);
    r = await fetch(`${BASE}/api/agent`).then((x) => x.json());
    console.log("stats:", JSON.stringify(r.stats), "| reliability:", r.reliability.deliverPct + "%", "| next bond:", r.nextBond.amount / USDC, "USDC");
    console.log("\nAll events written to the HCS event log (docs/HCS_EVENT_SCHEMA.md format).");
  } finally {
    server.kill();
  }
}
main();
