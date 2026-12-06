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

module.exports = { listAgents, decodeSnapshot };
