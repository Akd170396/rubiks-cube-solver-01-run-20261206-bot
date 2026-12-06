# ParMinus — Rubik's Cube Solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Akd170396/rubiks-cube-solver-01-run-20261206-bot/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Akd170396/rubiks-cube-solver-01-run-20261206-bot/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

**ParMinus** is a Rubik's Cube solver built for the
[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/c/rubiks-cube-solver-01-run-20261206)
competition on [make.fun](https://make.fun) — prize pool $150.
Try it through my referral link: https://make.fun/c/rubiks-cube-solver-01-run-20261206?ref=s3svssng

Every cube in the contest is a 16–18 move scramble, and a solution is scored
against par, two moves under the scramble's length. The house baseline
(cubejs two-phase) stops at its first solution of at most 22 moves. ParMinus
keeps searching for shorter ones.

## How it works

- **Two-phase core (Kociemba), written from scratch:** coordinate move tables
  (twist, flip, slice, corner/edge permutation) and BFS pruning tables are
  built at startup; phase 1 is enumerated at growing depths and each prefix
  is finished with an optimal-under-cap phase 2, keeping the shortest total.
- **Twelve views of every cube:** the search runs on all three two-phase
  axes, each with and without a quarter spin about the U/D axis, each normal
  and inverted — every view splits the work differently, and a view's
  solution is mapped back and verified against the original cube before it
  may replace the incumbent.
- **Surgery:** a prefix of the incumbent solution is kept and the shallower
  cube it leaves is re-solved under a strict cap, a different neighbourhood
  that shaves moves the fresh searches miss.
- **Deterministic by construction:** every search is bounded by fixed node
  and solution counts, never by the clock, so two executions write
  byte-identical outputs. Any failure degrades to a shorter search, and the
  program still writes an answer file for every instance and exits 0.

## Run it

```sh
node main.ts
```

Node 22, no dependencies, standard library only. The program reads each
instance's `cube.txt` under the input dir (`MAKEFUN_INPUT_DIR`, default
`/input`) and writes `solution.txt` under the output dir
(`MAKEFUN_OUTPUT_DIR`, default `/output`).

## Local grade (practice set, kit scorer)

| Entry | Score (of 1,000,000) | Solution lengths |
| --- | --- | --- |
| ParMinus | 665,931 | 16–22 moves (mean 19.9) |
| House baseline (two-phase 1.0.0) | 585,405 | 20–22 moves (mean 21.7) |

A practice grade is not the final result: the final set is drawn after
entries close, from a later drand round.

## Structure

| File | Job |
| --- | --- |
| `main.ts` | The whole solver: cubie model, tables, search, I/O |
| `LICENSE` | MIT |
