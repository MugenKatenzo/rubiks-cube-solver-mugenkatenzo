// A two-phase Rubik's Cube solver (Herbert Kociemba's algorithm), written for make.fun's
// rubiks-cube-solver-01. Coordinate conventions follow Kociemba's published model, as does the
// kit's own cube: facelets in the order U, R, F, D, L, B; corners URF, UFL, ULB, UBR, DFR, DLF,
// DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR; moves numbered face * 3 +
// power (0 a clockwise quarter turn, 1 a half turn, 2 a counter-clockwise quarter turn).
//
// What is ours here: the search driver. The house baseline takes the first solution of at most
// 22 moves from one view of the cube. This solver keeps searching under a deterministic node
// budget (never the clock, so two runs answer byte for byte alike), and it searches several
// views of the same cube -- the three choices of phase-1 axis and the inverse cube -- keeping
// the shortest solution found. Phase 1 drives (twist, flip, slice) to zero with IDA* over two
// pair pruning tables; phase 2 finishes inside <U, D, R2, F2, L2, B2> over corner/edge
// permutation coordinates paired with the slice permutation.

// ------------------------------------------------------------------ cubie cube

const FACES = 'URFDLB';

/** The six face turns as cubie permutations and orientation changes (Kociemba's model). */
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

export interface Cubie {
  cp: Uint8Array; co: Uint8Array; ep: Uint8Array; eo: Uint8Array;
}

