# Nonogram Solver

A deterministic nonogram (picture-logic puzzle) solver written for the
make.fun bounty `nonogram-solver-01-run-20261202`. Single file `main.ts`
(plain JavaScript inside `.ts`, Node built-ins only, no dependencies, no
network). Reads `/input/<id>/puzzle.txt`, writes `/output/<id>/solution.txt`.

## How it works

1. **Exact line solving** — for each row/column, a forward/backward DP over
   the clue blocks finds every cell that is the same in all placements
   consistent with the known cells.
2. **Propagation** — dirty rows/columns are re-solved until a fixed point
   (or a contradiction).
3. **Probing** — at the root, every unknown cell is tried both ways; a value
   that contradicts is ruled out, and cells both trials agree on are kept.
4. **Depth-first search with line branching** — at each node, the tightest
   line (smallest clue slack) is branched over: every placement is tried
   with full propagation, contradictions are discarded, cells every
   survivor agrees on are kept, and the search branches over the survivors.
   Lines with too many placements fall back to single-cell branching.

## Determinism and budget

The search is cut off by a deterministic work budget (counted line solves),
never by the wall clock. No clock, no randomness, no environment reads, so
two runs write byte-identical outputs. On budget exhaustion (or a
contradictory input) the program still writes a well-formed grid.
Output folders are chmod `0755` immediately after creation, files `0644`.

## Local test

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Measured results (2 Dec 2026)

| Set | Score | Solved |
| --- | --- | --- |
| Practice set | 600,000 | i001–i006 (6/10) |
| Generated set A | 500,000 | 5/10 |
| Generated set B | 600,000 | 6/10 |
| Generated set C | 500,000 | 5/10 |
| House baseline line-guess (practice) | 200,000 | 2/10 |

Full practice run: ~23 s (wall budget 60 s). Two runs are byte-identical.
Edge cases verified: 1×1, 1×N, N×1, all-empty, all-full, ambiguous
(multi-solution), and contradictory inputs (valid-format grid, no crash).

Known limitation: puzzles in the 60–70-a-side tier (and some 40–50 ones)
barely settle under line solving + probing — after the root probe almost
every cell is still unknown, and the search tree is too large for the
60-second wall. The solver fails those fast (best-effort grid) instead of
eating the run. The kit's own reference solver fails them too.
