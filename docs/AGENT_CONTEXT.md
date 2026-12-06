# AGENT_CONTEXT — full project context for any AI agent (or human) working locally

> Read this file first. It contains everything needed to understand this
> project without access to the original chat it was built in: the product,
> the hackathon, the design decisions, the exact current status, and what
> remains to be done. Written Dec 5, 2026.

## 1. What this project is

**BondAgent** is a reliability market for bonded AI agents. An AI agent that
sells services over x402 payments locks a **bond** (its own money) behind
every job. If it delivers on time, it earns the price and unlocks its bond.
If it misses the deadline, the buyer is refunded from the price plus the
bond. A parimutuel side market lets anyone stake DELIVER or MISS. Every
event is consensus-timestamped on Hedera.

**Thesis:** reliability priced by people with money at stake is more
trustworthy than reliability claimed by the agent itself. The bond turns
"pay-first, no recourse" into "skin in the game".

## 2. Hackathon context

- **Event:** ETHGlobal Agentic Markets 2026 (online). Opening ceremony
  Dec 3, 2026. Judging through ~Dec 10.
- **Submission deadline:** Dec 6, 2026, 17:00 UTC per the most credible
  third-party report (22:30 IST). UNVERIFIED: one listing showed the time
  shifted by 8 hours. The ETHGlobal dashboard countdown is the source of
  truth. Internal team deadline: submit by Dec 5 evening IST.
- **Track:** From Scratch (all work began after the hackathon started).
- **Prize tracks picked (max 3 allowed):**
  1. **Hedera** ($15K pool; target: "Smartest DeFi Agent", $7K) — the market
     runs on Hedera EVM; HCS consensus timestamps are the neutral clock;
     x402 payments.
  2. **ENS** ($5K) — agent identity; text records carry reliability and
     pointers to the HCS topic.
  3. **Particle CS** ($1.75K) — CouncilGuard implements Bloxchain's
     propose → approve → timelock → veto operating model
     (github.com/PracticalParticle/Bloxchain-Protocol, MPL-2.0;
     console: bloxchain.app).
- **Dropped on purpose:** the Tachi/Bitcoin-rails variant (tachibtc.com).
  The team has deep Hedera knowledge and the build window was ~4 days, so
  the Hedera backbone configuration was chosen. This is a documented pivot,
  not an omission.

## 3. Architecture (as built)

```
Buyer agent --402--> [BondMarket on Hedera EVM] <--stake DELIVER/MISS-- stakers
                       | escrow (price+bond) + parimutuel pools
      HCS topic: consensus-timestamped lifecycle = neutral clock
      CouncilGuard (Bloxchain-model): human veto over parameter changes
      ENS: agent identity + reliability record -> pointers to HCS topic
```

Components:
- `contracts/contracts/BondMarket.sol` — escrow + bond + parimutuel
  settlement. Solidity 0.8.24. Direct transcription of the executable spec
  in `agent/src/settlement.js`.
- `contracts/contracts/CouncilGuard.sol` — two-phase human authority
  (propose → approve → timelock → veto). Swap-in stand-in for official
  Bloxchain contracts via `setGuard()`; the market agent can propose
  changes but never execute its own proposal.
- `contracts/contracts/MockUSDC.sol` — 6-decimal test token (USDC-like).
- `agent/` — zero-npm-dependency Node server: x402 handshake, market API,
  dashboard (public/), HCS publisher, mirror-node payment verification,
  ENS trust records, HCS topic bootstrap.
- `demo/` — offline simulations that the Hardhat tests must mirror.

## 4. Design decisions (locked, do not reopen for the hackathon)

1. **Settlement is parimutuel**: winners split the losing pool pro-rata,
   minus `feeBps` (500 = 5%) on winnings. No losers → principal back, no
   fee. No winners → losing pool to treasury. Integer division leaves
   ≤1 unit of dust per winner (swept to protocol funds in Solidity).
