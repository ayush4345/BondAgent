/**
 * ENS records manager — the ENS-track evidence.
 *
 * The agent's ENS name (e.g. bondagent.eth) carries its trust profile:
 *   com.avtar.bondagent-style text records pointing at the contract, the
 *   HCS topic, and the current reliability numbers, resolvable by any
 *   buyer/staker BEFORE paying (see docs/ENS.md).
 *
 * Modes:
 *   node src/ens.js --show          print the record set (dry-run, no chain)
 *   node src/ens.js --apply         write records (needs ethers + ENS_PRIVATE_KEY
 *                                   + ENS_RPC; Sepolia first, ENSv2 later)
 * Live requires: npm i ethers  (lazy-imported, so demo mode stays zero-dep)
 */
const { reliability, sizeBond } = require("./bondPricing.js");
const { openingOdds } = require("./bondPricing.js");

function buildRecords({ ens, contractAddress, hcsTopic, stats, price }) {
  const rel = reliability(stats);
  const odds = openingOdds(stats);
  return {
    // ENS text records (keys we define; keep names stable, they're the API)
    "bond.contract": contractAddress || "not-deployed",
    "bond.hcs.topic": hcsTopic || "dev-log",
    "bond.reliability.pct": String(Math.round(rel * 100)),
    "bond.reliability.delivered": String(stats.delivered),
    "bond.reliability.missed": String(stats.missed),
    "bond.next.bond.usdc": String(sizeBond(stats, BigInt(price)).bond),
    "bond.market.fee.bps": "500",
    "bond.ethglobal.track": "agentic-markets-2026",
    // standard records
    url: "https://bondagent.example",
    "com.twitter": "",
    avatar: "",
    // human-readable summary for resolvers that just show one value
    "bond.summary": `delivered ${stats.delivered}/${stats.delivered + stats.missed}, reliability ${odds.deliverPct}%, bonded market on Hedera`,
  };
}

async function main() {
  const mode = process.argv[2] || "--show";
  const ens = process.env.AGENT_ENS || "bondagent.eth";
  const records = buildRecords({
    ens,
    contractAddress: process.env.CONTRACT_ADDRESS,
    hcsTopic: process.env.HCS_TOPIC_ID,
    stats: { delivered: 0, missed: 0, total: 0, bondTotal: 0n },
    price: process.env.JOB_PRICE || "100",
  });

  console.log(`\nENS records for ${ens}\n`);
  for (const [k, v] of Object.entries(records)) {
    if (!["url", "com.twitter", "avatar"].includes(k)) console.log(`  ${k.padEnd(28)} ${v}`);
  }

  if (mode === "--apply") {
    const { ENS_PRIVATE_KEY, ENS_RPC } = process.env;
    if (!ENS_PRIVATE_KEY || !ENS_RPC) {
      console.error("\n--apply needs ENS_PRIVATE_KEY and ENS_RPC in .env (Sepolia first).");
      process.exit(1);
    }
    try {
      const ethers = require("ethers");
      const provider = new ethers.JsonRpcProvider(ENS_RPC);
      const wallet = new ethers.Wallet(ENS_PRIVATE_KEY, provider);
      const registry = await provider.resolveName(ens).catch(() => null);
      console.log("\nApplying records via PublicResolver.setText (one tx per key).");
      const resolver = await provider.getResolver(ens);
      if (!resolver) { console.error("No resolver set for " + ens); process.exit(1); }
      for (const [key, value] of Object.entries(records)) {
        if (!value || ["url", "com.twitter", "avatar"].includes(key)) continue;
        const tx = await resolver.setText(ens, key, value);
        await tx.wait();
        console.log("  set", key, "=", value, "(", tx.hash.slice(0, 18) + "…)");
      }
      console.log("\nDone. Verify: https://app.ens.domains/" + ens);
    } catch (e) {
      console.error("\nethers not installed or chain error:", e.message);
      console.error("Live mode: npm i ethers");
      process.exit(1);
    }
  } else {
    console.log("\nDry-run only. Apply with: node src/ens.js --apply (needs ENS_PRIVATE_KEY/ENS_RPC)");
  }
}

if (require.main === module) main();
module.exports = { buildRecords };
