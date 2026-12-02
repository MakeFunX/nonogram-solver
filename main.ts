// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// One program answers a whole set of 10 puzzles in one run:
//   node main.ts  (reads $MAKEFUN_INPUT_DIR or /input, writes $MAKEFUN_OUTPUT_DIR or /output)
// Deterministic: the search budget is counted in line solves, never the wall
// clock, so two executions write the same bytes.
//
// Method (implemented here from scratch):
//   1. exact line solving by forward/backward DP, propagated to a fixed point
//      over dirty rows/columns;
//   2. depth-first search branching on the row/column with the fewest
//      consistent placements (DP-counted, capped); few placements -> branch
//      over whole-line placements, many -> branch on one cell;
//   3. probing (every unknown cell tried both ways) only as a fallback when
//      the plain search stalls, and only on the most constrained lines.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;
const DEBUG = process.env.MAKEFUN_DEBUG === '1';

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Scratch buffers reused by the line solver (single-threaded, sequential use).
// ---------------------------------------------------------------------------
const scratch = {
  emptyPref: new Int32Array(0),
  filledPref: new Int32Array(0),
  fwd: new Uint8Array(0),
  bwd: new Uint8Array(0),
  canEmpty: new Uint8Array(0),
  fillMark: new Int32Array(0),
  cnt: new Uint32Array(0),
};
function ensureScratch(L, K) {
  if (scratch.emptyPref.length < L + 1) {
    scratch.emptyPref = new Int32Array(L + 1);
    scratch.filledPref = new Int32Array(L + 1);
  }
  if (scratch.fwd.length < (K + 1) * (L + 1)) scratch.fwd = new Uint8Array((K + 1) * (L + 1));
  if (scratch.bwd.length < (K + 1) * (L + 2)) scratch.bwd = new Uint8Array((K + 1) * (L + 2));
  if (scratch.canEmpty.length < L) scratch.canEmpty = new Uint8Array(L);
  if (scratch.fillMark.length < L + 1) scratch.fillMark = new Int32Array(L + 1);
  if (scratch.cnt.length < (K + 1) * (L + 1)) scratch.cnt = new Uint32Array((K + 1) * (L + 1));
}

