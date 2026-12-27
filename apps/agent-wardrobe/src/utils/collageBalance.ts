/**
 * Collage board balance measurement: negative space, occlusion and visible mass.
 *
 * The board is a fixed 384x240 coordinate space. Cells are sampled at their
 * centers; `contains` decides occupancy (actual alpha geometry) and the sample
 * box only limits the scan window. Samples arrive back-to-front, so each cell
 * records its topmost owner. All buffers are fixed-size typed arrays created per
 * call: no imports, no DOM, no per-cell objects and no cross-call caching.
 */

export interface BalanceSample {
  id: number;
  group: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  contains: (x: number, y: number) => boolean;
}

export interface BoardBalance {
  occupancy: number;
  overlap: number;
  cx: number;
  cy: number;
  leftShare: number;
  groupDrift: number;
  bandX: number;
  bandY: number;
  spanX: number;
  spanY: number;
  sampled: boolean;
}

const BOARD_WIDTH = 384;
const BOARD_HEIGHT = 240;

const FINE_COLS = 96;
const FINE_ROWS = 60;
const COARSE_COLS = 48;
const COARSE_ROWS = 30;

/** Largest grid (fine, 96x60) sizing the per-call fixed typed arrays. */
const MAX_GRID_CELLS = FINE_COLS * FINE_ROWS;

const NO_OWNER = -1;

/** Central band [15%, 85%) of an axis, expressed as exact integer ratios. */
const BAND_START_NUM = 3;
const BAND_END_NUM = 17;
const BAND_DEN = 20;

/** A line is empty when its central-band occupancy is strictly below 3%. */
const EMPTY_LINE_NUM = 3;
const EMPTY_LINE_DEN = 100;

/** Both full-length sides of an internal band need at least 15% of visible cells. */
const SIDE_SHARE_NUM = 3;
const SIDE_SHARE_DEN = 20;

function neutralBalance(): BoardBalance {
  return {
    occupancy: 0,
    overlap: 0,
    cx: 0.5,
    cy: 0.5,
    leftShare: 0.5,
    groupDrift: 0,
    bandX: 0,
    bandY: 0,
    spanX: 0,
    spanY: 0,
    sampled: false,
  };
}

/**
 * Grid lines whose centers fall in the board's central 70% band [15%, 85%).
 * Cell centers are the sampling lattice, so membership is judged at centers.
 */
function bandLineRange(
  lineCount: number,
  cellSize: number,
  boardSize: number,
): { start: number; end: number } {
  const low = (boardSize * BAND_START_NUM) / BAND_DEN;
  const high = (boardSize * BAND_END_NUM) / BAND_DEN;
  let start = lineCount;
  let end = -1;
  for (let line = 0; line < lineCount; line++) {
    const center = (line + 0.5) * cellSize;
    if (center >= low && center < high) {
      if (start === lineCount) start = line;
      end = line;
    }
  }
  return { start, end };
}

/**
 * Longest contiguous run of lines whose central-band occupancy is < 3% and
 * which has at least 15% of all visible cells on each side (full-length sides).
 * `profile[line]` counts band cells on that line; `sidePrefix[line]` counts all
 * visible cells on lines strictly before `line`.
 */
function longestInternalGap(
  profile: Int32Array,
  lineCount: number,
  bandSize: number,
  sidePrefix: Int32Array,
  totalVisible: number,
): number {
  if (bandSize <= 0 || totalVisible <= 0) return 0;
  let best = 0;
  let runStart = -1;
  for (let line = 0; line <= lineCount; line++) {
    const isEmpty =
      line < lineCount && profile[line]! * EMPTY_LINE_DEN < bandSize * EMPTY_LINE_NUM;
    if (isEmpty) {
      if (runStart < 0) runStart = line;
      continue;
    }
    if (runStart < 0) continue;
    const before = sidePrefix[runStart]!;
    const after = totalVisible - sidePrefix[line]!;
    if (
      before * SIDE_SHARE_DEN >= totalVisible * SIDE_SHARE_NUM &&
      after * SIDE_SHARE_DEN >= totalVisible * SIDE_SHARE_NUM
    ) {
      const width = line - runStart;
      if (width > best) best = width;
    }
    runStart = -1;
  }
  return best;
}

