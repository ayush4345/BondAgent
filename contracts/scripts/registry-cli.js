/**
 * AgentRegistry CLI — deploy and operate the on-chain agent directory.
 *
 *   HEDERA_PRIVATE_KEY=0x... node scripts/registry-cli.js deploy
 *   HEDERA_PRIVATE_KEY=0x... node scripts/registry-cli.js register <ens> <endpoint>
 *   HEDERA_PRIVATE_KEY=0x... node scripts/registry-cli.js outcome <true|false>
 *   HEDERA_PRIVATE_KEY=0x... node scripts/registry-cli.js endpoint <url>
 *   node scripts/registry-cli.js list [registryAddress]
 *
 * Reads REGISTRY_ADDRESS from ../agent/.env automatically after the first
 * deploy, so register/outcome/list need no address argument.
 */
const { ethers } = require("ethers");
const path = require("path");
const fs = require("fs");

const RPC = process.env.HEDERA_RPC || "https://testnet.hashio.io/api";
const PK = process.env.HEDERA_PRIVATE_KEY;
if (!PK) { console.error("Set HEDERA_PRIVATE_KEY"); process.exit(1); }

const provider = new ethers.JsonRpcProvider(RPC, 296, { staticNetwork: true });
const wallet = new ethers.Wallet(PK, provider);

const ART = JSON.parse(fs.readFileSync(
  path.join(__dirname, "..", "artifacts", "contracts", "AgentRegistry.sol", "AgentRegistry.json"),
  "utf8"
));

const ENV_PATH = path.join(__dirname, "..", "..", "agent", ".env");

function readRegistryAddress(arg) {
  if (arg) return arg;
  try {
    const m = fs.readFileSync(ENV_PATH, "utf8").match(/^REGISTRY_ADDRESS=(.*)$/m);
    if (m) return m[1].trim();
  } catch {}
  console.error("No registry address: pass it as an argument or set REGISTRY_ADDRESS in agent/.env");
  process.exit(1);
}

let nonce = 0;
let gasPrice = 0n;

async function sendTx(tx, gasLimit) {
  if (!gasPrice) gasPrice = (await provider.getFeeData()).gasPrice || 1_800_000_000_000n;
  const signed = await wallet.signTransaction({
    ...tx, nonce: nonce++, chainId: 296, gasLimit: gasLimit || 800_000, gasPrice, type: 0,
  });
  const hash = await provider.send("eth_sendRawTransaction", [signed]);
  console.log("  tx:", hash);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const rc = await provider.getTransactionReceipt(hash).catch(() => null);
    if (rc) {
      if (rc.status !== 1) throw new Error(`tx failed: ${hash}`);
      return rc;
    }
  }
  throw new Error(`tx timeout: ${hash}`);
}

function saveEnv(address) {
  let env = "";
  try { env = fs.readFileSync(ENV_PATH, "utf8"); } catch {}
  if (/^REGISTRY_ADDRESS=/m.test(env)) {
    env = env.replace(/^REGISTRY_ADDRESS=.*$/m, `REGISTRY_ADDRESS=${address}`);
  } else {
    env = env.trimEnd() + `\nREGISTRY_ADDRESS=${address}\n`;
  }
  fs.writeFileSync(ENV_PATH, env);
  console.log("saved REGISTRY_ADDRESS to agent/.env");
}

async function main() {
  const cmd = process.argv[2];
  console.log("Operator:", wallet.address);

  if (cmd === "deploy") {
    nonce = await provider.getTransactionCount(wallet.address, "pending");
    const factory = new ethers.ContractFactory(ART.abi, ART.bytecode, wallet);
    // Two testnet quirks (observed today, see size-probe):
    //  - contract-creation txs need a 15M gasLimit to clear precheck.
    //  - initcode between ~2KB and ~5.2KB dies in a precheck dead zone;
    //    padding past ~5.2KB forces the relay's HFS file-chunking path,
    //    which works. The padding is unreachable (constructor RETURNs first).
    const padded = ART.bytecode + "00".repeat(4096);
    const rc = await sendTx({ data: padded }, 15_000_000);
    console.log("AgentRegistry:", rc.contractAddress);
    saveEnv(rc.contractAddress);
    return;
  }

  const addr = cmd === "list" ? readRegistryAddress(process.argv[3]) : readRegistryAddress(null);
  const reg = new ethers.Contract(addr, ART.abi, wallet);
  const b32 = (s) => {
    if (Buffer.byteLength(s) > 32) throw new Error(`"${s}" is longer than 32 bytes`);
    return ethers.encodeBytes32String(s);
  };

  if (cmd === "register") {
    const [ens, endpoint] = process.argv.slice(3);
    if (!ens || !endpoint) { console.error("usage: register <ens> <endpoint>"); process.exit(1); }
    nonce = await provider.getTransactionCount(wallet.address, "pending");
    await sendTx(await reg.register.populateTransaction(b32(ens), b32(endpoint)), 2_000_000);
    console.log(`registered ${ens} -> ${endpoint}`);
    return;
  }

  if (cmd === "outcome") {
    const d = process.argv[3] === "true";
    nonce = await provider.getTransactionCount(wallet.address, "pending");
    await sendTx(await reg.recordOutcome.populateTransaction(d), 2_000_000);
    console.log("recorded", d ? "DELIVERED" : "MISSED");
    return;
  }

  if (cmd === "endpoint") {
    const url = process.argv[3];
    nonce = await provider.getTransactionCount(wallet.address, "pending");
    await sendTx(await reg.updateEndpoint.populateTransaction(b32(url)), 2_000_000);
    console.log("endpoint updated");
    return;
  }

  if (cmd === "list") {
    const s = await reg.snapshot();
    for (let i = 0; i < s.operators.length; i++) {
      const txt = (b) => { try { return ethers.decodeBytes32String(b); } catch { return "?"; } };
      console.log(`${txt(s.ensNames[i])}  ${s.operators[i]}  ${txt(s.endpoints[i])}`);
      console.log(`  delivered=${s.delivered[i]} missed=${s.missed[i]} lastActive=${new Date(Number(s.lastActiveAt[i]) * 1000).toISOString()}`);
    }
    return;
  }

  console.error("commands: deploy | register <ens> <endpoint> | outcome <true|false> | endpoint <url> | list [addr]");
  process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