export function solvedCubie(): Cubie {
  return {
    cp: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    co: new Uint8Array(8),
    ep: Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    eo: new Uint8Array(12),
  };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** c := c * m (the kit's multiply convention: position `to` receives the cubie from m.cp[to]). */
function multiplyInPlace(c: Cubie, m: { cp: ArrayLike<number>; co: ArrayLike<number>; ep: ArrayLike<number>; eo: ArrayLike<number> }): void {
  const cp = new Uint8Array(8);
  const co = new Uint8Array(8);
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  const ep = new Uint8Array(12);
  const eo = new Uint8Array(12);
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

/** multiplyInPlace with preallocated scratch buffers: the same state transition with no
 *  per-call allocation, for the hot path that applies a whole phase-1 path per candidate. */
const SCRATCH = {
  cp: new Uint8Array(8), co: new Uint8Array(8), ep: new Uint8Array(12), eo: new Uint8Array(12),
};
function multiplyScratch(c: Cubie, m: { cp: ArrayLike<number>; co: ArrayLike<number>; ep: ArrayLike<number>; eo: ArrayLike<number> }): void {
  const { cp, co, ep, eo } = SCRATCH;
  for (let to = 0; to < 8; to++) {
    const from = m.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + m.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = m.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + m.eo[to]) % 2;
  }
  c.cp.set(cp); c.co.set(co); c.ep.set(ep); c.eo.set(eo);
}

/** The 18 moves as cubie transforms: MOVES[m] applies face (m / 3) with power (m % 3). */
const MOVES: Cubie[] = (() => {
  const out: Cubie[] = [];
  for (let f = 0; f < 6; f++) {
    const c = solvedCubie();
    for (let p = 0; p < 3; p++) {
      multiplyInPlace(c, BASIC[f]);
      out.push(cloneCubie(c));
    }
  }
  return out;
})();

export function applyMove(c: Cubie, m: number): void {
  multiplyInPlace(c, MOVES[m]);
}

export function applyMoves(c: Cubie, moves: ArrayLike<number>): void {
  for (let i = 0; i < moves.length; i++) multiplyInPlace(c, MOVES[moves[i]]);
}

export function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** The inverse cube: solving it and inverting the answer solves the original. */
export function invertCubie(c: Cubie): Cubie {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

// ------------------------------------------------------------------ facelets

const f9 = (face: string, n: number) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f9('U', 9), f9('R', 1), f9('F', 3)], [f9('U', 7), f9('F', 1), f9('L', 3)],
  [f9('U', 1), f9('L', 1), f9('B', 3)], [f9('U', 3), f9('B', 1), f9('R', 3)],
  [f9('D', 3), f9('F', 9), f9('R', 7)], [f9('D', 1), f9('L', 9), f9('F', 7)],
  [f9('D', 7), f9('B', 9), f9('L', 7)], [f9('D', 9), f9('R', 9), f9('B', 7)],
];
const EDGE_FACELET = [
  [f9('U', 6), f9('R', 2)], [f9('U', 8), f9('F', 2)], [f9('U', 4), f9('L', 2)], [f9('U', 2), f9('B', 2)],
  [f9('D', 6), f9('R', 8)], [f9('D', 2), f9('F', 8)], [f9('D', 4), f9('L', 8)], [f9('D', 8), f9('B', 8)],
  [f9('F', 6), f9('R', 4)], [f9('F', 4), f9('L', 6)], [f9('B', 6), f9('L', 4)], [f9('B', 4), f9('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

/** Parses a facelet string into a cubie cube, or null when it names no legal cube. */
export function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

export const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invertMove = (m: number): number => (m % 3 === 1 ? m : ((m / 3) | 0) * 3 + (2 - (m % 3)));

// ------------------------------------------------------------------ coordinates

const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([]);
  for (let k = 0; k <= 12; k++) {
    if (k > n) CNK[n].push(0);
    else if (k === 0 || k === n) CNK[n].push(1);
    else CNK[n].push(CNK[n - 1][k - 1] + CNK[n - 1][k]);
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function rankPerm(a: ArrayLike<number>, n: number): number {
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) cnt++;
    rank = rank * (n - i) + cnt;
  }
  return rank;
}

function unrankPerm(rank: number, n: number): number[] {
  const avail = Array.from({ length: n }, (_, i) => i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (rank / f) | 0;
    rank -= d * f;
    out[i] = avail[d];
    avail.splice(d, 1);
  }
  return out;
}

const getTwist = (c: Cubie): number => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
function setTwist(c: Cubie, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    parity += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (parity % 3)) % 3;
}
const getFlip = (c: Cubie): number => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
function setFlip(c: Cubie, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    parity += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
/** The positions of the four slice edges (FR, FL, BL, BR) among the twelve edge slots,
 *  ranked from the end so that the solved positions {8, 9, 10, 11} have coordinate 0. */
const getSlice = (c: Cubie): number => {
  let rank = 0;
  let seen = 0;
  for (let j = 11; j >= 0; j--) {
    if (c.ep[j] >= 8) {
      rank += CNK[11 - j][seen + 1];
      seen++;
    }
  }
  return rank;
};
function setSlice(c: Cubie, v: number): void {
  const inPos = new Set<number>();
  let s = v;
  let x = 3;
  for (let j = 0; j < 12; j++) {
    const cc = CNK[11 - j][x + 1];
    if (s - cc >= 0) {
      inPos.add(j);
      s -= cc;
      x--;
    }
  }
  let si = 0;
  let oi = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = inPos.has(i) ? 8 + si++ : oi++;
}
const getCperm = (c: Cubie): number => rankPerm(c.cp, 8);
function setCperm(c: Cubie, v: number): void {
  c.cp.set(unrankPerm(v, 8));
}
/** The permutation of the eight U/D edges in their slots; only meaningful inside phase 2. */
const getEperm = (c: Cubie): number => rankPerm(c.ep.subarray(0, 8), 8);
function setEperm(c: Cubie, v: number): void {
  const p = unrankPerm(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  for (let i = 8; i < 12; i++) c.ep[i] = i;
}
const getSlicePerm = (c: Cubie): number => {
  const a = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return rankPerm(a, 4);
};
function setSlicePerm(c: Cubie, v: number): void {
  const p = unrankPerm(v, 4);
  for (let i = 0; i < 8; i++) c.ep[i] = i;
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + p[i];
}

// ------------------------------------------------------------------ tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_CPERM = 40320;
const N_EPERM = 40320;
const N_SLICEPERM = 24;

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Moves allowed after a move of face `last` (6 = none): no face twice running, and an
 *  opposite face only in the fixed order U before D, R before L, F before B. */
function nextMoves(moves2Only: boolean): Int8Array[] {
  const out: Int8Array[] = [];
  for (let last = 0; last < 7; last++) {
    const list: number[] = [];
    for (let m = 0; m < 18; m++) {
      if (moves2Only && !IN_MOVES2[m]) continue;
      const face = (m / 3) | 0;
      if (last === 6 || (face !== last && face !== last - 3)) list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}
const NEXT1 = nextMoves(false);
const NEXT2 = nextMoves(true);

interface Tables {
  twistMove: Uint16Array;
  flipMove: Uint16Array;
  sliceMove: Uint16Array;
  cpermMove: Uint16Array;
  epermMove: Uint16Array;
  slicePermMove: Uint8Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  twistFlip: Uint8Array;
  cpermSlice: Uint8Array;
  epermSlice: Uint8Array;
}

let T: Tables | null = null;

const ID_CP = [0, 1, 2, 3, 4, 5, 6, 7];
const ID_EP = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const ZERO8 = [0, 0, 0, 0, 0, 0, 0, 0];
const ZERO12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
/** BASIC moves restricted to one cubie kind, for table building. The other kind stays at
 *  the identity throughout table building (each set* touches only its own coordinate), so
 *  an identity move for it is exactly what the original self-referential multiply did. */
const BASIC_CORNERS = BASIC.map((b) => ({ cp: b.cp, co: b.co, ep: ID_EP, eo: ZERO12 }));
const BASIC_EDGES = BASIC.map((b) => ({ cp: ID_CP, co: ZERO8, ep: b.ep, eo: b.eo }));

function buildMoveTable(size: number, set: (c: Cubie, v: number) => void, get: (c: Cubie) => number, corners: boolean): Uint16Array {
  const table = new Uint16Array(size * 18);
  const cube = solvedCubie();
  const basic = corners ? BASIC_CORNERS : BASIC_EDGES;
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        multiplyScratch(cube, basic[j]);
        table[i * 18 + j * 3 + k] = get(cube);
      }
      multiplyScratch(cube, basic[j]);
    }
  }
  return table;
}

/** BFS distances over a product coordinate a x b: state i packs a * sizeB + b, and each
 *  move acts through the two factor move tables. Unpacking once per state (instead of once
 *  per state-move pair) keeps init fast; BFS distances do not depend on visit order. */
function bfsPair(sizeA: number, sizeB: number, moveA: ArrayLike<number>, moveB: ArrayLike<number>, moves: number[]): Uint8Array {
  const size = sizeA * sizeB;
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i] + 1;
    const a = (i / sizeB) | 0;
    const b = i - a * sizeB;
    const aRow = a * 18;
    const bRow = b * 18;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const j = moveA[aRow + m] * sizeB + moveB[bRow + m];
      if (table[j] === 255) {
        table[j] = d;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

/** Builds every move and pruning table once. */
export function initTables(): void {
  if (T) return;
  const twistMove = buildMoveTable(N_TWIST, setTwist, getTwist, true);
  const flipMove = buildMoveTable(N_FLIP, setFlip, getFlip, false);
  const sliceMove = buildMoveTable(N_SLICE, setSlice, getSlice, false);
  const cpermMove = buildMoveTable(N_CPERM, setCperm, getCperm, true);
  const epermMove = buildMoveTable(N_EPERM, setEperm, getEperm, false);
  const slicePermTable = new Uint8Array(N_SLICEPERM * 18);
  {
    const cube = solvedCubie();
    for (let i = 0; i < N_SLICEPERM; i++) {
      setSlicePerm(cube, i);
      for (let j = 0; j < 6; j++) {
        for (let k = 0; k < 3; k++) {
          multiplyScratch(cube, BASIC_EDGES[j]);
          slicePermTable[i * 18 + j * 3 + k] = getSlicePerm(cube);
        }
        multiplyScratch(cube, BASIC_EDGES[j]);
      }
    }
  }
  // Joint twist x flip distances for phase 1 (ignores the slice): a third bound that is
  // often the binding one, since corner twist and edge flip interact under every move.
  const twistFlip = (() => {
    const size = N_TWIST * N_FLIP;
    const table = new Uint8Array(size).fill(255);
    table[0] = 0;
    const queue = new Int32Array(size);
    let head = 0;
    let tail = 0;
    queue[tail++] = 0;
    while (head < tail) {
      const cur = queue[head++];
      const d = table[cur] + 1;
      const twist = (cur / N_FLIP) | 0;
      const flip = cur % N_FLIP;
      const tRow = twist * 18;
      const fRow = flip * 18;
      for (let m = 0; m < 18; m++) {
        const nxt = twistMove[tRow + m] * N_FLIP + flipMove[fRow + m];
        if (table[nxt] === 255) {
          table[nxt] = d;
          queue[tail++] = nxt;
        }
      }
    }
    return table;
  })();
  const all = Array.from({ length: 18 }, (_, m) => m);
  const sliceTwist = bfsPair(N_TWIST, N_SLICE, twistMove, sliceMove, all);
  const sliceFlip = bfsPair(N_FLIP, N_SLICE, flipMove, sliceMove, all);
  const cpermSlice = bfsPair(N_CPERM, N_SLICEPERM, cpermMove, slicePermTable, MOVES2);
  const epermSlice = bfsPair(N_EPERM, N_SLICEPERM, epermMove, slicePermTable, MOVES2);
  T = { twistMove, flipMove, sliceMove, cpermMove, epermMove, slicePermMove: slicePermTable, sliceTwist, sliceFlip, twistFlip, cpermSlice, epermSlice };
}

// ------------------------------------------------------------------ views

/** Facelet geometry: each facelet's 3D position and outward normal, from the net in the
 *  header of the kit's cube model (U seen with F at the bottom, D with F at the top). */
function faceletGeometry(): { pos: number[][]; nor: number[][] } {
  const pos: number[][] = [];
  const nor: number[][] = [];
  const put = (p: number[], n: number[]) => { pos.push(p); nor.push(n); };
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([c - 1, 1, r - 1], [0, 1, 0]); }        // U
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([1, 1 - r, 1 - c], [1, 0, 0]); }        // R
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([c - 1, 1 - r, 1], [0, 0, 1]); }        // F
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([c - 1, -1, 1 - r], [0, -1, 0]); }      // D
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([-1, 1 - r, c - 1], [-1, 0, 0]); }      // L
  for (let i = 0; i < 9; i++) { const r = (i / 3) | 0, c = i % 3; put([1 - c, 1 - r, -1], [0, 0, -1]); }      // B
  return { pos, nor };
}

