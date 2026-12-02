// main.ts — Nonogram solver for make.fun nonogram-solver-01.
//
// Approach (written fresh for this entry):
//   1. Exact line solving: for each row/column, a forward/backward DP
//      over the clue blocks finds every cell that is the same in all
//      placements consistent with the known cells.
//   2. Propagation: dirty rows/columns are re-solved until a fixed
//      point (or a contradiction).
//   3. Deterministic depth-first search with line branching: at
//      each node, branch over every placement of the line (row or
//      column) with the fewest placements, propagating at every node.
//      Falls back to single-cell branching when every line has too
//      many placements.
//
// Determinism: the search is cut off by a deterministic work budget
// (counted line solves), never by the wall clock. No clock, no
// randomness, no network, no reads outside /input and /bot, so two
// runs write the same bytes. On budget exhaustion (or a contradictory
// input) the program still writes a well-formed grid.
//
// Output rule (skill v1.5.342): every /output/<id>/ folder is chmod
// 0755 immediately after it is created, files 0644.

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNK = 0;
const FIL = 1;
const EMP = 2;

// ---------------------------------------------------------------------------
// Line solver
// ---------------------------------------------------------------------------

// Check whether a fully known line matches its clue.
function lineMatches(line, clue) {
  let b = 0;
  let run = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === FIL) {
      run++;
    } else if (run > 0) {
      if (b >= clue.length || clue[b] !== run) return false;
      b++;
      run = 0;
    }
  }
  if (run > 0) {
    if (b >= clue.length || clue[b] !== run) return false;
    b++;
  }
  return b === clue.length;
}

// Solve one line exactly. `line` holds UNK/FIL/EMP, `clue` the block
// lengths. Writes the cells forced in every consistent placement into
// `out` (unknown where placements disagree). Returns false when no
// placement fits the known cells. Scratch arrays are passed in so no
// allocation happens in the hot loop. `s1`/`s2` are the FIXED row
// strides of the fwd/bwd tables (maxL+1 / maxL+2 over the puzzle):
// they must not depend on this line's length, or calls on rows and
// columns would alias each other's table cells. Cells the DP reads
// but never writes (fwd[j][0], bwd[j][L]) are set explicitly here.
//   fwd: (k+1) x s1 — fwd[j*s1+i]: blocks 0..j-1 fit in [0,i)
//   bwd: (k+1) x s2 — bwd[j*s2+i]: blocks j..k-1 fit in [i,L)
//   pf/pe: prefix counts of FIL / EMP cells.
function solveLine(line, clue, out, fwd, bwd, pf, pe, s1, s2) {
  const L = line.length;
  const k = clue.length;
  const W1 = s1;
  const W2 = s2;
  pf[0] = 0;
  pe[0] = 0;
  for (let i = 0; i < L; i++) {
    pf[i + 1] = pf[i] + (line[i] === FIL ? 1 : 0);
    pe[i + 1] = pe[i] + (line[i] === EMP ? 1 : 0);
  }
  const hasFil = (a, b) => pf[b] - pf[a] > 0;
  const hasEmp = (a, b) => pe[b] - pe[a] > 0;

  // Cells the DP reads but the tables below never write: no block
  // fits in an empty prefix, and no block fits in an empty suffix.
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;

  // Forward table.
  for (let i = 0; i <= L; i++) fwd[i] = hasFil(0, i) ? 0 : 1;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      // Cell i-1 empty: the first j blocks fit in [0,i-1).
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FIL) ok = 1;
      // Block j-1 ends at i: it covers [s,i).
      if (ok === 0) {
        const s = i - len;
        if (s >= 0 && !hasEmp(s, i)) {
          if (j === 1) {
            if (fwd[s] === 1) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FIL && fwd[prev + s - 1] === 1) {
            ok = 1;
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // Backward table.
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = hasFil(i, L) ? 0 : 1;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      // Cell i empty: blocks j.. fit in [i+1,L).
      if (line[i] !== FIL && bwd[base + i + 1] === 1) ok = 1;
      // Block j starts at i: it covers [i,e).
      if (ok === 0) {
        const e = i + len;
        if (e <= L && !hasEmp(i, e)) {
          if (j === k - 1) {
            if (bwd[k * W2 + e] === 1) ok = 1;
          } else if (e < L && line[e] !== FIL && bwd[next + e + 1] === 1) {
            ok = 1;
          }
        }
      }
      bwd[base + i] = ok;
    }
  }

  // Forced cells.
  for (let i = 0; i < L; i++) {
    if (line[i] !== UNK) {
      out[i] = line[i];
      continue;
    }
    let canEmpty = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + i] === 1 && bwd[j * W2 + i + 1] === 1) {
        canEmpty = 1;
        break;
      }
    }
    let canFill = 0;
    for (let j = 0; j < k && canFill === 0; j++) {
      const len = clue[j];
      const sMin = i - len + 1 < 0 ? 0 : i - len + 1;
      const sMax = i < L - len ? i : L - len;
      for (let s = sMin; s <= sMax; s++) {
        if (hasEmp(s, s + len)) continue;
        const e = s + len;
        let left = 0;
        if (j === 0) left = fwd[s] === 1 ? 1 : 0;
        else if (s >= 1 && line[s - 1] !== FIL && fwd[j * W1 + s - 1] === 1) left = 1;
        if (left === 0) continue;
        let right = 0;
        if (j === k - 1) right = bwd[k * W2 + e] === 1 ? 1 : 0;
        else if (e < L && line[e] !== FIL && bwd[(j + 1) * W2 + e + 1] === 1) right = 1;
        if (right === 1) {
          canFill = 1;
          break;
        }
      }
    }
    if (canEmpty === 0 && canFill === 0) return false;
    out[i] = canFill === 1 && canEmpty === 0 ? FIL : canFill === 0 && canEmpty === 1 ? EMP : UNK;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle solver
