/**
 * Unit tests for the mirror-node payment verifier. Plain node, no framework:
 *   node demo/verify.test.js
 * Injects a fake fetch so no network is needed.
 */
const { verifyPayment } = require("../agent/src/verify.js");

// Mirror-node style consensus timestamps: epoch seconds + nanos fraction.
const NOW_TS = `${Math.floor(Date.now() / 1000)}.123456789`;
let pass = 0, fail = 0;
const assert = (name, cond, detail) => {
  if (cond) { pass++; console.log("  ok  ", name); }
  else { fail++; console.log("  FAIL", name, detail || ""); }
};

function mockMirrorTx(overrides = {}) {
  const {
    account = "0.0.4242",
    amount = 100_000_000,
    memo = "job-1",
    ts = NOW_TS,
    status = 200,
  } = overrides;
  const fetchImpl = async (url) => {
    const hash = url.split("/").pop();
    return {
      ok: status === 200,
      json: async () => ({
        transactions: [
          {
            transaction_id: `0.0.1-${hash}@1.1`,
            consensus_timestamp: ts,
            memo,
            transfers: [{ account, amount }],
          },
        ],
      }),
    };
  };
  return fetchImpl;
}

async function main() {
  const claim = { txHash: "abc123", payTo: "0.0.4242", amount: 100_000_000, memo: "job-1" };

  console.log("\nverifyPayment (mirror node)");
  let r = await verifyPayment(claim, { fetch: mockMirrorTx() });
  assert("valid payment accepted", r.ok, JSON.stringify(r));

  r = await verifyPayment({ ...claim, memo: "job-999" }, { fetch: mockMirrorTx() });
  assert("wrong memo rejected", !r.ok && r.reason.includes("memo"), r.reason);

  r = await verifyPayment({ ...claim, payTo: "0.0.666" }, { fetch: mockMirrorTx() });
  assert("wrong recipient rejected", !r.ok && /no transfer/.test(r.reason), r.reason);

  r = await verifyPayment({ ...claim, amount: 999_999_999 }, { fetch: mockMirrorTx() });
  assert("insufficient amount rejected", !r.ok && /no transfer/.test(r.reason), r.reason);

  const staleTs = `${Math.floor((Date.now() - 7200_000) / 1000)}.000000000`;
  r = await verifyPayment(claim, { fetch: mockMirrorTx({ ts: staleTs }) });
  assert("stale payment rejected (replay guard)", !r.ok && /too old/.test(r.reason), r.reason);

  r = await verifyPayment(claim, { fetch: mockMirrorTx({ status: 404 }) });
  assert("unknown tx rejected", !r.ok && /not found/.test(r.reason), r.reason);

  r = await verifyPayment({ txHash: null }, { fetch: mockMirrorTx() });
  assert("incomplete claim rejected", !r.ok && /incomplete/.test(r.reason), r.reason);

  r = await verifyPayment(
    { ...claim, payTo: "0x0000000000000000000000000000000000001092" }, // evm form of 0.0.4242
    { fetch: mockMirrorTx() }
  );
  assert("evm-form recipient NOT naively matched (needs evm->hedera resolution)", !r.ok);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main();