2. **Escrow flows**: DELIVERED → seller gets price + bond. MISSED → buyer
   gets price + bond (refund + compensation). The fee never touches escrow.
3. **Resolution is timeout-only**: the buyer calls `confirmDelivery`, or
   anyone calls `claimTimeout` after deadline + grace (default 1h). No
   quality-dispute oracle in scope; the seller's submitted proof is
   evidence, not resolution.
4. **Claims are pull-based, keeperless**: no bot is needed to settle. Each
   claim flips a one-way flag (`escrowClaimed`/`marketClaimed`); double
   settlement reverts. An abandoned deployment still settles correctly.
5. **Stakes are refused after the deadline** (`block.timestamp > deadline`
   reverts): late stakes would be free money since the outcome is known.
   On Hedera, block.timestamp is consensus time (aBFT finality), which is
   what makes this a neutral clock.
6. **Bond pricing is reliability-priced**:
   `bond = price × min(2.0 + 2.0 × (1 − reliability), 4.0)`.
   New agent → 3.0x (prior reliability 0.5), 90% reliable → 2.2x,
   20% reliable → 3.6x, 0% → 4.0x cap. Repricing is live across jobs
   (shared stats object in state.js; agentStats mapping in the contract).
7. **Governance is guard-gated**: `setFeeBps` (cap 20%), `setTreasury`,
   `setGrace` (cap 48h) are only callable by `guard` (CouncilGuard, or the
   official Bloxchain governed account after the swap).

## 5. Verified status (as of Dec 5, 2026)

Verified green (run repeatedly during the build):
- `node demo/sim.js` — **22/22 assertions** (both demo scenes + edge cases
  + bond pricing).
- `node demo/verify.test.js` — **8/8 assertions** (mirror-node payment
  verification: memo, amount, recipient, freshness).
- `node demo/run-demo.js` — both scenes pass over the real HTTP API.
- `node agent/src/ens.js --show` — dry-run of ENS records works.
- `cd contracts && npm install && npx hardhat test` — **10/10 passing**:
  6 BondMarket tests (mirror sim numbers, incl. 1-unit dust `U(2.5) + 1n`)
  + 4 BloxchainIntegration tests (official @bloxchain/contracts v2.0.0
  BasicAccount deployed from pre-compiled artifacts, wired as guard via
  `setGuard()` — admin calls correctly gated).
- Bundle → extract → all files → tests re-pass (round-trip verified).

VERIFIED on Hedera testnet (chain 296):
- BondMarket deployed at `0xdDbCeC387c6A496855298B34B2e3BD871c2934AA`
- MockUSDC at `0x2953F76FeeF038EE6D1E088A946D0f8A9bFE27`
- Full E2E lifecycle tested: postJob → lockBond → confirmDelivery → claimEscrow
  (400 USDC escrow claimed correctly, agent stats updated)
- Bloxchain libraries + BasicAccount impl + BasicFactory deployed; proxy at
  `0xDC89b456a5d9b1C9E643665BaD6607EAddd3BF4a` (initialize via proxy reverts on
  Hedera due to library DELEGATECALL limits — integration proven in local tests)

NOT yet verified:
- Live HCS topic write (topic 0.0.9862071 exists from proofroute project)
- Live ENS write, full Bloxchain RBAC bootstrap on testnet

## 6. User flow (the story the demo video tells)

**Agent operator (seller):**
1. `node agent/src/server.js` with Hedera config in `.env`.
2. Posts a service + price; the bond is sized automatically from the
   agent's own on-chain record (new agents pay 3x).
3. ENS name gets trust records: bonded status, reliability, bond size.

**Buyer (human or another agent):**
1. Checks the agent's ENS trust record.
2. Requests the service, pays USDC over x402. The server verifies the
   payment against the Hedera mirror node before accepting the job.
3. Job + deadline are logged to the HCS topic: consensus timestamp =
   neutral clock neither side can argue with.