/** The facelet permutation rho of a whole-cube rotation: the rotated string s' has s'[j] = s[rho[j]]. */
function rotationRho(rot: (v: number[]) => number[]): Int16Array {
  const { pos, nor } = faceletGeometry();
  const key = (p: number[], n: number[]) => p.join(',') + '|' + n.join(',');
  const index = new Map<string, number>();
  for (let i = 0; i < 54; i++) index.set(key(pos[i], nor[i]), i);
  const rho = new Int16Array(54);
  for (let i = 0; i < 54; i++) {
    const j = index.get(key(rot(pos[i]), rot(nor[i]))) as number;
    rho[j] = i;
  }
  return rho;
}

function applyRho(s: string, rho: Int16Array): string {
  const out = new Array<string>(54);
  for (let j = 0; j < 54; j++) out[j] = s[rho[j]];
  return out.join('');
}

/** sigma[m][i] = the facelet position the sticker now at i came from, under move m. */
function moveSigmas(): Int16Array[] {
  const sigmas: Int16Array[] = [];
  for (let m = 0; m < 18; m++) {
    const sig = Int16Array.from({ length: 54 }, (_, i) => i);
    const mv = MOVES[m];
    for (let to = 0; to < 8; to++) {
      for (let n = 0; n < 3; n++) {
        sig[CORNER_FACELET[to][(n + mv.co[to]) % 3]] = CORNER_FACELET[mv.cp[to]][n];
      }
    }
    for (let to = 0; to < 12; to++) {
      for (let n = 0; n < 2; n++) {
        sig[EDGE_FACELET[to][(n + mv.eo[to]) % 2]] = EDGE_FACELET[mv.ep[to]][n];
      }
    }
    sigmas.push(sig);
  }
  return sigmas;
}