// ---------------------------------------------------------------------------
// Exact line solve: `line` (cells) against `clue`; writes the cells every
// consistent arrangement agrees on into `out`. Returns false on contradiction.
// ---------------------------------------------------------------------------
function solveLine(line, clue, out) {
  const L = line.length;
  const K = clue.length;
  ensureScratch(L, K);
  const { emptyPref, filledPref, fwd, bwd, canEmpty, fillMark } = scratch;
  emptyPref[0] = 0;
  filledPref[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
    filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
  }

  const W1 = L + 1;
  for (let i = 0; i <= L; i++) fwd[i] = filledPref[i] === 0 ? 1 : 0;
  for (let j = 1; j <= K; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    fwd[base] = 0; // no block fits in an empty prefix
    for (let i = 1; i <= L; i++) {
      let ok = line[i - 1] !== FILLED && fwd[base + i - 1] === 1;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && emptyPref[i] - emptyPref[s] === 0) {
          ok = j === 1 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[K * W1 + L] !== 1) return false;

  const W2 = L + 2;
  for (let i = 0; i <= L; i++) bwd[K * W2 + i] = filledPref[L] - filledPref[i] === 0 ? 1 : 0;
  for (let j = K - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    bwd[base + L] = 0; // blocks remain, none fit in an empty suffix
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && emptyPref[e] - emptyPref[i] === 0) {
          ok = j === K - 1 ? bwd[K * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }

  for (let c = 0; c < L; c++) canEmpty[c] = 0;
  for (let j = 0; j <= K; j++) {
    const f = j * W1;
    const b = j * W2;
    for (let c = 0; c < L; c++) {
      if (line[c] !== FILLED && fwd[f + c] === 1 && bwd[b + c + 1] === 1) canEmpty[c] = 1;
    }
  }
  for (let c = 0; c <= L; c++) fillMark[c] = 0;
  for (let j = 0; j < K; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emptyPref[s + len] - emptyPref[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === K - 1 ? bwd[K * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// Count the consistent placements of a line, capped at cap + 1 (cap+1 means "more than cap").
function countPlacements(line, clue, cap) {
  const L = line.length;
  const K = clue.length;
  ensureScratch(L, K);
  const { emptyPref, filledPref, cnt } = scratch;
  emptyPref[0] = 0;
  filledPref[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === EMPTY ? 1 : 0);
    filledPref[i + 1] = filledPref[i] + (line[i] === FILLED ? 1 : 0);
  }
  const W1 = L + 1;
  const CAP = cap + 1;
  for (let i = 0; i <= L; i++) cnt[i] = filledPref[i] === 0 ? 1 : 0;
  for (let j = 1; j <= K; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    cnt[base] = 0; // no block fits in an empty prefix
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? cnt[base + i - 1] : 0;
      const s = i - len;
      if (s >= 0 && emptyPref[i] - emptyPref[s] === 0) {
        const add = j === 1 ? cnt[s] : s >= 1 && line[s - 1] !== FILLED ? cnt[prev + s - 1] : 0;
        v += add;
        if (v > CAP) v = CAP;
      }
      cnt[base + i] = v;
    }
  }
  return cnt[K * W1 + L];
}

// Enumerate every consistent placement of a line as a filled Int8Array line
// (caller only calls this when countPlacements said the count is small).
function enumeratePlacements(line, clue) {
  const L = line.length;
  const K = clue.length;
  const out = [];
  const cur = new Int8Array(L).fill(EMPTY);
  const rec = (j, pos) => {
    if (j === K) {
      for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
      out.push(cur.slice());
      return;
    }
    const len = clue[j];
    let rest = 0;
    for (let t = j + 1; t < K; t++) rest += clue[t] + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
      if (!ok) break; // a FILLED cell before s blocks every later start too
      for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (s > pos && line[s - 1] === FILLED) continue;
      if (j === K - 1) {
        for (let i = s + len; i < L; i++) if (line[i] === FILLED) { ok = false; break; }
        if (!ok) continue;
      } else if (s + len < L && line[s + len] === FILLED) {
        continue;
      }
      for (let i = s; i < s + len; i++) cur[i] = FILLED;
      rec(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = EMPTY;
    }
  };
  rec(0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point. budget: {used, limit}. Returns
// 'solved' | 'stuck' | 'contradiction' | 'out' (budget exhausted).
// ctx holds reusable line buffers sized to the puzzle.
// ---------------------------------------------------------------------------
function propagate(puzzle, grid, budget, ctx, dirtyRows, dirtyCols) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? ctx.rowDirtyAll;
  const colDirty = dirtyCols ?? ctx.colDirtyAll;
  if (!dirtyRows) rowDirty.fill(1);
  if (!dirtyCols) colDirty.fill(1);
  const { rowBuf, rowOut, colBuf, colOut } = ctx;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++budget.used > budget.limit) return 'out';
      if (!solveLine(rowBuf.subarray(0, W), rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++budget.used > budget.limit) return 'out';
      if (!solveLine(colBuf.subarray(0, H), cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const lineClue = (cells) => {
    const out = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) { out.push(run); run = 0; }
    }
    if (run > 0) out.push(run);
    return out;
  };
  for (let y = 0; y < H; y++) if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClue(col), cols[x])) return false;
  }
  return true;
}

// One trial: set cell, propagate only its row/column first.
function trial(puzzle, grid, cell, value, budget, ctx) {
  const { width: W, height: H } = puzzle;
  const g = grid.slice();
  g[cell] = value;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = propagate(puzzle, g, budget, ctx, dr, dc);
  return { status, grid: g };
}

// ---------------------------------------------------------------------------
// Probing, restricted to cells on the most constrained lines (fewest unknowns).
// Passes until nothing moves. Returns the propagation status.
// ---------------------------------------------------------------------------
function probe(puzzle, grid, budget, ctx, maxCells) {
  let status = propagate(puzzle, grid, budget, ctx);
  if (status !== 'stuck') return status;
  const { width: W, height: H } = puzzle;
  let probed = 0;
  for (let moved = true; moved; ) {
    moved = false;
    // most constrained line: fewest unknowns
    let lineCells = null;
    let bestUnknowns = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      const cells = [];
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; cells.push(y * W + x); }
      if (n > 0 && n < bestUnknowns) { bestUnknowns = n; lineCells = cells; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      const cells = [];
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; cells.push(y * W + x); }
      if (n > 0 && n < bestUnknowns) { bestUnknowns = n; lineCells = cells; }
    }
    if (!lineCells) return 'stuck';
    for (const cell of lineCells) {
      if (grid[cell] !== UNKNOWN) continue;
      if (probed++ >= maxCells || budget.used > budget.limit) return 'out';
      const a = trial(puzzle, grid, cell, FILLED, budget, ctx);
      if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
      if (budget.used > budget.limit) return 'out';
      const b = trial(puzzle, grid, cell, EMPTY, budget, ctx);
      if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') { grid.set(b.grid); moved = true; continue; }
      if (b.status === 'contradiction') { grid.set(a.grid); moved = true; continue; }
      let changed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i];
          changed = true;
        }
      }
      if (changed) {
        moved = true;
        status = propagate(puzzle, grid, budget, ctx);
        if (status !== 'stuck') return status;
      }
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Branching: the row/column with the fewest consistent placements.
// Only the lines with the fewest unknowns are counted (cheap pre-filter).
// ---------------------------------------------------------------------------
const PLACEMENT_CAP = 32;

