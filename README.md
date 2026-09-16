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