/** For a rotation rho, the move on the original cube that a move on the rotated cube means:
 *  conj[m'] = m with sigma_m = rho . sigma_m' . rho^-1. Returns null if any move has no match. */
function conjugation(rho: Int16Array, sigmas: Int16Array[]): Int8Array | null {
  const rhoInv = new Int16Array(54);
  for (let j = 0; j < 54; j++) rhoInv[rho[j]] = j;
  const out = new Int8Array(18);
  for (let mp = 0; mp < 18; mp++) {
    const target = new Int16Array(54);
    for (let i = 0; i < 54; i++) target[i] = rho[sigmas[mp][rhoInv[i]]];
    let found = -1;
    for (let m = 0; m < 18; m++) {
      let same = true;
      for (let i = 0; i < 54; i++) if (sigmas[m][i] !== target[i]) { same = false; break; }
      if (same) { found = m; break; }
    }
    if (found < 0) return null;
    out[mp] = found;
  }
  return out;
}

export interface View {
  cube: Cubie;
  /** Maps a solution of the view cube back to a solution of the original cube. */
  back: (moves: number[]) => number[];
}

export /** Parses a whole-cube-rotated facelet string: rotation moves the centres, so the colours
 *  are first relabelled by the rotated centres (in the rotated frame, the colour sitting at
 *  the U centre is that frame's U colour), which makes the string a legal cube again. */