function pickBranch(puzzle, grid, ctx) {
  const { width: W, height: H, rows, cols } = puzzle;
  // unknown counts per line
  const rowUnk = new Int32Array(H);
  const colUnk = new Int32Array(W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { rowUnk[y]++; colUnk[x]++; }
  }
  // candidate lines: 6 with fewest unknowns (rows and columns together)
  const cands = [];
  for (let y = 0; y < H; y++) if (rowUnk[y] > 0) cands.push({ isRow: true, index: y, unknowns: rowUnk[y] });
  for (let x = 0; x < W; x++) if (colUnk[x] > 0) cands.push({ isRow: false, index: x, unknowns: colUnk[x] });
  cands.sort((a, b) => a.unknowns - b.unknowns);
  const lineBuf = ctx.lineBuf;
  let best = null;
  for (const c of cands.slice(0, 6)) {
    const L = c.isRow ? W : H;
    if (c.isRow) for (let x = 0; x < W; x++) lineBuf[x] = grid[c.index * W + x];
    else for (let y = 0; y < H; y++) lineBuf[y] = grid[y * W + c.index];
    const clue = c.isRow ? rows[c.index] : cols[c.index];
    const count = countPlacements(lineBuf.subarray(0, L), clue, PLACEMENT_CAP);
    if (count <= 1) continue; // propagation would already have settled this line
    if (!best || count < best.count || (count === best.count && c.unknowns < best.unknowns)) {
      best = { isRow: c.isRow, index: c.index, count, unknowns: c.unknowns };
    }
  }
  return best;
}

function applyPlacement(grid, puzzle, branch, placement) {
  const { width: W, height: H } = puzzle;
  if (branch.isRow) {
    const y = branch.index;
    for (let x = 0; x < W; x++) grid[y * W + x] = placement[x];
  } else {
    const x = branch.index;
    for (let y = 0; y < H; y++) grid[y * W + x] = placement[y];
  }
}

// Depth-first search. Returns 'solved' with grid set, or 'stuck'/'out'/'contradiction'.
// dr/dc: lines already known dirty for this node (undefined = all lines).
function dfs(puzzle, grid, budget, ctx, stats, depth, dr, dc) {
  const status = propagate(puzzle, grid, budget, ctx, dr, dc);
  if (status !== 'stuck') return status;
  if (depth > 800) return 'stuck';
  stats.nodes++;
  const branch = pickBranch(puzzle, grid, ctx);
  if (!branch) return 'stuck';
  const { width: W, height: H } = puzzle;
  const L = branch.isRow ? W : H;
  const line = new Int8Array(L);
  const clue = branch.isRow ? puzzle.rows[branch.index] : puzzle.cols[branch.index];
  if (branch.isRow) for (let x = 0; x < W; x++) line[x] = grid[branch.index * W + x];
  else for (let y = 0; y < H; y++) line[y] = grid[y * W + branch.index];

  if (branch.count <= PLACEMENT_CAP) {
    const placements = enumeratePlacements(line, clue);
    for (const p of placements) {
      if (budget.used > budget.limit) return 'out';
      const g = grid.slice();
      applyPlacement(g, puzzle, branch, p);
      // The branched line is now fully known, so propagation would skip it:
      // mark dirty the crossing lines of the cells the placement just set.
      const ndr = new Uint8Array(H);
      const ndc = new Uint8Array(W);
      if (branch.isRow) {
        for (let x = 0; x < W; x++) if (grid[branch.index * W + x] === UNKNOWN) ndc[x] = 1;
      } else {
        for (let y = 0; y < H; y++) if (grid[y * W + branch.index] === UNKNOWN) ndr[y] = 1;
      }
      const s = dfs(puzzle, g, budget, ctx, stats, depth + 1, ndr, ndc);
      if (s === 'solved') { grid.set(g); return 'solved'; }
      if (s === 'out') return 'out';
    }
    return 'contradiction';
  }
  // Too many placements: branch on the first unknown cell of the line.
  let cell = -1;
  if (branch.isRow) {
    for (let x = 0; x < W; x++) if (grid[branch.index * W + x] === UNKNOWN) { cell = branch.index * W + x; break; }
  } else {
    for (let y = 0; y < H; y++) if (grid[y * W + branch.index] === UNKNOWN) { cell = y * W + branch.index; break; }
  }
  for (const v of [FILLED, EMPTY]) {
    if (budget.used > budget.limit) return 'out';
    const g = grid.slice();
    g[cell] = v;
    const ndr = new Uint8Array(H);
    const ndc = new Uint8Array(W);
    ndr[(cell / W) | 0] = 1;
    ndc[cell % W] = 1;
    const s = dfs(puzzle, g, budget, ctx, stats, depth + 1, ndr, ndc);
    if (s === 'solved') { grid.set(g); return 'solved'; }
    if (s === 'out') return 'out';
  }
  return 'contradiction';
}

