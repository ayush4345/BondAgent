/**
 * HCS topic bootstrap — creates the agent's audit-trail topic.
 *
 *   node src/create-topic.js                 (needs @hashgraph/sdk + operator env)
 *   MIRROR only? use the portal:
 *     HEDERA testnet portal -> create topic -> copy 0.0.x into HCS_TOPIC_ID
 *
 * The topic is the agent's append-only, consensus-timestamped record.
 * Point ENS text record `bond.hcs.topic` at the returned topic ID.
 */
async function main() {
  const { HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY, HCS_MEMO } = process.env;
  if (!HEDERA_OPERATOR_ID || !HEDERA_OPERATOR_KEY) {
    console.error("Set HEDERA_OPERATOR_ID and HEDERA_OPERATOR_KEY (portal.hedera.com),");
    console.error("then: npm i @hashgraph/sdk && node src/create-topic.js");
    console.error("\nManual alternative: https://hashscan.io/testnet/topic/create or the");
    console.error("Hedera portal; put the topic ID in HCS_TOPIC_ID in .env");
    process.exit(1);
  }
  const hedera = require("@hashgraph/sdk");
  const client = hedera.Client.forTestnet().setOperator(HEDERA_OPERATOR_ID, HEDERA_OPERATOR_KEY);

  const tx = await new hedera.TopicCreateTransaction()
    .setTopicMemo(HCS_MEMO || "BondAgent reliability record — ETHGlobal Agentic Markets 2026")
    .setAdminKey(hedera.PrivateKey.fromString(HEDERA_OPERATOR_KEY).publicKey)
    .submitKey(hedera.PrivateKey.fromString(HEDERA_OPERATOR_KEY).publicKey)
    .execute(client);
  const rec = await tx.getRecord(client);
  const topicId = rec.receipt.topicId.toString();
  console.log("HCS topic created:", topicId);
  console.log("\nNext steps:");
  console.log("  1. .env: HCS_TOPIC_ID=" + topicId);
  console.log("  2. .env: PAY_TO=" + HEDERA_OPERATOR_ID + "   (x402 payments)");
  console.log("  3. node src/ens.js --show   -> bond.hcs.topic points here");
  console.log("  4. node src/server.js       -> hcs.js now publishes LIVE");
  client.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