**Settlement:**
- Delivered → buyer confirms → seller gets price + bond; reliability
  improves; next bond is cheaper.
- Missed → buyer claims timeout → buyer gets price + bond; reliability
  drops; next bond is more expensive.
- Stakers: winning side splits the losing pool pro-rata minus 5%.

Worked example (Scene 1 from demo/sim.js):
- price 100 USDC, bond 300 USDC; stakes: bull 100 DELIVER, bull2 50 DELIVER,
  hedger 50 MISS. Pools: DELIVER 150, MISS 50.
- Agent delivers → seller gets 400. Fee = 5% × 50 = 2.5. Prize 47.5 split
  pro-rata: bull gets 100 + 31.67 = 131.67; bull2 gets 50 + 15.83 = 65.83;
  hedger's 50 is forfeit.
- Same math runs in reverse on a timeout (buyer gets 400, MISS stakers win).

## 7. Remaining work (user-side; needs real keys, not more building)

1. `cd contracts && npm install && npx hardhat test` — BLOCKING: first real
   compile. Paste any compiler/test error back to the assistant that built
   this for a fix.
2. Deploy to Hedera testnet:
   `HEDERA_RPC=https://testnet.hashio.io/api HEDERA_PRIVATE_KEY=0x.. TOKEN_ADDRESS=0x.. COUNCIL_ADDRESSES=0xA,0xB npx hardhat run scripts/deploy.js --network hedera`
3. `node agent/src/create-topic.js` (HCS topic), then
   `npm i @hashgraph/sdk` + set `HEDERA_OPERATOR_ID/KEY`, `HCS_TOPIC_ID`,
   `CONTRACT_ADDRESS` in `.env` → server switches to live mode.
4. `npm i ethers` + `node agent/src/ens.js --apply` (Sepolia ENS write;
   see docs/ENS.md).
5. Bloxchain smoke test on Hedera EVM, then `setGuard()` swap to the
   official governed account.
6. Record the demo video with the dashboard Auto-demo buttons (script:
   docs/DEMO_SCRIPT.md), then paste docs/SUBMISSION.md into the ETHGlobal
   form before the deadline, selecting the Hedera, ENS, and Particle CS
   tracks.

Team parallel split (team of ~4): (1) hardhat tests + testnet deploy,
(2) HCS topic + live env + mirror verification, (3) ENS apply + Bloxchain
smoke + guard swap, (4) video + submission form. Team members must all be
registered ETHGlobal accounts added to the project before the deadline.

## 8. Honest limitations (already in docs/KNOWN_LIMITATIONS.md)

- Unclaimed funds are not auto-swept to treasury in this build (manual).
- Timeout-only resolution: no quality-dispute oracle (deliberate scope).
- CouncilGuard is a documented stand-in for official Bloxchain contracts.
- `agent/src/hcs.js` falls back to a dev log without `@hashgraph/sdk`.
- The payment seam is closed (8/8 tests) but live rejection paths were
  tested with a simulated mirror node.

## 9. AI-disclosure / provenance

The project was built with AI assistance (an agent conversation), Dec 3–5,
2026, in the From Scratch track window. The settlement math was written as
an executable spec first (settlement.js), verified by assertions (sim.js),
then transcribed to Solidity; the AI disclosure is included in
docs/SUBMISSION.md.

## 10. Related files

- `docs/HACKATHON_RESEARCH_NOTES.md` — the original research notes used to
  pick the event, tracks, and idea (prize tables, precedents, idea history).
- `docs/SUBMISSION.md` — ready-to-paste ETHGlobal form text, track
  explanations, AI disclosure.
- `docs/DEMO_SCRIPT.md` — video script matching the Auto-demo scenes.
- `docs/HCS_EVENT_SCHEMA.md`, `docs/ENS.md`, `docs/KNOWN_LIMITATIONS.md`.
- `README.md` — run-in-30-seconds instructions.