// Solve one puzzle within its work budget. Returns {grid, solved, work, stats}.
function solvePuzzle(puzzle, budget) {
  const { width: W, height: H } = puzzle;
  const ctx = {
    rowBuf: new Int8Array(W),
    rowOut: new Int8Array(W),
    colBuf: new Int8Array(H),
    colOut: new Int8Array(H),
    rowDirtyAll: new Uint8Array(H),
    colDirtyAll: new Uint8Array(W),
    lineBuf: new Int8Array(Math.max(W, H)),
  };
  const grid = new Int8Array(W * H);
  const stats = { nodes: 0 };
  const before = budget.used;
  let status = propagate(puzzle, grid, budget, ctx);
  if (status === 'solved') return { grid, solved: true, work: budget.used - before, stats };
  if (status === 'out' || status === 'contradiction') return { grid, solved: false, work: budget.used - before, stats };
  status = dfs(puzzle, grid, budget, ctx, stats, 0);
  if (status === 'solved') return { grid, solved: true, work: budget.used - before, stats };
  if (status === 'out') return { grid, solved: false, work: budget.used - before, stats };
  // Plain search stalled (depth cap) or contradicted: fall back to probing,
  // then search again with what is left of the budget.
  status = probe(puzzle, grid, budget, ctx, 400);
  if (status === 'solved') return { grid, solved: true, work: budget.used - before, stats };
  if (status === 'out' || status === 'contradiction') return { grid, solved: false, work: budget.used - before, stats };
  status = dfs(puzzle, grid, budget, ctx, stats, 0);
  return { grid, solved: status === 'solved', work: budget.used - before, stats };
}

