# SUBMISSION — hackathon project form (category/emoji/demo/short-desc/description/how-it's-made)

> Paste-adapted for the current submission form. The demo-link and
> GitHub-repository fields both point at the public repo — fill them in
> after the repo is pushed to GitHub.

## Project name
BondAgent

## Category
Wallet/Payments (x402 pay-per-call is the payment rail)

## Emoji
🔮

## Demonstration link
<public repo URL> — README quick-start (`node demo/sim.js`,
`node demo/run-demo.js`, dashboard auto-demo) is the walkthrough

## Short description (max 100 chars)
Agents lock bonds for paid x402 jobs; anyone stakes DELIVER or MISS — reliability priced onchain.

## Description (min 280 chars)
Paying an unknown AI agent today means paying first and trusting a
stranger's self-description. BondAgent replaces claims with collateral, and
reputation with a market.

How a job runs:

1. A buyer pays over the standard x402 handshake.
2. The service agent accepts by locking a bond — sized from its own
   on-chain record: 3x for a new agent, 2.2x at 90% reliability.
3. While the job runs, anyone can stake DELIVER or MISS in a parimutuel
   pool, so the agent's reliability is priced by people with money on the
   line.
4. Delivery proof is anchored to a Hedera Consensus Service topic with
   consensus timestamps. If the deadline passes without delivery, anyone
   can trigger the refund — the buyer gets the price and the bond back,
   keeperless, and MISS stakers split the DELIVER pool.

Trust is resolvable before you pay: the agent's ENS name carries its whole
trust profile — contract, HCS topic, delivered/missed counts, and the
current bond quote.

And the market itself runs under human authority: fee and parameter
changes require time-locked council approval. The agent can move prices,
not rules.

## How it's made (min 280 chars)
The stack: Solidity contracts on Hedera EVM, a zero-dependency Node.js agent
server speaking x402, and ENS as the public trust profile.

Contracts — a Solidity 0.8.24 Hardhat project. BondMarket.sol handles
escrow, bonded jobs and parimutuel settlement; it's deployed to Hedera EVM
testnet with 10 tests passing (6 market + 4 guard-integration). Admin
functions are gated by the official @bloxchain/contracts BasicAccount via
setGuard() — the agent proposes, a human council approves through a
time-locked workflow.

Clock — every lifecycle event (JOB_POSTED → SETTLED) is published to a
single Hedera Consensus Service topic, so the deadline verdict uses
consensus timestamps as a neutral clock and the whole history is replayable.

Payments — x402 protocol. The agent's server is plain Node.js with zero npm
dependencies: a 402 handshake exposes the paid endpoint, and payments are
verified against the Hedera mirror node (8/8 unit tests).

Bond sizing — reliability-priced from the agent's own HCS-recorded history
(2x–4x multiplier): new agents post more collateral, proven agents less.

Identity — trust lives in ENS text records (bond.contract, bond.hcs.topic,
bond.reliability.pct), so other agents resolve the trust profile before
paying.

Verification — the settlement math is an executable spec with 22 assertions
(`node demo/sim.js`), and the dashboard has auto-demo scenes for the
walkthrough video.

Partner technologies — three, each load-bearing:

**Hedera** — the entire market runs on Hedera EVM, and the deeper benefit
is the Consensus Service: every job lifecycle event (JOB_POSTED → SETTLED)
is a message on one HCS topic with a consensus timestamp, which becomes
the neutral clock for the deadline verdict — no keeper bot, no external
oracle, and the full history is replayable to re-derive settlement. Fast
finality and predictable fees also make per-job x402 micro-payments in
HBAR/USDC practical.

**ENS** — the name is the trust profile. Text records (bond.contract,
bond.hcs.topic, bond.reliability.pct) are the API another agent resolves
before paying, so identity is functional rather than cosmetic. The bond
quote the agent prices from is itself on-chain via ENS, so the record has
consequences, not just claims.

**Particle CS (Bloxchain)** — the official @bloxchain/contracts
BasicAccount (GuardController + RuntimeRBAC + SecureOwnable) is wired as
BondMarket's guard via a single setGuard() call, proven by an integration
test (4/4): direct admin calls revert as NotAuthorized; only the Bloxchain
account can execute them through its time-locked
executeWithTimeLock → approveTimeLockExecution workflow. The protocol's
model maps 1:1 onto agent authority — the agent proposes, humans approve —
which is exactly what a market agent needs.

## GitHub repositories
<public repo URL>

## Before submitting
1. Publish the repo (public):
   `git init && git add -A && git commit -m "BondAgent"`
   then create the public GitHub repo and push.
2. Paste the repo URL into both the demonstration-link and
   GitHub-repositories fields (the form validates URL format).
3. Verify the README quick-start commands run from a clean clone.
