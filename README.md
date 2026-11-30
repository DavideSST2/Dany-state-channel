# Dany state channel

Solidity implementation and gas benchmarks for two competing **state-channel** designs —
**OFDS** and **Dany** — that let a fixed group of participants agree off-chain, round by round,
on an application state derived from signed sensor readings, falling back to on-chain dispute
resolution only when needed. The two constructions are compared on the same scenarios to see how
their on-chain gas cost differs.

## What's in here

- `contracts/` — the Solidity contracts: `OFDS/OFDSChannel.sol`, `Dany/DanyChannel.sol`, and
  shared pieces under `common/` (sensor/proof types, the concrete state-transition function,
  window/timing logic).
- `test/` — the test suite: unit tests for each contract, a shared scenario-driven simulation
  harness for both protocols, and integration tests comparing them head to head.
- `eval/` — the gas benchmark suite: builds parametrized scenarios, runs both protocols against
  them, and writes results to `eval/results/` as CSV, JSON, and SVG charts.

## Correspondence with the paper (revision 2)

The contracts implement the specifications in the paper: Figure 2 (ODFS) and Figures 4-5 (Dany).

- **Sensor messages** carry an authenticated identifier `(device, sequence)`. They are signed over
  `("SENSOR", device, sequence, timestamp, value)`. Views are deduplicated by `(device, sequence)`
  and must be in canonical order `(timestamp, device, sequence)`.
- **`ValidView`** checks `|W| <= w_max` and the half-open collection window `[a_i, a_i + w_c)`.
- **Proof-pieces** bind `Chid = (block.chainid, address(this))`.
- **Dany `openDispute` / `openDisputeWithProof`** accept only registered participants, and at most
  one contribution per participant and run.
- **`prove`** requires `i = t` or an open dispute.
- **Schedules:** Dany uses `L = w_c + w_o + w_d + w_p + w_r`; ODFS uses
  `L_ODFS = w_c + g + w_s + w_r`. All windows are half-open.
- **Accepted messages** are stored without their device signature. The signature is verified on
  acceptance and is not needed afterwards.
- **Gas setup:** the Hardhat network is pinned to the Osaka rules, with a 60M block gas limit and
  a per-transaction limit of 2^24 gas (EIP-7825). A transaction above that limit fails and is
  reported as a failed point.

`python eval/plot_figures.py <dir>` renders the paper figures from `eval/results/*.csv`.

## Requirements

- Node.js (18+) and npm.

## How to run it

```bash
npm install
npm run compile    # compile the contracts
npm test           # run the full test suite
npm run eval        # run the gas benchmarks; writes CSV/JSON/SVG under eval/results/
npm run typecheck   # type-check the TypeScript sources
```
