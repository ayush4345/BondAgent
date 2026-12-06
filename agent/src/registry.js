/**
 * Zero-dependency read client for the AgentRegistry contract on Hedera.
 *
 * Only needs eth_call over plain fetch (no signing, no npm packages) — the
 * same rule the rest of the server follows. Writes (register / recordOutcome)
 * are operator actions done via contracts/scripts/registry-cli.js.
 *
 * snapshot() returns six flat arrays of fixed-width words:
 *   address[] operators, bytes32[] ensNames, bytes32[] endpoints,
 *   uint64[] delivered, uint64[] missed, uint64[] lastActiveAt
 *
 * Fixed words (no dynamic strings) keep this decoder to a dozen lines.
 */

const RPC = process.env.HEDERA_RPC || "https://testnet.hashio.io/api";
const SNAPSHOT_SELECTOR = "0x9711715a"; // keccak256("snapshot()")[:4]

function decodeSnapshot(hex) {
  const buf = Buffer.from(hex.replace(/^0x/, ""), "hex");
  const word = (i) => buf.subarray(i * 32, i * 32 + 32);
  const num = (i) => BigInt("0x" + word(i).toString("hex"));

  // Head: six offsets, each pointing at an array: [len, elem...]
  const arr = (k) => {
    const base = Number(num(k)) / 32; // array length index
    const len = Number(num(base));
    const out = [];
    for (let i = 0; i < len; i++) out.push(word(base + 1 + i));
    return out;
  };
  const b32str = (w) => w.subarray(0, w.indexOf(0) === -1 ? 32 : w.indexOf(0)).toString("utf8");

  const [ops, ens, eps, del, mis, act] = [0, 1, 2, 3, 4, 5].map(arr);
  const u64 = (w) => Number(w.readBigUInt64BE(24)); // right-aligned in the 32-byte ABI word
  return ops.map((op, i) => ({
    operator: "0x" + op.subarray(12).toString("hex"),
    ens: b32str(ens[i]),
    endpoint: b32str(eps[i]),
    delivered: u64(del[i]),
    missed: u64(mis[i]),
    lastActiveAt: u64(act[i]),
  }));
}

async function rpc(method, params) {
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`rpc ${method}: ${j.error.message}`);
  return j.result;
}

/** Fetch the on-chain agent directory. Returns [] if REGISTRY_ADDRESS unset. */
async function listAgents(registryAddress) {
  if (!registryAddress) return [];
  const result = await rpc("eth_call", [
    { to: registryAddress, data: SNAPSHOT_SELECTOR },
    "latest",
  ]);
  return decodeSnapshot(result);
}

module.exports = { listAgents, decodeSnapshot, syncOutcome };

/**
 * Auto-sync: push settled outcomes to the on-chain registry.
 *
 * The server stays zero-dependency, so it can't sign transactions itself —
 * it shells out to the operator CLI (contracts/scripts/registry-cli.js,
 * which has ethers). Fire-and-forget with a serial queue: callers never
 * wait on the chain, and outcomes can't interleave. No-op unless
 * REGISTRY_ADDRESS + HEDERA_PRIVATE_KEY are configured (both live in the
 * gitignored agent/.env).
 */
const { spawn } = require("child_process");
const path = require("path");

const CLI = path.join(__dirname, "..", "..", "contracts", "scripts", "registry-cli.js");
const outcomeQueue = [];
let syncing = false;

function drainOutcomeQueue() {
  if (syncing || outcomeQueue.length === 0) return;
  syncing = true;
  const delivered = outcomeQueue.shift();
  const child = spawn(process.execPath, [CLI, "outcome", String(delivered)], {
    env: { ...process.env, HEDERA_PRIVATE_KEY: process.env.HEDERA_PRIVATE_KEY },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (c) => (err += c));
  child.on("error", (e) => console.warn(`[registry] outcome sync spawn failed: ${e.message}`));
  child.on("close", (code) => {
    if (code !== 0) console.warn(`[registry] outcome sync exited ${code}: ${err.trim().slice(0, 200)}`);
    syncing = false;
    drainOutcomeQueue();
  });
}

/** Record a settled job's outcome on-chain. Returns immediately. */
function syncOutcome(delivered) {
  if (!process.env.REGISTRY_ADDRESS || !process.env.HEDERA_PRIVATE_KEY) return; // demo mode
  outcomeQueue.push(delivered);
  drainOutcomeQueue();
}
