// Rubik's Cube solver for make.fun's rubiks-cube-solver-01 (run 20261206).
//
// Design: a Kociemba two-phase solver written from scratch, tuned for this
// contest's shallow scrambles (16-18 moves, par = scramble length - 2). The
// house baseline (cubejs two-phase) stops at its first solution of at most 22
// moves; this solver keeps searching: it enumerates many phase-1 solutions at
// growing depths and solves phase 2 optimally under a shrinking total-length
// cap, and it retries the whole search on the cube inverted and rotated to
// the other two axes, since each view splits the work differently and often
// lands a shorter total. Every candidate is verified against the original
// cube before it is accepted.
//
// Determinism: every search is bounded by fixed node/solution counts, never
// by the clock, so two executions write byte-identical outputs. The program
// reads no clock, no environment (beyond the input/output dir variables the
// harness itself sets), and nothing outside /input and /output.
//
// Safety: any failure while solving one cube degrades to a shorter search,
// and any failure at all still writes an (empty) solution file for every
// instance and exits 0, so the run always completes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Conventions follow the contest's cube definition: corners
// URF UFL ULB UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB FR FL BL BR,
// faces in the order U R F D L B. A move number is face * 3 + power, power 0 a
// clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// The six clockwise quarter turns as cubie permutations/orientation deltas.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** Composition a after b under the contest's multiply convention. */
function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = b.cp[i]; cp[i] = a.cp[f]; co[i] = (a.co[f] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = b.ep[i]; ep[i] = a.ep[f]; eo[i] = (a.eo[f] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

/** MOVES[m]: the cubie transform of move number m (all 18 moves). */
const MOVES = [];
for (let face = 0; face < 6; face++) {
  let cur = IDENTITY;
  for (let p = 0; p < 3; p++) { cur = compose(cur, BASIC[face]); MOVES.push(cur); }
}

/** Applies move m to a cubie state {cp, co, ep, eo} of plain arrays, in place via scratch. */
function applyMove(st, m) {
  const mv = MOVES[m];
  const cp = st.cp, co = st.co, ep = st.ep, eo = st.eo;
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = mv.cp[i]; ncp[i] = cp[f]; nco[i] = (co[f] + mv.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = mv.ep[i]; nep[i] = ep[f]; neo[i] = (eo[f] + mv.eo[i]) % 2; }
  st.cp = ncp; st.co = nco; st.ep = nep; st.eo = neo;
  return st;
}

function cloneState(st) { return { cp: st.cp.slice(), co: st.co.slice(), ep: st.ep.slice(), eo: st.eo.slice() }; }

function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// Facelet <-> cubie conversion (the contest's net and colour tables).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The cubie state a 54-letter facelet string names, or null when it names none. */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = cloneState(IDENTITY);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]], c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); st.cp[i] = j; st.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); st.ep[i] = j; st.eo[i] = o;
  }
  return st;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Coordinates and their move tables.
//   twist  0..2186   corner orientation (first 7 corners, base 3)
//   flip   0..2047   edge orientation (first 11 edges, binary)
//   slice  0..494    positions of the 4 slice edges (combinadic rank)
//   cp     0..40319  corner permutation (Lehmer rank)
//   ep2    0..40319  permutation of the 8 U/D edges in phase 2 (Lehmer rank)
//   slice2 0..23     permutation of the slice edges inside their layer
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push([]); for (let k = 0; k <= 12; k++) BINOM[n].push(k > n ? 0 : k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]); }

function rankPerm(p) {
  let r = 0;
  for (let i = 0; i < p.length; i++) { let c = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++; r += c * FACT[p.length - 1 - i]; }
  return r;
}
function unrankPerm(rank, n) {
  const p = [], used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let c = (rank / FACT[n - 1 - i]) | 0; rank -= c * FACT[n - 1 - i];
    for (let j = 0; j < n; j++) { if (used[j]) continue; if (c === 0) { p.push(j); used[j] = true; break; } c--; }
  }
  return p;
}

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }

function sliceOf(ep) {
  const q = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) q.push(i);
  let r = 0; for (let j = 0; j < 4; j++) r += BINOM[q[j]][j + 1];
  return r;
}
function unrankSlice(rank) {
  const q = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let x = j;
    while (BINOM[x + 1][j + 1] <= rank) x++;
    q[j] = x; rank -= BINOM[x][j + 1];
  }
  return q;
}

const SLICE_SOLVED = 494; // slice edges on positions 8,9,10,11

// Move tables, flat: table[coord * 18 + move].
const twistMove = new Uint16Array(2187 * 18);
const flipMove = new Uint16Array(2048 * 18);
const sliceMove = new Uint16Array(495 * 18);
const cpMove = new Uint16Array(40320 * 18);
const ep2Move = new Uint16Array(40320 * 18);
const slice2Move = new Uint16Array(24 * 18);

function buildMoveTables() {
  for (let c = 0; c < 2187; c++) {
    const st = cloneState(IDENTITY);
    let t = c, sum = 0;
    for (let i = 6; i >= 0; i--) { st.co[i] = t % 3; sum += st.co[i]; t = (t / 3) | 0; }
    st.co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) { const s2 = cloneState(st); applyMove(s2, m); twistMove[c * 18 + m] = twistOf(s2.co); }
  }
  for (let c = 0; c < 2048; c++) {
    const st = cloneState(IDENTITY);
    let sum = 0;
    for (let i = 0; i < 11; i++) { st.eo[i] = (c >> (10 - i)) & 1; sum += st.eo[i]; }
    st.eo[11] = sum % 2;
    for (let m = 0; m < 18; m++) { const s2 = cloneState(st); applyMove(s2, m); flipMove[c * 18 + m] = flipOf(s2.eo); }
  }
  for (let c = 0; c < 495; c++) {
    const st = cloneState(IDENTITY);
    const q = unrankSlice(c), rest = [0, 1, 2, 3, 4, 5, 6, 7];
    st.ep = new Array(12);
    for (let j = 0; j < 4; j++) st.ep[q[j]] = 8 + j;
    let k = 0;
    for (let i = 0; i < 12; i++) if (st.ep[i] === undefined) st.ep[i] = rest[k++];
    for (let m = 0; m < 18; m++) { const s2 = cloneState(st); applyMove(s2, m); sliceMove[c * 18 + m] = sliceOf(s2.ep); }
  }
  for (let c = 0; c < 40320; c++) {
    const st = cloneState(IDENTITY);
    st.cp = unrankPerm(c, 8);
    for (let m = 0; m < 18; m++) { const s2 = cloneState(st); applyMove(s2, m); cpMove[c * 18 + m] = rankPerm(s2.cp); }
  }
  for (let c = 0; c < 40320; c++) {
    const st = cloneState(IDENTITY);
    st.ep = unrankPerm(c, 8).concat([8, 9, 10, 11]);
    for (let m = 0; m < 18; m++) {
      const s2 = cloneState(st); applyMove(s2, m);
      let ok = true; for (let i = 0; i < 8; i++) if (s2.ep[i] >= 8) { ok = false; break; }
      ep2Move[c * 18 + m] = ok ? rankPerm(s2.ep.slice(0, 8)) : 0;
    }
  }
  for (let c = 0; c < 24; c++) {
    const st = cloneState(IDENTITY);
    st.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(unrankPerm(c, 4).map((x) => x + 8));
    for (let m = 0; m < 18; m++) {
      const s2 = cloneState(st); applyMove(s2, m);
      let ok = true; for (let i = 8; i < 12; i++) if (s2.ep[i] < 8) { ok = false; break; }
      slice2Move[c * 18 + m] = ok ? rankPerm(s2.ep.slice(8).map((x) => x - 8)) : 0;
    }
  }
}