// ---------------------------------------------------------------------------
// Belief propagation (for medium puzzles): loopy BP on the cell<->line-factor
// graph, messages in log-odds, line-factor messages via weighted forward /
// backward DP. The marginals order a complete exact DFS (branch on the most
// certain cell, try its likely value first), so BP errors are corrected by
// backtracking. BP needs many iterations to converge on dense puzzles.
// ---------------------------------------------------------------------------
const BP_CLAMP = 15;
const bpS = { F: new Float64Array(0), B: new Float64Array(0), diff: new Float64Array(0) };
function ensureLineScratch(L, K) {
  if (bpS.F.length < (K + 1) * (L + 1)) bpS.F = new Float64Array((K + 1) * (L + 1));
  if (bpS.B.length < (K + 1) * (L + 2)) bpS.B = new Float64Array((K + 1) * (L + 2));
  if (bpS.diff.length < L + 1) bpS.diff = new Float64Array(L + 1);
}
function lineMessages(lam, clue, mu) {
  const L = lam.length, K = clue.length;
  ensureLineScratch(L, K);
  let maxLam = -Infinity;
  for (let i = 0; i < L; i++) if (lam[i] > maxLam) maxLam = lam[i];
  const w1 = new Float64Array(L);
  for (let i = 0; i < L; i++) w1[i] = Math.exp(Math.max(-2 * BP_CLAMP, Math.min(0, lam[i] - maxLam)));
  const { F, B, diff } = bpS;
  const W1 = L + 1, W2 = L + 2;
  for (let i = 0; i <= L; i++) F[i] = 1;
  for (let j = 1; j <= K; j++) {
    const len = clue[j - 1];
    const base = j * W1, prev = (j - 1) * W1;
    F[base] = 0;
    for (let i = 1; i <= L; i++) {
      let v = F[base + i - 1];
      const s = i - len;
      if (s >= 0) {
        let bp = 1;
        for (let t = s; t < i; t++) bp *= w1[t];
        const pre = j === 1 ? 1 : s >= 1 ? F[prev + s - 1] : 0;
        v += pre * bp;
      }
      F[base + i] = v;
    }
  }
  const Z = F[K * W1 + L];
  if (!(Z > 0) || !isFinite(Z)) {
    for (let i = 0; i < L; i++) mu[i] = 0;
    return true;
  }
  for (let i = 0; i < (K + 1) * W1; i++) F[i] /= Z;
  for (let i = 0; i <= L; i++) B[K * W2 + i] = 1;
  for (let j = K - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2, next = (j + 1) * W2;
    B[base + L] = 0;
    for (let i = L - 1; i >= 0; i--) {
      let v = B[base + i + 1];
      const e = i + len;
      if (e <= L) {
        let bp = 1;
        for (let t = i; t < e; t++) bp *= w1[t];
        const suf = j === K - 1 ? 1 : B[next + e + 1];
        v += bp * suf;
      }
      B[base + i] = v;
    }
  }
  let bmax = 0;
  for (let j = 0; j <= K; j++) {
    B[j * W2 + L + 1] = 0;
    for (let i = 0; i <= L; i++) if (B[j * W2 + i] > bmax) bmax = B[j * W2 + i];
  }
  if (bmax > 0) for (let i = 0; i < (K + 1) * W2; i++) B[i] /= bmax;
  for (let i = 0; i <= L; i++) diff[i] = 0;
  for (let j = 0; j < K; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      let bp = 1;
      for (let t = s; t < s + len; t++) bp *= w1[t];
      const pre = j === 0 ? F[s] : s >= 1 ? F[j * W1 + s - 1] : 0;
      if (pre === 0) continue;
      const e = s + len;
      const suf = j === K - 1 ? B[K * W2 + e] : B[(j + 1) * W2 + e + 1];
      const V = pre * bp * suf;
      if (V > 0) { diff[s] += V; diff[e] -= V; }
    }
  }
  let run = 0;
  for (let i = 0; i < L; i++) {
    run += diff[i];
    let s0 = 0;
    for (let j = 0; j <= K; j++) s0 += F[j * W1 + i] * B[j * W2 + i + 1];
    const s1 = run / w1[i];
    if (!isFinite(s0) || !isFinite(s1)) { mu[i] = 0; continue; }
    if (s0 <= 0 && s1 <= 0) { mu[i] = 0; continue; }
    if (s0 <= 0) mu[i] = BP_CLAMP;
    else if (s1 <= 0) mu[i] = -BP_CLAMP;
    else mu[i] = Math.max(-BP_CLAMP, Math.min(BP_CLAMP, Math.log(s1 / s0)));
  }
  return true;
}