export function measureBoardBalance(
  items: readonly BalanceSample[],
  fine: boolean,
): BoardBalance {
  const cols = fine ? FINE_COLS : COARSE_COLS;
  const rows = fine ? FINE_ROWS : COARSE_ROWS;
  const cellW = BOARD_WIDTH / cols;
  const cellH = BOARD_HEIGHT / rows;
  const totalCells = cols * rows;
  const sampleCount = items.length;

  if (sampleCount === 0) return neutralBalance();

  // Per-call fixed-size buffers; nothing is retained between calls.
  const owner = new Int32Array(MAX_GRID_CELLS);
  owner.fill(NO_OWNER, 0, totalCells);
  const layerCounts = new Int32Array(sampleCount);
  let layerTotal = 0;

  // Back-to-front scan: visit only the grid window intersecting each sample
  // box, and let `contains` at each cell center decide occupancy.
  for (let i = 0; i < sampleCount; i++) {
    const item = items[i]!;
    const x0 = item.x0;
    const y0 = item.y0;
    const x1 = item.x1;
    const y1 = item.y1;
    if (
      !Number.isFinite(x0) ||
      !Number.isFinite(y0) ||
      !Number.isFinite(x1) ||
      !Number.isFinite(y1) ||
      x1 <= x0 ||
      y1 <= y0
    ) {
      continue;
    }

    let colStart = Math.floor(x0 / cellW);
    let colEnd = Math.ceil(x1 / cellW) - 1;
    let rowStart = Math.floor(y0 / cellH);
    let rowEnd = Math.ceil(y1 / cellH) - 1;
    if (colStart < 0) colStart = 0;
    if (rowStart < 0) rowStart = 0;
    if (colEnd >= cols) colEnd = cols - 1;
    if (rowEnd >= rows) rowEnd = rows - 1;
    if (colStart > colEnd || rowStart > rowEnd) continue;

    const contains = item.contains;
    let layerCount = 0;
    for (let row = rowStart; row <= rowEnd; row++) {
      const sampleY = (row + 0.5) * cellH;
      const rowBase = row * cols;
      for (let col = colStart; col <= colEnd; col++) {
        if (contains((col + 0.5) * cellW, sampleY)) {
          layerCount++;
          // Later samples sit above earlier ones and take ownership.
          owner[rowBase + col] = i;
        }
      }
    }
    layerCounts[i] = layerCount;
    layerTotal += layerCount;
  }

  // Aggregate pre-occlusion area by group before comparing shares.
  const groupIds = new Map<string, number>();
  const itemGroup = new Int32Array(sampleCount);
  const groupPre: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const groupName = items[i]!.group;
    let group = groupIds.get(groupName);
    if (group === undefined) {
      group = groupPre.length;
      groupIds.set(groupName, group);
      groupPre.push(0);
    }
    itemGroup[i] = group;
    groupPre[group] = groupPre[group]! + layerCounts[i]!;
  }
  const groupVisible = new Array<number>(groupPre.length).fill(0);

  const colCount = new Int32Array(cols);
  const rowCount = new Int32Array(rows);
  const colBandCount = new Int32Array(cols);
  const rowBandCount = new Int32Array(rows);

  const bandCols = bandLineRange(cols, cellW, BOARD_WIDTH);
  const bandRows = bandLineRange(rows, cellH, BOARD_HEIGHT);
  const bandColSize = bandCols.end - bandCols.start + 1;
  const bandRowSize = bandRows.end - bandRows.start + 1;

  let union = 0;
  let colCenterSum = 0;
  let rowCenterSum = 0;
  let leftCount = 0;
  let minCol = cols;
  let maxCol = -1;
  let minRow = rows;
  let maxRow = -1;
  const halfCols = cols >> 1;

  for (let row = 0; row < rows; row++) {
    const inBandRow = row >= bandRows.start && row <= bandRows.end;
    const rowBase = row * cols;
    let rowBandOccupied = 0;
    for (let col = 0; col < cols; col++) {
      const cellOwner = owner[rowBase + col]!;
      if (cellOwner === NO_OWNER) continue;
      union++;
      colCenterSum += col + 0.5;
      rowCenterSum += row + 0.5;
      if (col < halfCols) leftCount++;
      if (col < minCol) minCol = col;
      if (col > maxCol) maxCol = col;
      if (row < minRow) minRow = row;
      if (row > maxRow) maxRow = row;
      colCount[col] = colCount[col]! + 1;
      rowCount[row] = rowCount[row]! + 1;
      if (inBandRow) colBandCount[col] = colBandCount[col]! + 1;
      if (col >= bandCols.start && col <= bandCols.end) rowBandOccupied++;
      const group = itemGroup[cellOwner]!;
      groupVisible[group] = groupVisible[group]! + 1;
    }
    rowBandCount[row] = rowBandOccupied;
  }

  // No foreground cell was sampled: neutral, finite and explicitly not evidence.
  if (union === 0) return neutralBalance();

  let groupDrift = 0;
  for (let group = 0; group < groupPre.length; group++) {
    const drift = Math.abs(groupVisible[group]! / union - groupPre[group]! / layerTotal);
    if (drift > groupDrift) groupDrift = drift;
  }

  const colPrefix = new Int32Array(cols + 1);
  for (let col = 0; col < cols; col++) {
    colPrefix[col + 1] = colPrefix[col]! + colCount[col]!;
  }
  const rowPrefix = new Int32Array(rows + 1);
  for (let row = 0; row < rows; row++) {
    rowPrefix[row + 1] = rowPrefix[row]! + rowCount[row]!;
  }

  const gapCols = longestInternalGap(colBandCount, cols, bandRowSize, colPrefix, union);
  const gapRows = longestInternalGap(rowBandCount, rows, bandColSize, rowPrefix, union);

  return {
    occupancy: union / totalCells,
    overlap: 1 - union / layerTotal,
    cx: colCenterSum / (union * cols),
    cy: rowCenterSum / (union * rows),
    leftShare: leftCount / union,
    groupDrift,
    bandX: gapCols / cols,
    bandY: gapRows / rows,
    spanX: (maxCol - minCol + 1) / cols,
    spanY: (maxRow - minRow + 1) / rows,
    sampled: true,
  };
}