// Pruning tables by breadth-first search over coordinate pairs.
function bfsPrune(size, root, step) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[root] = 0; queue[tail++] = root;
  while (head < tail) {
    const cur = queue[head++], d = dist[cur] + 1;
    step(cur, (nxt) => { if (dist[nxt] < 0) { dist[nxt] = d; queue[tail++] = nxt; } });
  }
  return dist;
}

const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

let pruneTS, pruneFS, pruneCPS, pruneEPS;

function buildPruneTables() {
  pruneTS = bfsPrune(2187 * 495, SLICE_SOLVED, (cur, emit) => {
    const t = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(twistMove[t * 18 + m] * 495 + sliceMove[s * 18 + m]);
  });
  pruneFS = bfsPrune(2048 * 495, SLICE_SOLVED, (cur, emit) => {
    const f = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(flipMove[f * 18 + m] * 495 + sliceMove[s * 18 + m]);
  });
  pruneCPS = bfsPrune(40320 * 24, 0, (cur, emit) => {
    const c = (cur / 24) | 0, s = cur % 24;
    for (const m of P2MOVES) emit(cpMove[c * 18 + m] * 24 + slice2Move[s * 18 + m]);
  });
  pruneEPS = bfsPrune(40320 * 24, 0, (cur, emit) => {
    const e = (cur / 24) | 0, s = cur % 24;
    for (const m of P2MOVES) emit(ep2Move[e * 18 + m] * 24 + slice2Move[s * 18 + m]);
  });
}

// ---------------------------------------------------------------------------
// Search. Move-sequence pruning shared by both phases: never turn the same
// face twice in a row, and never sandwich an opposite face between two turns
// of one face (A B A with B opposite A always rewrites to no more moves).
// ---------------------------------------------------------------------------

const AXIS = [0, 1, 2, 0, 1, 2]; // face -> axis (U/D 0, R/L 1, F/B 2)

function moveOk(face, lastFace, lastLastFace) {
  if (face === lastFace) return false;
  if (face === lastLastFace && AXIS[face] === AXIS[lastFace]) return false;
  return true;
}

// Phase 1: enumerate every sequence of exactly `depth` moves taking the
// (twist, flip, slice) coordinates to solved. cb(moves) may return false to
// stop the enumeration early. budget counts DFS nodes across the whole call.
function phase1Enumerate(tw, fl, sl, depth, budget, cb) {
  const moves = [];
  let stopped = false;
  const dfs = (tw, fl, sl, d, lastFace, lastLastFace) => {
    if (stopped || budget.n > budget.max) return;
    budget.n++;
    const h = Math.max(pruneTS[tw * 495 + sl], pruneFS[fl * 495 + sl]);
    if (h > d) return;
    if (d === 0) { if (cb(moves) === false) stopped = true; return; }
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (!moveOk(face, lastFace, lastLastFace)) continue;
      moves.push(m);
      dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], d - 1, face, lastFace);
      moves.pop();
      if (stopped || budget.n > budget.max) return;
    }
  };
  dfs(tw, fl, sl, depth, -1, -1);
}

// Phase 2: first sequence of at most `limit` moves solving the phase-2
// coordinates, or null. IDA* over growing depth.
function phase2Solve(cp, ep, s2, limit, budget) {
  const moves = [];
  const dfs = (cp, ep, s2, d, lastFace, lastLastFace) => {
    if (budget.n > budget.max) return false;
    budget.n++;
    const h = Math.max(pruneCPS[cp * 24 + s2], pruneEPS[ep * 24 + s2]);
    if (h > d) return false;
    if (d === 0) return h === 0;
    for (const m of P2MOVES) {
      const face = (m / 3) | 0;
      if (!moveOk(face, lastFace, lastLastFace)) continue;
      moves.push(m);
      if (dfs(cpMove[cp * 18 + m], ep2Move[ep * 18 + m], slice2Move[s2 * 18 + m], d - 1, face, lastFace)) return true;
      moves.pop();
      if (budget.n > budget.max) return false;
    }
    return false;
  };
  const lb = Math.max(pruneCPS[cp * 24 + s2], pruneEPS[ep * 24 + s2]);
  for (let d = lb; d <= limit; d++) {
    moves.length = 0;
    if (dfs(cp, ep, s2, d, -1, -1)) return moves.slice();
    if (budget.n > budget.max) return null;
  }
  return null;
}

