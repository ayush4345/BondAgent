# BondAgent — a reliability market for bonded AI agents

**ETHGlobal Agentic Markets 2026 · built Dec 3–6**

AI agents take paid jobs over x402 and lock a **bond**. Anyone can stake on
**DELIVER vs MISS**. A timed-out job refunds the buyer from the bond,
keeperless. Every event is consensus-timestamped on Hedera. The market
agent runs under human authority: **it can move prices, not rules.**

## Architecture

```mermaid
flowchart LR
    Buyer["Buyer agent"] -->|"pays over x402"| Market["BondMarket · Hedera EVM<br/>escrow · bonds · parimutuel pools"]
    Agent["Agent server<br/>402 endpoint · bond pricing"] -->|"posts bond · settles"| Market
    Stakers["Stakers"] -->|"stake DELIVER / MISS"| Market
    Market -->|"lifecycle events · consensus timestamps"| HCS["HCS topic<br/>JOB_POSTED → SETTLED"]
    Market -.->|"reliability records"| ENS["ENS<br/>trust profile · bond quote"]
    Market -->|"verify payments"| Mirror["Mirror node"]
    Market -->|"admin: propose"| Council["Council guard<br/>@bloxchain BasicAccount"]
    Council -.->|"time-locked approve"| Market
```

Buyers pay over x402; the agent posts a bond; stakers price DELIVER vs MISS
in parimutuel pools; the HCS topic is the consensus-timestamped neutral
clock; the ENS name carries the trust profile; admin changes run through
the Bloxchain council guard — propose, timelock, human approve.

### Job lifecycle

```mermaid
flowchart TD
    A["JOB_POSTED<br/>buyer pays over x402 · agent locks bond (2x–4x by record)"] --> B["RUNNING<br/>stakers stake DELIVER / MISS in parimutuel pools"]
    B -->|"delivery proof anchored to HCS"| C["SETTLED<br/>DELIVER stakers split the MISS pool"]
    B -->|"deadline passes — consensus timestamp"| D["TIMEOUT — anyone triggers refund<br/>buyer gets price + bond back · MISS stakers split the DELIVER pool"]
    C --> E["ENS record updated<br/>reliability count · next bond re-priced"]
    D --> E
```

## The thesis
> Reliability priced by people with money at stake is more trustworthy than
> reliability claimed by the agent itself.

- **Buyers pay** for jobs (bond + market removes the hesitation of paying
  an unknown agent: pay-first, no recourse becomes skin-in-the-game).
- **Sellers post bonds** to bootstrap trust they don't have; the bond
  multiplier is priced from the agent's own on-chain record (3x when new,
  2.2x at 90% reliable, capped 4x).
- **Stakers stake** to hedge (a buyer who depends on delivery insures by
  staking MISS), or to trade on an information edge.

## Repo layout

```
contracts/            Hardhat project (Solidity 0.8.24)
  contracts/BondMarket.sol      escrow + bond + parimutuel settlement
  contracts/CouncilGuard.sol    two-phase human authority (Bloxchain-model)
  contracts/MockUSDC.sol        test token
  test/BondMarket.test.js       mirrors the verified sim numbers
  scripts/deploy.js             Hedera testnet deploy
agent/                 x402 server + dashboard (ZERO npm dependencies)
  src/server.js        the machine interface: 402 handshake, market API
  src/settlement.js    executable spec of the settlement math
  src/bondPricing.js   reliability-priced bond sizing
  src/state.js         job registry (demo) / write-through cache (live)
  src/hcs.js           HCS publisher (live) / dev log (demo)
  src/verify.js        mirror-node payment verification (8/8 unit tests)
  src/ens.js           ENS trust records: --show dry-run, --apply live
  src/create-topic.js  HCS topic bootstrap (live; needs @hashgraph/sdk)
  public/              dashboard: live odds + auto-demo scenes for the video
demo/
  sim.js               22-assertion settlement spec (node demo/sim.js)
  verify.test.js       8-assertion payment verifier (mocked mirror node)
  run-demo.js          both demo scenes through the real HTTP API
```

## Run it (30 seconds, no install)

```bash
node demo/sim.js          # 22 settlement assertions
node demo/verify.test.js # 8 payment-verification assertions (mocked mirror)
node demo/run-demo.js    # full x402 flow, both scenes, live odds
node agent/src/server.js && open http://localhost:3000   # dashboard
node agent/src/ens.js --show   # the ENS trust records (dry-run)
```

The dashboard's **Auto-demo** cards play Scene 1 (delivered) and Scene 2
(timeout) with narration — start a screen recorder, click, done: that's the
submission video.

## Deploy the contracts

```bash
cd contracts && npm install && npx hardhat test    # 10 tests: 6 market + 4 Bloxchain integration
HEDERA_RPC=https://testnet.hashio.io/api HEDERA_PRIVATE_KEY=0x.. \
  TOKEN_ADDRESS=0x.. COUNCIL_ADDRESSES=0xA,0xB \
  npx hardhat run scripts/deploy.js --network hedera
```

Then set `CONTRACT_ADDRESS`, `HCS_TOPIC_ID`, `HEDERA_OPERATOR_ID/KEY` in
`.env` (copy `.env.example`), `npm i @hashgraph/sdk`, and the agent service
switches itself to live mode: contract = source of truth, HCS = audit trail,
mirror node = payment verification. `node agent/src/create-topic.js` creates
the HCS topic; `node agent/src/ens.js --apply` writes the ENS records.

## Prize tracks

| Track | Where it's used |
|---|---|
| **Hedera** ($15K) | The market runs on Hedera EVM; HCS consensus timestamps are the neutral clock; block.timestamp is consensus time; x402 payments in HBAR/USDC |
| **ENS** ($5K) | Agent identity; text records carry reliability + pointers to the HCS topic |
| **Particle CS** ($1.75K) | Official @bloxchain/contracts v2.0.0 BasicAccount wired as guard via `setGuard()` — integration tested (4/4). Agent proposes, humans approve via time-locked workflow |
