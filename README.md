# rubiks-cube-solver-mugenkatenzo

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/MugenKatenzo/rubiks-cube-solver-mugenkatenzo/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/MugenKatenzo/rubiks-cube-solver-mugenkatenzo/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A Rubik's Cube solver built on Herbert Kociemba's two-phase algorithm, written from scratch for this bounty. Phase 1 drives corner twist, edge flip and the slice to the subgroup <U, D, R2, F2, L2, B2> under IDA* with three pruning bounds — the pair tables twist×slice and flip×slice plus a joint twist×flip table, which is often the binding one because twist and flip interact under every move; phase 2 finishes inside the subgroup over corner-permutation, edge-permutation and slice-permutation coordinates, again with pair pruning tables. All tables are generated at startup from the cubie model — the repository ships no lookup data.

Where it differs from a plain two-phase solver is the search around that core:

- **It never stops at the first solution.** A plain first-solution pass guarantees an answer, then a tightening pass enumerates phase-1 solutions depth by depth and finishes each with the shortest phase 2 that still beats the best length found, so the bound keeps shrinking while the budget lasts.
- **It searches six views of every cube** — the three choices of phase-1 axis (whole-cube rotations, with solutions mapped back through move conjugation computed from facelet geometry) and the inverse cube under the same three axes — because a scramble that is stubborn on one axis is often easy on another. Each view gets a fixed share of the cube's budget, likeliest first, and unspent shares roll forward.
- **The budget is counted in search nodes, never in seconds.** The set's 660 million nodes are shared across the ten cubes in input order, each cube capped at an equal share of what is left, so two runs of the program answer byte for byte alike.

On the kit's practice set it scores **762,879** against the house baseline's 564,967, with solutions averaging about 17.7 moves against the baseline's 21–22.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<dir holding i001..i010/cube.txt> MAKEFUN_OUTPUT_DIR=out node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=mugenkatenzo&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