/** Coordinates of a cubie state. */
function coordsOf(st) {
  return {
    tw: twistOf(st.co), fl: flipOf(st.eo), sl: sliceOf(st.ep),
    cp: rankPerm(st.cp), ep2: rankPerm(st.ep.slice(0, 8)),
    s2: rankPerm(st.ep.slice(8).map((x) => x - 8)),
  };
}

/** Merge adjacent same-face turns and commute opposite faces to expose more
 *  merges (opposite faces turn disjoint cubies, so they commute exactly). */
function simplify(mv) {
  const arr = mv.map((m) => [(m / 3) | 0, (m % 3) + 1]); // [face, quarter turns]
  for (let guard = 0; guard < 10000; guard++) {
    let changed = false;
    for (let i = 0; i + 2 < arr.length; i++) {
      if (arr[i][0] === arr[i + 2][0] && arr[i + 1][0] === (arr[i][0] + 3) % 6) {
        const t = arr[i]; arr[i] = arr[i + 1]; arr[i + 1] = t; changed = true;
      }
    }
    for (let i = 0; i + 1 < arr.length; i++) {
      if (arr[i][0] === arr[i + 1][0]) {
        const q = (arr[i][1] + arr[i + 1][1]) % 4;
        if (q === 0) arr.splice(i, 2); else arr.splice(i, 2, [arr[i][0], q]);
        changed = true; break;
      }
    }
    if (!changed) break;
  }
  return arr.filter((a) => a[1] !== 0).map(([f, q]) => f * 3 + (q - 1));
}

// ---------------------------------------------------------------------------
// The two-phase solver: for each phase-1 depth (ascending), enumerate phase-1
// solutions and finish each with an optimal-under-cap phase 2, keeping the
// shortest total found. All caps are fixed node/solution counts shared across
// the whole cube through `budget`, so the result is deterministic.
// ---------------------------------------------------------------------------

function solveTwoPhase(st, opts) {
  const { budget, p2Cap, perDepthSolutions, capLength } = opts;
  const c0 = coordsOf(st);
  const h1 = Math.max(pruneTS[c0.tw * 495 + c0.sl], pruneFS[c0.fl * 495 + c0.sl]);
  let best = null; // best solution found for THIS state, in this state's frame
  const maxD1 = Math.min(12, h1 + 5);
  for (let d1 = h1; d1 <= maxD1; d1++) {
    if (d1 >= (best !== null ? best.length : capLength)) break;
    if (budget.n > budget.max) break;
    let seen = 0;
    phase1Enumerate(c0.tw, c0.fl, c0.sl, d1, budget, (sol1) => {
      seen++;
      const st2 = cloneState(st);
      for (const m of sol1) applyMove(st2, m);
      const c2 = coordsOf(st2);
      const limit = (best !== null ? best.length : capLength) - d1 - 1;
      const lb2 = Math.max(pruneCPS[c2.cp * 24 + c2.s2], pruneEPS[c2.ep2 * 24 + c2.s2]);
      if (lb2 <= limit) {
        const pb = { n: 0, max: p2Cap };
        const sol2 = phase2Solve(c2.cp, c2.ep2, c2.s2, limit, pb);
        budget.n += pb.n;
        if (sol2 !== null) {
          const cand = simplify(sol1.concat(sol2));
          if (best === null || cand.length < best.length) best = cand;
        }
      }
      return seen < perDepthSolutions && budget.n <= budget.max && (best === null || best.length > d1 + 1);
    });
    if (best !== null && best.length <= 16) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Variants: the same cube seen from another axis, or inverted, gives the
// two-phase search a different split of the work and often a shorter total.
// A variant's solution is mapped back to the original cube and verified
// against it before it may replace the incumbent, so a mapping mistake can
// never produce a wrong answer, only a missed improvement.
// ---------------------------------------------------------------------------

function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
  return out.join('');
}

// Facelet coordinates: [position, normal] per facelet index, from the net.
const FACELET_GEO = (() => {
  const geo = new Array(54);
  const put = (face, pos, nor) => { for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) geo[face * 9 + r * 3 + c] = [pos(r, c), nor]; };
  put(0, (r, c) => [c - 1, 1, r - 1], [0, 1, 0]);   // U
  put(1, (r, c) => [1, 1 - r, 1 - c], [1, 0, 0]);   // R
  put(2, (r, c) => [c - 1, 1 - r, 1], [0, 0, 1]);   // F
  put(3, (r, c) => [c - 1, -1, 1 - r], [0, -1, 0]); // D
  put(4, (r, c) => [-1, 1 - r, c - 1], [-1, 0, 0]); // L
  put(5, (r, c) => [1 - c, 1 - r, -1], [0, 0, -1]); // B
  return geo;
})();

