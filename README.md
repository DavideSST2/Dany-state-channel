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

## Paper

This repository contains the implementation and gas benchmarks of the ODFS and Dany protocols
described in *Dany: A Scalable State Channel for IoT Smart-Contract Execution*. The version used
in the paper is tagged `paper-R2`; the contracts implement Figures 2 and 4-5 of the paper (see its
Appendix A). The Hardhat network is pinned to the Osaka rules with the EIP-7825 per-transaction
gas limit of 2^24 (see `hardhat.config.ts`).

## Requirements

- Node.js (18+) and npm.

## How to run it

```bash
npm install
npm run compile    # compile the contracts
npm test           # run the full test suite
npm run eval        # run the gas benchmarks; writes CSV/JSON/SVG under eval/results/
npm run typecheck   # type-check the TypeScript sources
python eval/plot_figures.py <dir>   # render the paper figures from eval/results/*.csv
```
