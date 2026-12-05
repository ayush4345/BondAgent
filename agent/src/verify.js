/**
 * Mirror-node payment verification (live mode).
 *
 * Closes the "payment verification seam" from KNOWN_LIMITATIONS.md:
 * a payment-confirmation is only accepted if a real Hedera transfer
 * exists on the mirror node with the right recipient, amount and memo.
 *
 * Zero-dep: uses global fetch against the mirror node REST API.
 * `deps.fetch` is injectable for tests (demo/verify.test.js).
 */

const DEFAULT_MIRROR = process.env.MIRROR_NODE || "https://testnet.mirrornode.hedera.com";

/**
 * Verify a payment claim for a job.
 * @param {object} claim { txHash, payTo, amount, memo }
 * @param {object} opts  { mirror, fetch, windowSeconds }
 *   - windowSeconds: how far back to search (default 1 hour)
 *   - expectedToken: "HBAR" or a token address; HBAR amounts are in tinybars
 * @returns {Promise<{ok: boolean, reason: string, tx?: object}>}
 */
async function verifyPayment(claim, opts = {}) {
  const doFetch = opts.fetch || fetch;
  const mirror = opts.mirror || DEFAULT_MIRROR;
  const windowSeconds = opts.windowSeconds || 3600;
  const { txHash, payTo, amount, memo, expectedToken = "HBAR" } = claim;
  const fail = (reason) => ({ ok: false, reason });

  if (!txHash || !payTo || !amount) return fail("incomplete claim");

  const normalize = (a) => String(a).replace(/^0x/, "").toLowerCase();

  // 1. Fetch the transaction by hash.
  let tx;
  try {
    const r = await doFetch(`${mirror}/api/v1/transactions/${normalize(txHash)}`);
    if (!r.ok) return fail(`tx ${txHash} not found on mirror node`);
    const body = await r.json();
    tx = body.transactions && body.transactions[0];
    if (!tx) return fail("empty tx response");
  } catch (e) {
    return fail(`mirror node unreachable: ${e.message}`);
  }

  // 2. Freshness: paid inside the window (no replaying old transfers).
  // Mirror node consensus timestamps are epoch seconds with nanos
  // ("1733200000.123456789"), not ISO strings.
  const paidAt = parseMirrorTs(tx.consensus_timestamp);
  if (!Number.isFinite(paidAt)) return fail("no consensus timestamp");
  if (Date.now() - paidAt > windowSeconds * 1000)
    return fail(`payment too old (${tx.consensus_timestamp})`);

  // 3. Recipient, amount, memo on the transfers list.
  const wanted = normalize(payTo);
  const tinybarAmount = BigInt(amount);
  const transfers = tx.transfers || [];
  const hit = transfers.find(
    (t) =>
      normalize(t.account) === wanted &&
      BigInt(t.amount) >= tinybarAmount &&
      (memo ? tx.memo === memo : true) // memo lives on the tx, not the transfer
  );
  if (!hit) {
    return fail(
      memo && tx.memo !== memo
        ? `memo mismatch: want "${memo}" got "${tx.memo}"`
        : `no transfer of >= ${amount} tinybars to ${payTo}`
    );
  }
  if (memo && tx.memo !== memo) return fail(`memo mismatch: "${tx.memo}"`);

  return {
    ok: true,
    tx: {
      hash: tx.transaction_id,
      consensusTs: tx.consensus_timestamp,
      paidTo: hit.account,
      amount: hit.amount,
    },
  };
}

/** Mirror-node timestamp "1733200000.123456789" -> epoch ms (NaN if garbage). */
function parseMirrorTs(ts) {
  if (typeof ts !== "string") return NaN;
  if (ts.includes("T")) return Date.parse(ts); // tolerate ISO in dev mocks
  const [secs, nanos = "0"] = ts.split(".");
  const s = Number(secs);
  if (!Number.isFinite(s)) return NaN;
  return s * 1000 + Number(nanos) / 1e6;
}

/** Token version (USDC-HTS): verify an allowance/transfer record instead. */
async function verifyTokenPayment(claim, opts = {}) {
  const doFetch = opts.fetch || fetch;
  const mirror = opts.mirror || DEFAULT_MIRROR;
  const { txHash, payTo, amount, tokenId } = claim;
  const fail = (reason) => ({ ok: false, reason });
  if (!tokenId) return fail("token payment needs tokenId");

  let tx;
  try {
    const r = await doFetch(`${mirror}/api/v1/transactions/${String(txHash).replace(/^0x/, "")}`);
    if (!r.ok) return fail(`tx ${txHash} not found`);
    const body = await r.json();
    tx = body.transactions && body.transactions[0];
    if (!tx) return fail("empty tx response");
  } catch (e) {
    return fail(`mirror node unreachable: ${e.message}`);
  }

  const wanted = String(payTo).replace(/^0x/, "").toLowerCase();
  const tokenTransfers = tx.token_transfers || [];
  const hit = tokenTransfers.find(
    (t) => String(t.token_id) === String(tokenId) &&
      String(t.account).toLowerCase() === wanted &&
      BigInt(t.amount) >= BigInt(amount)
  );
  if (!hit) return fail(`no token transfer of >= ${amount} units of ${tokenId} to ${payTo}`);
  return { ok: true, tx: { hash: tx.transaction_id, consensusTs: tx.consensus_timestamp, amount: hit.amount } };
}

module.exports = { verifyPayment, verifyTokenPayment, DEFAULT_MIRROR };
