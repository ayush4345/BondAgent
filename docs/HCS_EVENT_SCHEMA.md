# HCS Event Schema (v1)

Every job lifecycle event is one JSON message on the agent's HCS topic.
`v` is the schema version; `ts` is the publisher's ISO timestamp (the
*consensus* timestamp lives on the HCS message itself, that is the neutral
clock that matters). `contract` is the BondMarket address once live.

```jsonc
{
  "v": 1,
  "ts": "2026-12-04T09:31:30.150Z",
  "contract": "0x...",
  "type": "JOB_POSTED | PAYMENT_CONFIRMED | BOND_LOCKED | STAKED | PROOF_SUBMITTED | SETTLED",
  "jobId": 2
}
```

## Types

| type | extra fields | emitted when |
|---|---|---|
| `JOB_POSTED` | `buyer`, `price`, `deadline`, `specURI` | buyer's payment verified, escrow open |
| `PAYMENT_CONFIRMED` | `txHash` | x402 payment verified on the mirror node |
| `BOND_LOCKED` | `seller`, `bond`, `bondMultiplier`, `reliability` | seller locked collateral |
| `STAKED` | `staker`, `side` (`DELIVER`/`MISS`), `amount` | parimutuel pool updated |
| `PROOF_SUBMITTED` | `proofHash`, `submittedAt` | seller anchored delivery evidence |
| `SETTLED` | `outcome`, `fee`, `escrow{}`, `market{}`, `hcsProofTs` | resolution + payouts computed |

## Why one topic per agent
A topic is an append-only, consensus-timestamped log: it *is* the agent's
reliability record. The ENS text records point at the topic ID so anyone can
resolve trust before paying (mirror node REST: `/api/v1/topics/{id}/messages`).

## Settlement determinism
The `SETTLED` event must be derivable from the events before it. That is what
makes the audit trail a proof, not a log: judges can replay JOB_POSTED →
SETTLED from topic messages and get the same numbers as the contract.