function parseRotated(facelets: string, rho: Int16Array): Cubie | null {
  const rotated = applyRho(facelets, rho);
  const relabel = new Map<string, string>();
  for (let f = 0; f < 6; f++) relabel.set(rotated[9 * f + 4], FACES[f]);
  let norm = '';
  for (const ch of rotated) norm += relabel.get(ch) as string;
  return fromFacelets(norm);
}

export function buildViews(facelets: string): View[] {
  const base = fromFacelets(facelets);
  if (!base) return [];
  const views: View[] = [{ cube: base, back: (ms) => ms.slice() }];
  const sigmas = moveSigmas();
  const rotations: ((v: number[]) => number[])[] = [
    (v) => [v[0], -v[2], v[1]],  // about the R-L axis: the F face comes to U
    (v) => [-v[1], v[0], v[2]],  // about the F-B axis: the R face comes to U
  ];
  for (const rot of rotations) {
    const rho = rotationRho(rot);
    const rotated = parseRotated(facelets, rho);
    const conj = conjugation(rho, sigmas);
    if (rotated && conj) {
      views.push({ cube: rotated, back: (ms) => ms.map((m) => conj[m]) });
    }
  }
  const inv = invertCubie(base);
  views.push({
    cube: inv,
    back: (ms) => ms.slice().reverse().map(invertMove),
  });
  for (const rot of rotations) {
    const rho = rotationRho(rot);
    const rotatedInv = parseRotated(toFacelets(inv), rho);
    const conj = conjugation(rho, sigmas);
    if (rotatedInv && conj) {
      views.push({
        cube: rotatedInv,
        back: (ms) => ms.map((m) => conj[m]).reverse().map(invertMove),
      });
    }
  }
  return views;
}

// ------------------------------------------------------------------ the search

export interface Budget { left: number }

/** Safety caps inside one tightening pass: they bind only on pathological trees (measured
 *  phase-2 attempts finish far below the cap), and tripping one moves the search on to the
 *  next depth or solution instead of stopping the view. The values come out of the v2
 *  tuning round: a deep per-depth phase-1 cap, because the wins come from single views
 *  allowed to dig all the way to depth 13, and a phase-2 attempt cap ten times v1's. */
const P2_ATTEMPT_NODES = 3_000_000;
const P1_NODES_PER_DEPTH = 25_000_000;
/** Phase 1 deeper than this never pays: its solutions leave phase 2 too little room. */
const D1_CAP = 13;

/**
 * A plain first-solution search in one view (iterative deepening on phase-1 depth, phase 2
 * in whatever depth it needs, no per-attempt caps): the reliable way to a first answer of
 * at most ~24 moves, used before any tightening.
 */
