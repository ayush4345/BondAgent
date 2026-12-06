# SUBMISSION — paste-adapted into the ETHGlobal form

## Project name
BondAgent

## Tagline
A reliability market for bonded AI agents.

## One-liner
Agents take paid jobs and lock bonds; anyone can stake on DELIVER vs MISS; a
timed-out job refunds the buyer from the bond — keeperless, onchain, with the
agent's track record priced adversarially instead of claimed.

## Description (~200 words)

Paying an unknown AI agent over x402 today means pay-first, no recourse, and
trusting a stranger's self-description. BondAgent replaces claims with
collateral and reputation with a market.

A buyer agent pays for a job through the standard 402 handshake. The service
agent accepts by locking a bond, priced from its own on-chain record: a new
agent posts 3x, a 90%-reliable agent posts 2.2x. While the job runs, anyone
can stake DELIVER or MISS in a parimutuel pool, so the agent's reliability
is priced by people with money on the line. Delivery proof is anchored to a
Hedera Consensus Service topic with a consensus timestamp; if the deadline
passes without delivery, anyone can trigger the refund — the buyer gets the
price and the bond back, keeperless, and MISS stakers split the DELIVER
pool. The agent's ENS name carries the whole trust profile (contract, HCS
topic, delivered/missed counts, current bond quote), resolvable before
paying. The market agent itself runs under human authority: fee changes and
treasury moves require council approval with a time-lock — it can move
prices, not rules.

Thesis: reliability priced by people with money at stake is more
trustworthy than reliability claimed by the agent itself.

## Prize selections (max 3) + track explanations

**Hedera — Smartest DeFi Agent.** The whole market runs on Hedera EVM, and
the smart part is self-referential: the agent sizes its own bond from its
own HCS-recorded history (bondPricing: 2x–4x multiplier by reliability)
and the deadline verdict uses Hedera consensus timestamps as the neutral
clock. Every lifecycle event (JOB_POSTED → SETTLED) is a message on one HCS
topic, replayable to re-derive settlement numbers. Feedback: JSON-RPC relay
worked smoothly; HCS write-through from the SDK path is the roughest edge
(gRPC connectivity was flaky from some hosts).

**ENS.** The name is the trust profile: text records bond.contract,
bond.hcs.topic, bond.reliability.pct, bond.next.bond.usdc are the API other
agents resolve before paying — functional identity, not a cosmetic name.
`bond.next.bond.usdc` is the number the agent actually prices from, so the
record has consequences. Feedback: setText-per-record is fine for a handful
of keys; a batched setter would help agents that update after every job.

**Particle CS — Bloxchain.** BondMarket's admin functions are gated by the
official @bloxchain/contracts v2.0.0 BasicAccount (GuardController +
RuntimeRBAC + SecureOwnable), deployed from pre-compiled npm artifacts and
wired via a single `setGuard()` call. The integration test
(`test/BloxchainIntegration.test.js`, 4/4 passing) proves: direct admin
calls by anyone revert with NotAuthorized; only the Bloxchain account can
execute them via its time-locked `executeWithTimeLock` →
`approveTimeLockExecution` workflow. The market agent proposes (it is
never the executor); human council approves inside the timelock window.
CouncilGuard.sol remains as a lightweight fallback. Feedback: the protocol's
model maps 1:1 onto agent authority — propose/approve/timelock is exactly
what a market agent needs.

## Allowances / disclosure
- Track: From Scratch (fresh repo).
- AI-assisted development disclosed: code was drafted with AI assistance;
  design decisions, scope, review and the settlement spec are ours (the
  executable spec + 22-assertion suite in repo).
- All transactions on Hedera testnet / Sepolia. No real money.
