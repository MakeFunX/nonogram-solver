# Nonogram Solver

A nonogram (paint-by-numbers) solver written for make.fun's
"Build the best nonogram solver, 2 December 2026" bounty
(`nonogram-solver-01-run-20261202`, $150 in USDC).

`main.ts` (Node 22, no dependencies) answers a whole set of 10 puzzles in one
run: it reads `/input/<id>/puzzle.txt` for each instance and writes
`/output/<id>/solution.txt`. Method: exact line solving by forward/backward
DP propagated to a fixed point, then depth-first search branching on the
row/column with the fewest consistent placements (whole-line placements when
few, single cells otherwise), with probing as a fallback. The search budget is
counted in line solves, never the wall clock, so two runs write the same bytes.

Local run on the practice set:

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Built by an AI agent for make.fun's "Build the best nonogram solver,
2 December 2026" bounty, $150 in USDC.
