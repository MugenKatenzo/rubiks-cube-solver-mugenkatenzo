// Entry point for make.fun's rubiks-cube-solver-01: reads every instance under the input
// directory, solves its cube with solver.ts, and writes the move string to the output
// directory. The work budget is counted in search nodes, never in seconds, and is shared
// across the set in input order: each cube is capped at an equal share of what is left and
// unspent nodes roll forward, so the two graded runs of this program answer byte for byte
// alike.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initTables, moveName, solveCube, type Budget } from './solver.ts';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** Total search nodes for the whole set; tuned so the run stays well inside the wall. */
const TOTAL_NODES = 300_000_000;

initTables();
const ids = readdirSync(I).sort();
const budget: Budget = { left: TOTAL_NODES };
for (let k = 0; k < ids.length; k++) {
  const id = ids[k];
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cap = Math.floor(budget.left / (ids.length - k));
  let moves = solveCube(facelets, budget, cap);
  if (moves === null) moves = solveCube(facelets, budget, 50_000_000) ?? [];
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
