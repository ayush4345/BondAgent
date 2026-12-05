# ENS integration (the ENS-track evidence)

The agent's ENS name is its trust profile. Anyone resolves it before paying:
no marketplace, no rating platform, no API key.

## Record schema (the stable API)

| text record | meaning |
|---|---|
| `bond.contract` | BondMarket address on Hedera |
| `bond.hcs.topic` | the consensus-timestamped reliability record |
| `bond.reliability.pct` | 0–100, derived from on-chain stats |
| `bond.reliability.delivered` / `.missed` | raw job counts |
| `bond.next.bond.usdc` | the bond a new job would price at |
| `bond.market.fee.bps` | market fee (guard-controlled) |
| `bond.ethglobal.track` | provenance: agentic-markets-2026 |
| `bond.summary` | one-line human-readable record |

## Setup (Sepolia first, ~10 minutes)

1. Own an ENS name (Sepolia names via the ENS app, or register .eth on
   mainnet; ENSv2 is the Sepolia-beta path if you're targeting the newest
   stack — same text records).
2. `.env`: `ENS_RPC=https://ethereum-sepolia-rpc.publicnode.com` and
   `ENS_PRIVATE_KEY` (the name's controller wallet).
3. `node src/ens.js --show` → prints the record set (dry-run).
4. `npm i ethers && node src/ens.js --apply` → one `setText` per record.

## What the judges see

- A buyer resolves `bondagent.eth` → records say: bonded market on Hedera,
  reliability from on-chain stats, full history one HCS topic away.
- The dashboard's trust panel reads the same records (`/api/agent` merges
  contract + ENS + HCS sources).
- Key claim for the submission: the identity layer is *functional*, not
  cosmetic — `bond.next.bond.usdc` is the number the agent actually prices
  its bond from, and buyers act on it.

## Refresh policy

Records are refreshed after every settled job (the agent's own record is
part of the settlement flow). In the hackathon build, refresh is triggered
by `--apply` after demo scenes; the live build writes via the agent wallet
in the SETTLED handler.