// ---------------------------------------------------------------------------

class Solver {
  constructor(width, height, rows, cols) {
    this.W = width;
    this.H = height;
    this.rows = rows;
    this.cols = cols;
    this.N = width * height;
    const maxL = Math.max(width, height);
    let maxK = 0;
    for (const c of rows) if (c.length > maxK) maxK = c.length;
    for (const c of cols) if (c.length > maxK) maxK = c.length;
    // Scratch, allocated once per puzzle. The DP tables use FIXED
    // strides (maxL+1 / maxL+2) so row and column calls cannot alias.
    this.S1 = maxL + 1;
    this.S2 = maxL + 2;
    this.fwd = new Uint8Array((maxK + 1) * this.S1);
    this.bwd = new Uint8Array((maxK + 1) * this.S2);
    this.pf = new Int32Array(maxL + 1);
    this.pe = new Int32Array(maxL + 1);
    this.rowBuf = new Int8Array(width);
    this.rowOut = new Int8Array(width);
    this.colBuf = new Int8Array(height);
    this.colOut = new Int8Array(height);
    this.work = 0; // line solves spent
    this.limit = 0; // work budget for this puzzle
    this.over = false; // budget exhausted
  }

  // Propagate on `grid` (changed in place) from the dirty lines given.
  // Returns 'solved' | 'stuck' | 'contradiction'. Sets this.over when
  // the work budget runs out (then the result is 'stuck').
  propagate(grid, rowDirty, colDirty) {
    const W = this.W;
    const H = this.H;
    let moved = true;
    while (moved) {
      moved = false;
      for (let y = 0; y < H; y++) {
        if (rowDirty[y] === 0) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          const v = grid[y * W + x];
          this.rowBuf[x] = v;
          if (v === UNK) unknown++;
        }
        if (unknown === 0) {
          if (!lineMatches(this.rowBuf, this.rows[y])) return 'contradiction';
          continue;
        }
        if (++this.work > this.limit) {
          this.over = true;
          return 'stuck';
        }
        if (!solveLine(this.rowBuf, this.rows[y], this.rowOut, this.fwd, this.bwd, this.pf, this.pe, this.S1, this.S2)) {
          return 'contradiction';
        }
        for (let x = 0; x < W; x++) {
          if (this.rowOut[x] !== this.rowBuf[x]) {
            grid[y * W + x] = this.rowOut[x];
            colDirty[x] = 1;
            moved = true;
          }
        }
      }
      for (let x = 0; x < W; x++) {
        if (colDirty[x] === 0) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) {
          const v = grid[y * W + x];
          this.colBuf[y] = v;
          if (v === UNK) unknown++;
        }
        if (unknown === 0) {
          if (!lineMatches(this.colBuf, this.cols[x])) return 'contradiction';
          continue;
        }
        if (++this.work > this.limit) {
          this.over = true;
          return 'stuck';
        }
        if (!solveLine(this.colBuf, this.cols[x], this.colOut, this.fwd, this.bwd, this.pf, this.pe, this.S1, this.S2)) {
          return 'contradiction';
        }
        for (let y = 0; y < H; y++) {
          if (this.colOut[y] !== this.colBuf[y]) {
            grid[y * W + x] = this.colOut[y];
            rowDirty[y] = 1;
            moved = true;
          }
        }
      }
    }
    for (let i = 0; i < this.N; i++) if (grid[i] === UNK) return 'stuck';
    return this.verify(grid) ? 'solved' : 'contradiction';
  }

  // Full-grid check against every clue.
  verify(grid) {
    const W = this.W;
    const H = this.H;
    for (let y = 0; y < H; y++) {
      if (!lineMatches(grid.subarray(y * W, (y + 1) * W), this.rows[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) this.colBuf[y] = grid[y * W + x];
      if (!lineMatches(this.colBuf.subarray(0, H), this.cols[x])) return false;
    }
    return true;
  }

  allDirty() {
    return [new Uint8Array(this.H).fill(1), new Uint8Array(this.W).fill(1)];
  }

  // Every placement of `clue` on `line` consistent with its known
  // cells (at most `cap` of them; null when there are more). Each
  // placement is an Int8Array of FIL/EMP.
  enumPlacements(line, clue, cap) {
    const L = line.length;
    const k = clue.length;
    const out = [];
    const cur = new Int8Array(L).fill(EMP);
    const rec = (j, pos) => {
      if (out.length >= cap) return;
      // The separator cell just before pos (after the previous block)
      // must be empty: a FIL there could be covered by no block.
      if (j > 0 && line[pos - 1] === FIL) return;
      if (j === k) {
        for (let i = pos; i < L; i++) if (line[i] === FIL) return;
        out.push(cur.slice());
        return;
      }
      const len = clue[j];
      let rest = 0;
      for (let t = j; t < k; t++) rest += clue[t] + (t > j ? 1 : 0);
      const lastStart = L - rest;
      for (let s = pos; s <= lastStart; s++) {
        let ok = true;
        for (let i = pos; i < s; i++) {
          if (line[i] === FIL) {
            ok = false;
            break;
          }
        }
        if (!ok) break; // a FIL in the gap blocks every later start too
        for (let i = s; i < s + len; i++) {
          if (line[i] === EMP) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        for (let i = s; i < s + len; i++) cur[i] = FIL;
        rec(j + 1, s + len + 1);
        for (let i = s; i < s + len; i++) cur[i] = EMP;
        if (out.length >= cap) return;
        if (line[s] === FIL) break; // the block must cover this FIL cell
      }
    };
    rec(0, 0);
    return out.length >= cap ? null : out;
  }

  // One trial: set `cell` to `value` on a copy and propagate from its
  // row and column only. Returns {status, grid}.
  trial(grid, cell, value) {
    const g = grid.slice();
    g[cell] = value;
    const rowDirty = new Uint8Array(this.H);
    const colDirty = new Uint8Array(this.W);
    rowDirty[(cell / this.W) | 0] = 1;
    colDirty[cell % this.W] = 1;
    const status = this.propagate(g, rowDirty, colDirty);
    return { status, grid: g };
  }

  // Cell probing on `grid` (changed in place): every unknown cell
  // tried both ways; a contradicting value is ruled out, cells both
  // trials agree on are kept. Stops after `capWork` line solves or
  // when a full pass moves nothing. Returns 'solved' | 'stuck' |
  // 'contradiction'.
  probe(grid, capWork) {
    let status = this.propagate(grid, ...this.allDirty());
    if (status !== 'stuck' || this.over) return status;
    for (let moved = true; moved && !this.over && this.work < capWork; ) {
      moved = false;
      for (let cell = 0; cell < this.N; cell++) {
        if (this.over || this.work >= capWork) return 'stuck';
        if (grid[cell] !== UNK) continue;
        const a = this.trial(grid, cell, FIL);
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMP);
        if (this.over || this.work >= capWork) return 'stuck';
        if (b.status === 'solved' && a.status === 'contradiction') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          for (let i = 0; i < this.N; i++) {
            if (grid[i] === UNK && a.grid[i] !== UNK && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            status = this.propagate(grid, ...this.allDirty());
            if (status !== 'stuck') return status;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // The branch line: the line (row or column) with unknowns whose
  // clue is tightest (smallest slack = length minus blocks minus the
  // mandatory gaps). Slack is a cheap proxy for the placement count,
  // so choosing costs O(lines x clue) and no DP counting at all.
  // Returns {isRow, index} or null when no line has unknowns.
  chooseBranchLine(grid) {
    const slackOf = (clue, L) => {
      let s = L - (clue.length - 1);
      for (const b of clue) s -= b;
      return s;
    };
    let best = null;
    let bestSlack = Infinity;
    for (let y = 0; y < this.H; y++) {
      let unknown = 0;
      for (let x = 0; x < this.W; x++) if (grid[y * this.W + x] === UNK) unknown++;
      if (unknown === 0) continue;
      const s = slackOf(this.rows[y], this.W);
      if (s < bestSlack) {
        bestSlack = s;
        best = { isRow: true, index: y };
      }
    }
    for (let x = 0; x < this.W; x++) {
      let unknown = 0;
      for (let y = 0; y < this.H; y++) if (grid[y * this.W + x] === UNK) unknown++;
      if (unknown === 0) continue;
      const s = slackOf(this.cols[x], this.H);
      if (s < bestSlack) {
        bestSlack = s;
        best = { isRow: false, index: x };
      }
    }
    return best;
  }

  // Depth-first search: propagate, then branch on the tightest line.
  // Its placements are enumerated (cap PLACEMENTS); each one is tried
  // with full propagation, contradictions are discarded, cells every
  // survivor agrees on are kept, and the search branches over the
  // survivors. When a line has too many placements, fall back to
  // branching on one of its cells (first unknown, filled first).
  // Returns the solved grid or null.
  dfs(grid, rowDirty, colDirty) {
    if (this.over) return null;
    if (++this.nodes > this.nodeLimit) {
      this.over = true;
      return null;
    }
    const status = this.propagate(grid, rowDirty, colDirty);
    if (this.over || status === 'contradiction') return null;
    if (status === 'solved') return grid;
    const branch = this.chooseBranchLine(grid);
    if (branch === null) return null;
    let line;
    let clue;
    if (branch.isRow) {
      for (let x = 0; x < this.W; x++) this.rowBuf[x] = grid[branch.index * this.W + x];
      line = this.rowBuf.subarray(0, this.W);
      clue = this.rows[branch.index];
    } else {
      for (let y = 0; y < this.H; y++) this.colBuf[y] = grid[y * this.W + branch.index];
      line = this.colBuf.subarray(0, this.H);
      clue = this.cols[branch.index];
    }
    const PLACEMENTS = 32;
    const placements = this.enumPlacements(line, clue, PLACEMENTS + 1);
    if (placements === null) {
      // Too many placements: branch on one cell of this line.
      let cell = -1;
      for (let i = 0; i < line.length; i++) {
        if (line[i] === UNK) {
          cell = branch.isRow ? branch.index * this.W + i : i * this.W + branch.index;
          break;
        }
      }
      if (cell < 0) return null;
      for (const v of [FIL, EMP]) {
        const g = grid.slice();
        g[cell] = v;
        const rd = new Uint8Array(this.H);
        const cd = new Uint8Array(this.W);
        rd[(cell / this.W) | 0] = 1;
        cd[cell % this.W] = 1;
        const r = this.dfs(g, rd, cd);
        if (r !== null) return r;
        if (this.over) return null;
      }
      return null;
    }
    this.work += placements.length * 2;
    // Placement trials: propagate each placement, keep survivors.
    const survivors = [];
    for (const p of placements) {
      if (this.over) return null;
      const g = grid.slice();
      const rd = new Uint8Array(this.H);
      const cd = new Uint8Array(this.W);
      if (branch.isRow) {
        for (let x = 0; x < this.W; x++) g[branch.index * this.W + x] = p[x];
        rd[branch.index] = 1;
        cd.fill(1);
      } else {
        for (let y = 0; y < this.H; y++) g[y * this.W + branch.index] = p[y];
        cd[branch.index] = 1;
        rd.fill(1);
      }
      const st = this.propagate(g, rd, cd);
      if (st === 'solved') return g;
      if (st === 'contradiction' || this.over) continue;
      survivors.push(g);
    }
    if (survivors.length === 0) return null;
    if (survivors.length === 1) {
      return this.dfs(survivors[0], new Uint8Array(this.H), new Uint8Array(this.W));
    }
    // Cells every survivor agrees on are forced; set them, then
    // branch over the survivors (already propagated).
    let agreed = 0;
    for (let i = 0; i < this.N; i++) {
      if (grid[i] !== UNK) continue;
      const v = survivors[0][i];
      if (v === UNK) continue;
      let all = true;
      for (let s = 1; s < survivors.length; s++) {
        if (survivors[s][i] !== v) {
          all = false;
          break;
        }
      }
      if (all) {
        grid[i] = v;
        agreed++;
      }
    }
    if (agreed > 0) {
      const st = this.propagate(grid, ...this.allDirty());
      if (st === 'solved') return grid;
      if (st === 'contradiction' || this.over) return null;
    }
    for (const s of survivors) {
      const r = this.dfs(s, new Uint8Array(this.H), new Uint8Array(this.W));
      if (r !== null) return r;
      if (this.over) return null;
    }
    return null;
  }

  solve(limit) {
    this.limit = limit;
    this.work = 0;
    this.over = false;
    this.nodes = 0;
    this.nodeLimit = 40000;
    const grid = new Int8Array(this.N);
    // Root probing first (capped at three quarters of the budget):
    // it settles much of the grid before any branching. Probe and
    // search share one budget — no reset — so a puzzle's total work
    // stays bounded by `limit` whatever the split is.
    const probeCap = Math.floor((limit * 3) / 4);
    const st = this.probe(grid, probeCap);
    if (st === 'solved') return { grid, solved: true, work: this.work };
    if (st === 'contradiction') return { grid, solved: false, work: this.work };
    const solved = this.dfs(grid, ...this.allDirty());
    if (solved !== null) return { grid: solved, solved: true, work: this.work };
    // Best effort: whatever propagation settles, unknowns as empty.
    const g2 = new Int8Array(this.N);
    this.work = 0;
    this.over = false;
    this.limit = 200000;
    this.propagate(g2, ...this.allDirty());
    return { grid: g2, solved: false, work: this.work };
  }

}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(grid, width, height) {
  const out = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FIL ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Work-budget table (deterministic, a function of puzzle size only):
//   budget = min(60000 + 260 * width * height, 200000) counted line solves,
//   except the big tier (a side of 60 or more), which is capped at 100000.
//   Examples: 10x10 -> 86000, 20x20 -> 164000, 30x30 -> 200000 (capped),
//   44x43 -> 200000, 60x70 -> 100000 (big-tier cap).
//   Calibration (measured 2 Dec on this VM): the most work any solved
//   practice instance needed was 75217 (i005, 44x43); the next was 8306
//   (i006) and the small tiers under 1000. The big tier's cap of 100000
//   sits ~33% above that largest solved work, yet halves the burn of a
//   capped big puzzle (~2.8 s instead of ~5.5 s): no 60-70 instance has
//   ever been solved by this solver, even with a 20M-work budget (i007
//   unsolved in 300 s), so the lower cap costs ~zero score and keeps a
//   full set well inside the 60 s wall. Root probing is capped at 3/4 of
//   the budget and shares the same budget as DFS, so a puzzle's total
//   work never exceeds `limit`; DFS additionally stops at 40000 nodes.
//   On exhaustion (or a contradictory input) solve() falls back to a
//   best-effort propagation pass (fresh 200000 budget) and the driver
//   still writes a well-formed grid — never a crash, never a missing file.
function budgetFor(width, height) {
  const area = width * height;
  const budget = 60000 + 260 * area;
  if (Math.max(width, height) >= 60) return Math.min(budget, 100000);
  return Math.min(budget, 200000);
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(OUTPUT_DIR, { recursive: true });
// NOTE: never chmod OUTPUT_DIR itself — in the grader sandbox /output is
// owned by root and chmod on it fails with EPERM (exit 1). Only the
// per-instance folders/files inside it get chmodded (see below).

for (const id of readdirSync(INPUT_DIR).sort()) {
  let width = 1;
  let height = 1;
  let text = null;
  try {
    const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    width = puzzle.width;
    height = puzzle.height;
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      // Non-finite / non-positive size (e.g. a "garbage" header parses to
      // NaN): fall back to a valid 1x1 grid, as for an unparsable file.
      width = 1;
      height = 1;
      text = gridText(new Int8Array(1), 1, 1);
    } else {
      const solver = new Solver(width, height, puzzle.rows, puzzle.cols);
      const result = solver.solve(budgetFor(width, height));
      text = gridText(result.grid, width, height);
    }
  } catch {
    // Never crash and never leave an instance unanswered: emit a
    // well-formed grid of the parsed size (or 1x1 if unparsable).
    const grid = new Int8Array(width * height);
    text = gridText(grid, width, height);
  }
  const dir = join(OUTPUT_DIR, id);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755); // immediately after creation — v1.5.342
  const file = join(dir, 'solution.txt');
  writeFileSync(file, text);
  chmodSync(file, 0o644);
}
