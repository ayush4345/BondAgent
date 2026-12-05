# Demo video script (~2.5 min)

Cut 1 — Machine interface (0:00-0:40)
  Screen: terminal split. Left: curl POST /api/job. Right: hcs-dev.log tailing.
  1. "This buyer agent has no login, no API key, no UI."
  2. POST /api/job → 402 Payment Required. "The x402 handshake: the agent
     sees a price and pays from its own wallet."
  3. Payment confirmed → bond locks automatically. Point at the log:
     BOND_LOCKED 300 USDC, "3x, because this agent has no history. The bond
     is priced by its own on-chain record."

Cut 2 — The market (0:40-1:20)
  Screen: dashboard. Two jobs, live odds bars.
  1. Stake DELIVER as "bull" (100), stake MISS as "insurer" (60).
  2. "This insurer isn't gambling. It depends on this delivery — the stake
     is insurance on its own supply chain."
  3. Odds move on screen.

Cut 3 — Scene 1: delivered (1:20-1:50)
  1. POST proof (artifact hash). "Evidence anchored to HCS with a consensus
     timestamp."
  2. Buyer confirms → settlement JSON: seller 400 (price + bond), bull 131.66,
     bull2 65.83, insurer lost 50, fee 2.5.
  3. "Winners split the losing pool pro-rata, 5% fee to the treasury."

Cut 4 — Scene 2: timeout (1:50-2:15)
  1. Job 2 deadline passes. claimTimeout by a third party: "No bot, no
     keeper — anyone can trigger the refund."
  2. Settlement: buyer 400 back (price + bond compensation), insurer 98
     (60 + 38). "The hedger was paid for the failure it bet on."

Cut 5 — Guardrails (2:15-2:30)
  Screen: contracts/test governance test run, or Bloxchain console.
  1. The market agent proposes raising its fee 1% → 20%.
  2. Council vetoes inside the window. "The agent can move prices. It cannot
     move the rules."

One-liner to end on: "Reliability priced by people with money at stake is
more trustworthy than reliability claimed by the agent itself."
