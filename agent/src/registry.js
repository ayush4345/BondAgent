/**
 * Zero-dependency read client for the AgentRegistry contract on Hedera.
 *
 * Only needs eth_call over plain fetch (no signing, no npm packages) — the
 * same rule the rest of the server follows. Writes (register / recordOutcome)
 * are operator actions done via contracts/scripts/registry-cli.js.
 *
 * snapshot() returns six flat arrays:
 *   address[] operators, string[] ensNames, string[] endpoints,
 *   uint64[] delivered, uint64[] missed, uint64[] lastActiveAt
 */

const RPC = process.env.HEDERA_RPC || "https://testnet.hashio.io/api";
const SNAPSHOT_SELECTOR = "0x9711715a"; // keccak256("snapshot()")[:4]

/** Minimal ABI decode of the snapshot() return payload. */
function decodeSnapshot(hex) {
  const buf = Buffer.from(hex.replace(/^0x/, ""), "hex");
  const word = (i) => buf.subarray(i * 32, i * 32 + 32);
  const num = (i) => BigInt("0x" + word(i).toString("hex"));

  // Head: six 32-byte offsets (relative to the start of the return data).
  const off = (k) => Number(num(k));

  const readArray = (base, read) => {
    const len = Number(num(base / 32));
    const out = [];
    for (let i = 0; i < len; i++) out.push(read(base + 32 + i * 32));
    return out;
  };

  const addrAt = (p) => "0x" + word(p / 32).subarray(12).toString("hex");
  const u64At = (p) => Number(num(p / 32));

  // string[] needs per-element inner offsets, each relative to its own
  // array data start (the section right after the array length).
  const stringArrayAt = (base) => {
    const len = Number(num(base / 32));
    const dataStart = base + 32; // where the element offsets live
    const out = [];
    for (let i = 0; i < len; i++) {
      const elemOff = Number(num((dataStart + i * 32) / 32));
      const strStart = dataStart + elemOff;
      const strLen = Number(num(strStart / 32));
      out.push(buf.subarray(strStart + 32, strStart + 32 + strLen).toString("utf8"));
    }
    return out;
  };

  const o = [off(0), off(1), off(2), off(3), off(4), off(5)];
  const operators = readArray(o[0], addrAt);
  const ens = stringArrayAt(o[1]);
  const endpoints = stringArrayAt(o[2]);
  const delivered = readArray(o[3], u64At);
  const missed = readArray(o[4], u64At);
  const lastActiveAt = readArray(o[5], u64At);

  return operators.map((op, i) => ({
    operator: op,
    ens: ens[i],
    endpoint: endpoints[i],
    delivered: delivered[i],
    missed: missed[i],
    lastActiveAt: lastActiveAt[i],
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