export function firstSolution(cube: Cubie, budget: Budget): { moves: number[]; len: number } | null {
  const t = T as Tables;
  const flip0 = getFlip(cube);
  const twist0 = getTwist(cube);
  const slice0 = getSlice(cube);
  const path = new Int8Array(64);
  let stop = false;
  let hit: { moves: number[]; len: number } | null = null;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(t.sliceFlip[flip * N_SLICE + slice], t.sliceTwist[twist * N_SLICE + slice], t.twistFlip[twist * N_FLIP + flip]);
  const dist2 = (cperm: number, eperm: number, sp: number): number =>
    Math.max(t.cpermSlice[cperm * N_SLICEPERM + sp], t.epermSlice[eperm * N_SLICEPERM + sp]);

  function phase2(depth: number, togo: number, cperm: number, eperm: number, sp: number, last: number): boolean {
    if (--budget.left < 0) { stop = true; return false; }
    if (togo === 0) return cperm === 0 && eperm === 0 && sp === 0;
    if (dist2(cperm, eperm, sp) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, t.cpermMove[cperm * 18 + m], t.epermMove[eperm * 18 + m], t.slicePermMove[sp * 18 + m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  const after: Cubie = solvedCubie();
  function startPhase2(d1: number): void {
    after.cp.set(cube.cp); after.co.set(cube.co); after.ep.set(cube.ep); after.eo.set(cube.eo);
    for (let i = 0; i < d1; i++) multiplyScratch(after, MOVES[path[i]]);
    const cperm = getCperm(after);
    const eperm = getEperm(after);
    const sp = getSlicePerm(after);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = dist2(cperm, eperm, sp); d1 + d2 < 25; d2++) {
      if (phase2(d1, d2, cperm, eperm, sp, last)) {
        hit = { moves: Array.from(path.subarray(0, d1 + d2)), len: d1 + d2 };
        stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number): void {
    if (--budget.left < 0) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, t.flipMove[flip * 18 + m], t.twistMove[twist * 18 + m], t.sliceMove[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < 25 && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return hit;
}

/**
 * One view's tightening search: a single pass over phase-1 depth, ascending. Every phase-1
 * solution is finished with the shortest phase 2 that still beats the best length so far;
 * as the best tightens during the pass, later finishes get cheaper. Returns the shortest
 * solution found in this view (strictly shorter than `limit`), or null.
 */
function searchView(cube: Cubie, budget: Budget, limit: number): { moves: number[]; len: number } | null {
  const t = T as Tables;
  const SF = t.sliceFlip, ST = t.sliceTwist, TF = t.twistFlip;
  const CSM = t.cpermMove, ESM = t.epermMove, SPM = t.slicePermMove;
  const CS = t.cpermSlice, ES = t.epermSlice;
  const FMv = t.flipMove, TMv = t.twistMove, SMv = t.sliceMove;
  const flip0 = getFlip(cube);
  const twist0 = getTwist(cube);
  const slice0 = getSlice(cube);
  const path = new Int8Array(64);
  let stop = false;
  let depthStop = false;
  let best = limit;
  let bestMoves: number[] | null = null;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(SF[flip * N_SLICE + slice], ST[twist * N_SLICE + slice], TF[twist * N_FLIP + flip]);
  const dist2 = (cperm: number, eperm: number, sp: number): number =>
    Math.max(CS[cperm * N_SLICEPERM + sp], ES[eperm * N_SLICEPERM + sp]);

  /** Phase 2 at one exact depth, under its own node cap. 1 = found, 0 = none, -1 = capped. */
  function phase2(depth: number, togo: number, cperm: number, eperm: number, sp: number, last: number, cap: { left: number }): number {
    if (--budget.left < 0) { stop = true; return -1; }
    if (--cap.left < 0) return -1;
    if (togo === 0) return cperm === 0 && eperm === 0 && sp === 0 ? 1 : 0;
    if (dist2(cperm, eperm, sp) > togo) return 0;
    const next = NEXT2[last];
    let capped = false;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const r = phase2(depth + 1, togo - 1, CSM[cperm * 18 + m], ESM[eperm * 18 + m], SPM[sp * 18 + m], (m / 3) | 0, cap);
      if (r === 1) return 1;
      if (r === -1) capped = true;
      if (stop) return -1;
    }
    return capped ? -1 : 0;
  }

  /** Finishes one phase-1 solution (path[0..d1)) with the shortest beating phase 2. */
  const after: Cubie = solvedCubie();
  function startPhase2(d1: number): void {
    after.cp.set(cube.cp); after.co.set(cube.co); after.ep.set(cube.ep); after.eo.set(cube.eo);
    for (let i = 0; i < d1; i++) multiplyScratch(after, MOVES[path[i]]);
    const cperm = getCperm(after);
    const eperm = getEperm(after);
    const sp = getSlicePerm(after);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = dist2(cperm, eperm, sp); d1 + d2 < best; d2++) {
        const r = phase2(d1, d2, cperm, eperm, sp, last, { left: P2_ATTEMPT_NODES });
      if (r === -1) return;
      if (r === 1) {
        best = d1 + d2;
        bestMoves = Array.from(path.subarray(0, d1 + d2));
        return;
      }
      if (stop) return;
    }
  }

  /** Enumerates phase-1 solutions of exactly depth d1 under a per-depth node cap. */
  function enumerate1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number, cap: { left: number }): void {
    if (--budget.left < 0) { stop = true; return; }
    if (--cap.left < 0) { depthStop = true; return; }
    // dist1 inlined (the same max of the three tables) and move-table rows hoisted: this
    // function is the hot loop of the whole search, called once per phase-1 node.
    const d1v = Math.max(SF[flip * N_SLICE + slice], ST[twist * N_SLICE + slice], TF[twist * N_FLIP + flip]);
    if (togo === 0) {
      if (d1v !== 0) return;
      if (depth > 0 && IN_MOVES2[path[depth - 1]]) return;
      startPhase2(depth);
      return;
    }
    if (d1v > togo) return;
    const next = NEXT1[last];
    const fRow = flip * 18;
    const tRow = twist * 18;
    const sRow = slice * 18;
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      enumerate1(depth + 1, togo - 1, FMv[fRow + m], TMv[tRow + m], SMv[sRow + m], (m / 3) | 0, cap);
      if (stop || depthStop) return;
    }
  }

  const d1min = dist1(flip0, twist0, slice0);
  for (let d1 = d1min; d1 <= D1_CAP && d1 + 5 < best && !stop && budget.left > 0; d1++) {
    depthStop = false;
    enumerate1(0, d1, flip0, twist0, slice0, 6, { left: P1_NODES_PER_DEPTH });
  }
  return bestMoves ? { moves: bestMoves, len: best } : null;
}

/**
 * Solves one cube (a facelet string), spending at most `cap` search nodes from the shared
 * `budget` (which it debits by what it actually spent, so unspent nodes roll to the next
 * cube). Returns the shortest move list found, or null only when the cap ran out before any
 * solution existed -- callers size caps so that cannot happen (a plain first-solution search
 * costs a few thousand nodes).
 */
export function solveCube(facelets: string, budget: Budget, cap: number): number[] | null {
  initTables();
  const views = buildViews(facelets);
  if (views.length === 0) return null;
  if (isSolved(views[0].cube)) return [];
  const local: Budget = { left: Math.min(cap, budget.left) };
  const spent0 = local.left;
  const best: { moves: number[] | null; len: number } = { moves: null, len: 25 };
  // First a guaranteed answer from the plain view with a small slice of the cap, then let
  // every view tighten it with what remains.
  const first = views[0];
  const firstBudget: Budget = { left: Math.min(local.left, 5_000_000) };
  const firstHit = firstSolution(first.cube, firstBudget);
  local.left -= Math.min(local.left, 5_000_000) - firstBudget.left;
  if (firstHit) {
    best.moves = first.back(firstHit.moves);
    best.len = firstHit.len;
  }
  // Each view gets a fixed share of what is left, so no single view can starve the others;
  // unspent shares roll forward. The v2 tuning round rebalanced the shares away from v1's
  // front-loaded profile: measured per-view spend showed the plain view saturates early,
  // while the rotated and inverse views are where the deep wins hide, so views 1-3 now
  // carry the largest shares.
  const SHARES = [0.10, 0.22, 0.22, 0.22, 0.14, 0.10];
  for (let vi = 0; vi < views.length; vi++) {
    if (local.left <= 0 || best.len <= 14) break;
    const view = views[vi];
    const share = vi === views.length - 1 ? local.left : Math.floor(local.left * (SHARES[vi] ?? 0.1));
    const sub: Budget = { left: share };
    const hit = searchView(view.cube, sub, best.len);
    local.left -= share - sub.left;
    if (hit && hit.len < best.len) {
      best.moves = view.back(hit.moves);
      best.len = hit.len;
    }
  }
  budget.left -= spent0 - local.left;
  return best.moves;
}