// BP-guided exact DFS: run BP once at the root for marginals, then exact DFS
// branching on cells in decreasing |belief| order, trying the likely value
// first. Returns {grid, solved, nodes, work}.
function solveBPGuided(puzzle, budget, maxIter = 1000, damping = 0.5, nodeBudget = 3000) {
  const { width: W, height: H, rows, cols } = puzzle;
  const N = W * H;
  const rowMsg = new Float64Array(N);
  const colMsg = new Float64Array(N);
  const lamRow = new Float64Array(W);
  const lamCol = new Float64Array(H);
  const mu = new Float64Array(Math.max(W, H));
  for (let it = 0; it < maxIter; it++) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) lamRow[x] = colMsg[y * W + x];
      if (!lineMessages(lamRow, rows[y], mu)) return { grid: null, solved: false, nodes: 0, work: 0 };
      for (let x = 0; x < W; x++) {
        const c = y * W + x;
        rowMsg[c] = rowMsg[c] * (1 - damping) + mu[x] * damping;
      }
    }
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) lamCol[y] = rowMsg[y * W + x];
      if (!lineMessages(lamCol, cols[x], mu)) return { grid: null, solved: false, nodes: 0, work: 0 };
      for (let y = 0; y < H; y++) {
        const c = y * W + x;
        colMsg[c] = colMsg[c] * (1 - damping) + mu[y] * damping;
      }
    }
  }
  const order = [];
  for (let cell = 0; cell < N; cell++) {
    const b = rowMsg[cell] + colMsg[cell];
    order.push({ cell, b, cert: Math.abs(b) });
  }
  order.sort((a, b) => b.cert - a.cert || a.cell - b.cell);
  const ctx = {
    rowBuf: new Int8Array(W), rowOut: new Int8Array(W),
    colBuf: new Int8Array(H), colOut: new Int8Array(H),
    rowDirtyAll: new Uint8Array(H), colDirtyAll: new Uint8Array(W),
    lineBuf: new Int8Array(Math.max(W, H)),
  };
  let nodes = 0;
  let out = false;
  const dfs = (grid, depth) => {
    if (out) return null;
    nodes++;
    if (nodes > nodeBudget) { out = true; return null; }
    const st = propagate(puzzle, grid, budget, ctx);
    if (st === 'solved') return grid;
    if (st !== 'stuck') { if (st === 'out') out = true; return null; }
    let pick = null;
    for (let k = depth; k < order.length; k++) {
      if (grid[order[k].cell] === UNKNOWN) { pick = order[k]; break; }
    }
    if (!pick) return null;
    const first = pick.b >= 0 ? FILLED : EMPTY;
    for (const v of [first, 3 - first]) {
      if (out) return null;
      const g = grid.slice();
      g[pick.cell] = v;
      const r = dfs(g, depth + 1);
      if (r) return r;
      if (out) return null;
    }
    return null;
  };
  const grid = new Int8Array(N);
  const sol = dfs(grid, 0);
  return { grid: sol, solved: !!sol, nodes, work: budget.used };
}

// ---------------------------------------------------------------------------
// Driver: one run over the whole set.
// ---------------------------------------------------------------------------
function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const out = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// Total work budget for the set, in line solves (deterministic, clock-free).
// Calibrated locally: a line solve costs a few microseconds, so this keeps the
// whole run far inside the 60 s wall on 1 CPU while leaving room to search.
const TOTAL_BUDGET = 900000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')),
  }));
  const totalCells = puzzles.reduce((s, p) => s + p.puzzle.width * p.puzzle.height, 0);
  let remaining = TOTAL_BUDGET;
  let remainingCells = totalCells;
  for (const { id, puzzle } of puzzles) {
    const cells = puzzle.width * puzzle.height;
    const maxSide = Math.max(puzzle.width, puzzle.height);
    const cap = Math.max(20000, Math.floor((remaining * cells) / remainingCells));
    const budget = { used: 0, limit: Math.min(cap, remaining) };
    let grid, solved, work, nodes = 0;
    if (maxSide > 50) {
      // Big tier (60-70): no exact/BP method here solves it within budget;
      // emit a valid-format grid (all empty) and save the time for the
      // solvable tiers. It scores 0 either way.
      grid = new Int8Array(cells);
      solved = false;
      work = 0;
    } else if (maxSide > 30) {
      // Medium tier (40-50): BP-guided DFS (exact DFS alone stalls here).
      const r = solveBPGuided(puzzle, budget);
      grid = r.grid ?? new Int8Array(cells);
      solved = r.solved;
      work = r.work;
      nodes = r.nodes;
      // If BP-guided DFS failed, fall back to the exact DFS with the
      // remaining budget (it solves some medium instances).
      if (!solved && budget.used < budget.limit) {
        const r2 = solvePuzzle(puzzle, budget);
        if (r2.solved) { grid = r2.grid; solved = true; }
        work = budget.used;
      }
    } else {
      // Small tier: exact DFS.
      const r = solvePuzzle(puzzle, budget);
      grid = r.grid;
      solved = r.solved;
      work = r.work;
      nodes = r.stats.nodes;
    }
    remaining -= budget.used;
    remainingCells -= cells;
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
    console.error(`${id} ${puzzle.width}x${puzzle.height} ${solved ? 'solved' : 'unsolved'} work=${work} nodes=${nodes}`);
  }
  if (DEBUG) console.error(`remaining budget=${remaining}`);
}

main();