/** A whole-cube rotation used as a relabelling: dest[i] is where facelet i
 *  lands, faceMap[newFace] is the original face a turn of newFace corresponds
 *  to, and colorMap[oldFace] is the face name an old colour is renamed to
 *  (the renamed cube keeps the standard centres, so it parses as a cube). */
function makeRotation(rot) {
  const key = (p, n) => p.join(',') + '|' + n.join(',');
  const where = new Map();
  FACELET_GEO.forEach(([p, n], i) => where.set(key(p, n), i));
  const dest = new Array(54);
  FACELET_GEO.forEach(([p, n], i) => { dest[i] = where.get(key(rot(p), rot(n))); });
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = rot(FACELET_GEO[f * 9 + 4][1]);
    for (let g = 0; g < 6; g++) if (FACELET_GEO[g * 9 + 4][1].join(',') === n.join(',')) faceMap[g] = f;
  }
  const colorMap = new Array(6);
  for (let g = 0; g < 6; g++) colorMap[faceMap[g]] = g;
  return { dest, faceMap, colorMap };
}

const ROT_ID = { dest: Array.from({ length: 54 }, (_, i) => i), faceMap: [0, 1, 2, 3, 4, 5], colorMap: [0, 1, 2, 3, 4, 5] };
const ROT_X = makeRotation(([x, y, z]) => [x, z, -y]);  // F axis becomes the U/D axis
const ROT_Z = makeRotation(([x, y, z]) => [-y, x, z]);  // R axis becomes the U/D axis
const ROT_Y = makeRotation(([x, y, z]) => [z, y, -x]);  // spin about the U/D axis

function rotateState(st, rot) {
  const s = toFacelets(st), out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.dest[i]] = FACES[rot.colorMap[FACES.indexOf(s[i])]];
  return fromFacelets(out.join(''));
}

function inverseState(st) {
  const out = cloneState(IDENTITY);
  for (let i = 0; i < 8; i++) { out.cp[st.cp[i]] = i; out.co[st.cp[i]] = (3 - st.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { out.ep[st.ep[i]] = i; out.eo[st.ep[i]] = st.eo[i]; }
  return out;
}

const INV_POWER = [2, 1, 0];
function invertSolution(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) out.push(((moves[i] / 3) | 0) * 3 + INV_POWER[moves[i] % 3]);
  return out;
}

function mapBack(moves, rot) {
  return moves.map((m) => rot.faceMap[(m / 3) | 0] * 3 + (m % 3));
}

function solves(st, moves) {
  const c = cloneState(st);
  for (const m of moves) applyMove(c, m);
  return isSolved(c);
}

/** Runs the two-phase search on one transformed view of the cube and maps
 *  any solution back to the original frame (not yet verified). */
function solveVariant(st, rots, inv, budgetMax, capLength) {
  let vst = cloneState(st);
  for (const rot of rots) { vst = rotateState(vst, rot); if (vst === null) return null; }
  if (inv) vst = inverseState(vst);
  const got = solveTwoPhase(vst, { budget: { n: 0, max: budgetMax }, p2Cap: 400000, perDepthSolutions: 40, capLength });
  if (got === null) return null;
  let back = inv ? invertSolution(got) : got;
  for (let i = rots.length - 1; i >= 0; i--) back = mapBack(back, rots[i]);
  return back;
}

function solveCube(st) {
  if (isSolved(st)) return [];
  let best = null;
  const consider = (cand) => {
    if (cand === null) return;
    const c = simplify(cand);
    if ((best === null || c.length < best.length) && solves(st, c)) best = c;
  };
  // Views of the cube: the three two-phase axes, each with and without a
  // quarter spin about the U/D axis, each normal and inverted. Every view
  // gets its own node slice so no single view can starve the others; the
  // incumbent tightens every later view's length cap.
  const variants = [];
  for (const axis of [[], [ROT_X], [ROT_Z]]) {
    for (const spin of [[], [ROT_Y]]) {
      for (const inv of [false, true]) variants.push({ rots: spin.concat(axis), inv });
    }
  }
  for (const v of variants) {
    if (best !== null && best.length <= 16) break;
    try { consider(solveVariant(st, v.rots, v.inv, 900000, best !== null ? best.length : 24)); }
    catch { /* a failed variant costs nothing but its budget */ }
  }
  // Surgery: keep a prefix of the incumbent, re-solve the shallower cube it
  // leaves with a strict cap. A different neighbourhood than any fresh view,
  // and the leftover cube is closer to solved, so the search is cheap.
  if (best !== null && best.length >= 18) {
    for (const k of [6, 9, 12]) {
      if (best === null || best.length <= 16 || k >= best.length - 4) break;
      try {
        const prefix = best.slice(0, k);
        const rest = cloneState(st);
        for (const m of prefix) applyMove(rest, m);
        const cap = best.length - k;
        let tail = null;
        for (const inv of [false, true]) {
          const got = solveVariant(rest, [], inv, 600000, tail !== null ? tail.length : cap);
          if (got !== null) { const c = simplify(got); if (tail === null || c.length < tail.length) tail = c; }
        }
        if (tail !== null && prefix.length + tail.length < best.length) consider(prefix.concat(tail));
      } catch { /* surgery is best-effort */ }
    }
  }
  if (best === null) {
    // Degraded retry on the plain cube: first-solution search, big phase-2 cap.
    try {
      const got = solveTwoPhase(st, { budget: { n: 0, max: 6000000 }, p2Cap: 3000000, perDepthSolutions: 1, capLength: 30 });
      consider(got);
    } catch { /* fall through to the empty answer */ }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Main: answer every instance under the input dir, whatever happens.
// ---------------------------------------------------------------------------

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  let ids = [];
  try { ids = readdirSync(I).sort(); } catch { ids = []; }
  let tablesReady = false;
  try { buildMoveTables(); buildPruneTables(); tablesReady = true; } catch { tablesReady = false; }
  for (const id of ids) {
    let text = '';
    try {
      const raw = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
      const st = fromFacelets(raw);
      if (st !== null && tablesReady) {
        const sol = solveCube(st);
        if (sol !== null) text = sol.map(moveName).join(' ');
      }
    } catch { text = ''; }
    try {
      mkdirSync(join(O, id), { recursive: true });
      writeFileSync(join(O, id, 'solution.txt'), text === '' ? '\n' : text + '\n');
    } catch { /* nothing more can be done for this instance */ }
  }
}

main();
