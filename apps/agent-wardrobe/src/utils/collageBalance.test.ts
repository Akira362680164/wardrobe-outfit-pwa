import { describe, expect, it } from 'vitest';
import {
  measureBoardBalance,
  type BalanceSample,
  type BoardBalance,
} from './collageBalance';

const BOARD_W = 384;
const BOARD_H = 240;

type Rect = readonly [x0: number, y0: number, x1: number, y1: number];

function rectPredicate(rect: Rect): (x: number, y: number) => boolean {
  const [x0, y0, x1, y1] = rect;
  return (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1;
}

function rectSample(id: number, group: string, rect: Rect): BalanceSample {
  const [x0, y0, x1, y1] = rect;
  return { id, group, x0, y0, x1, y1, contains: rectPredicate(rect) };
}

function customSample(
  id: number,
  group: string,
  box: Rect,
  contains: (x: number, y: number) => boolean,
): BalanceSample {
  const [x0, y0, x1, y1] = box;
  return { id, group, x0, y0, x1, y1, contains };
}

function fineCellRect(col: number, row: number, width = 1, height = 1): Rect {
  return [col * 4, row * 4, (col + width) * 4, (row + height) * 4];
}

function expectNeutral(result: BoardBalance): void {
  expect(result).toEqual({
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
  });
  for (const value of Object.values(result)) {
    if (typeof value === 'number') {
      expect(Number.isFinite(value)).toBe(true);
    }
  }
}

describe('occlusion, topmost ownership and group drift', () => {
  it('measures union coverage, occlusion share shift and visible centroid', () => {
    const items = [
      rectSample(1, 'top', [0, 0, 192, 240]),
      rectSample(2, 'bag', [0, 0, 96, 240]),
    ];
    const result = measureBoardBalance(items, true);

    expect(result.sampled).toBe(true);
    expect(result.occupancy).toBeCloseTo(0.5, 12); // 2880 / 5760
    expect(result.overlap).toBeCloseTo(1 / 3, 12); // 1 - 2880 / 4320
    expect(result.cx).toBeCloseTo(0.25, 12); // union center x = 96
    expect(result.cy).toBeCloseTo(0.5, 12);
    expect(result.leftShare).toBe(1);
    // bag: visible 0.5 vs pre 1/3; top: visible 0.5 vs pre 2/3.
    expect(result.groupDrift).toBeCloseTo(1 / 6, 12);
    expect(result.bandX).toBe(0);
    expect(result.bandY).toBe(0);
    expect(result.spanX).toBeCloseTo(0.5, 12);
    expect(result.spanY).toBe(1);
  });

  it('treats the last sample as the topmost owner', () => {
    const items = [
      rectSample(1, 'bag', [0, 0, 96, 240]),
      rectSample(2, 'top', [0, 0, 192, 240]),
    ];
    const result = measureBoardBalance(items, true);

    expect(result.occupancy).toBeCloseTo(0.5, 12);
    expect(result.overlap).toBeCloseTo(1 / 3, 12);
    // top now owns the whole union: visible 1 vs pre 2/3, bag visible 0 vs pre 1/3.
    expect(result.groupDrift).toBeCloseTo(1 / 3, 12);
    expect(result.cx).toBeCloseTo(0.25, 12);
    expect(result.leftShare).toBe(1);
  });

  it('aggregates same-group overlap before comparing visible and pre-occlusion shares', () => {
    const sameGroup = [
      rectSample(1, 'top', [96, 0, 192, 240]),
      rectSample(2, 'top', [144, 0, 240, 240]),
    ];
    const grouped = measureBoardBalance(sameGroup, true);

    expect(grouped.sampled).toBe(true);
    expect(grouped.occupancy).toBeCloseTo(0.375, 12); // 2160 / 5760
    expect(grouped.overlap).toBeCloseTo(0.25, 12); // 1 - 2160 / 2880
    expect(grouped.groupDrift).toBe(0); // both shares are 1 after group aggregation
    expect(grouped.cx).toBeCloseTo(0.4375, 12); // union [96, 240)
    expect(grouped.cy).toBeCloseTo(0.5, 12);
    expect(grouped.leftShare).toBeCloseTo(2 / 3, 12);
    expect(grouped.spanX).toBeCloseTo(0.375, 12);
    expect(grouped.spanY).toBe(1);
    expect(grouped.bandX).toBe(0);
    expect(grouped.bandY).toBe(0);

    const withShoes = measureBoardBalance(
      [...sameGroup, rectSample(3, 'shoes', [0, 0, 48, 48])],
      true,
    );
    // top visible 2160/2304 vs pre 2880/3024; shoes visible 144/2304 vs pre 144/3024.
    expect(withShoes.groupDrift).toBeCloseTo(5 / 336, 12);
    expect(withShoes.occupancy).toBeCloseTo(0.4, 12); // 2304 / 5760
    expect(withShoes.overlap).toBeCloseTo(1 - 2304 / 3024, 12);
  });
});

describe('alpha geometry and transparent holes', () => {
  it('excludes transparent holes and keeps back layers visible through them', () => {
    const outer = rectPredicate([144, 72, 240, 168]);
    const hole = rectPredicate([168, 96, 216, 144]);
    const frame = customSample(
      2,
      'bag',
      [144, 72, 240, 168],
      (x, y) => outer(x, y) && !hole(x, y),
    );
    const back = rectSample(1, 'top', [48, 24, 336, 216]);

    const stacked = measureBoardBalance([back, frame], true);
    expect(stacked.sampled).toBe(true);
    expect(stacked.occupancy).toBeCloseTo(0.6, 12); // union = back = 3456 / 5760
    expect(stacked.overlap).toBeCloseTo(1 / 9, 12); // 1 - 3456 / (3456 + 432)
    expect(stacked.cx).toBeCloseTo(0.5, 12);
    expect(stacked.cy).toBeCloseTo(0.5, 12);
    expect(stacked.leftShare).toBeCloseTo(0.5, 12);
    // bag visible 432/3456 vs pre 432/3888; top visible 3024/3456 vs pre 3456/3888.
    expect(stacked.groupDrift).toBeCloseTo(1 / 72, 12);
    expect(stacked.bandX).toBe(0);
    expect(stacked.bandY).toBe(0);
    expect(stacked.spanX).toBeCloseTo(0.75, 12);
    expect(stacked.spanY).toBeCloseTo(0.8, 12);

    const frameOnly = measureBoardBalance([frame], true);
    // 24x24 outer cells minus 12x12 hole = 432 of 5760 cells.
    expect(frameOnly.occupancy).toBeCloseTo(0.075, 12);
    expect(frameOnly.overlap).toBe(0);
    expect(frameOnly.groupDrift).toBe(0);
    expect(frameOnly.cx).toBeCloseTo(0.5, 12);
    expect(frameOnly.cy).toBeCloseTo(0.5, 12);
    expect(frameOnly.spanX).toBeCloseTo(0.25, 12);
    expect(frameOnly.spanY).toBeCloseTo(0.4, 12);
  });

  it('samples the predicate instead of trusting the sample box', () => {
    const small = rectPredicate([0, 0, 8, 8]);
    let calls = 0;
    const item = customSample(7, 'bag', [0, 0, BOARD_W, BOARD_H], (x, y) => {
      calls++;
      return small(x, y);
    });

    const result = measureBoardBalance([item], true);
    expect(calls).toBe(96 * 60);
    expect(result.sampled).toBe(true);
    expect(result.occupancy).toBeCloseTo(4 / 5760, 12);
    expect(result.overlap).toBe(0);
    expect(result.groupDrift).toBe(0);
    expect(result.cx).toBeCloseTo(1 / 96, 12);
    expect(result.cy).toBeCloseTo(1 / 60, 12);
    expect(result.leftShare).toBe(1);
    expect(result.spanX).toBeCloseTo(2 / 96, 12);
    expect(result.spanY).toBeCloseTo(2 / 60, 12);
    expect(result.bandX).toBe(0);
    expect(result.bandY).toBe(0);
  });
});

describe('internal empty bands', () => {
  const sideBlocks = [
    rectSample(1, 'left', [0, 0, 96, 240]),
    rectSample(2, 'right', [288, 0, 384, 240]),
  ];

  it('uses a strict 3% central-band threshold for columns', () => {
    const base = measureBoardBalance(sideBlocks, true);
    expect(base.bandX).toBeCloseTo(48 / 96, 12); // empty columns 24..71
    expect(base.bandY).toBe(0);
    expect(base.occupancy).toBeCloseTo(0.5, 12);
    expect(base.groupDrift).toBe(0);

    // One fine cell in column 40: 1/42 = 2.38% < 3%, column remains empty.
    const oneSpeck = measureBoardBalance(
      [...sideBlocks, rectSample(3, 'detail', fineCellRect(40, 10))],
      true,
    );
    expect(oneSpeck.bandX).toBeCloseTo(48 / 96, 12);

    // Two fine cells in column 40: 2/42 = 4.76% >= 3%, column splits the gap.
    const twoSpecks = measureBoardBalance(
      [
        ...sideBlocks,
        rectSample(3, 'detail', fineCellRect(40, 10)),
        rectSample(4, 'detail', fineCellRect(40, 11)),
      ],
      true,
    );
    // Runs: columns 24..39 (16) and 41..71 (31).
    expect(twoSpecks.bandX).toBeCloseTo(31 / 96, 12);
  });

  it('uses a strict 3% central-band threshold for rows', () => {
    const bands = [
      rectSample(1, 'top', [0, 0, 384, 12]), // rows 0..2
      rectSample(2, 'bottom', [0, 180, 384, 240]), // rows 45..59
    ];
    const base = measureBoardBalance(bands, true);
    expect(base.bandY).toBeCloseTo(42 / 60, 12); // empty rows 3..44
    expect(base.bandX).toBe(0);

    // Two fine cells in row 20: 2/68 = 2.94% < 3%, row remains empty.
    const twoSpecks = measureBoardBalance(
      [
        ...bands,
        rectSample(3, 'detail', fineCellRect(20, 20)),
        rectSample(4, 'detail', fineCellRect(30, 20)),
      ],
      true,
    );
    expect(twoSpecks.bandY).toBeCloseTo(42 / 60, 12);

    // Three fine cells in row 20: 3/68 = 4.41% >= 3%, gap splits into 17 and 24 rows.
    const threeSpecks = measureBoardBalance(
      [
        ...bands,
        rectSample(3, 'detail', fineCellRect(20, 20)),
        rectSample(4, 'detail', fineCellRect(30, 20)),
        rectSample(5, 'detail', fineCellRect(40, 20)),
      ],
      true,
    );
    expect(threeSpecks.bandY).toBeCloseTo(24 / 60, 12);
  });

  it('requires at least 15% of full visible area on both sides of a column band', () => {
    const left = rectSample(1, 'left', [0, 0, 24, 240]); // cols 0..5: 360 cells = 15%
    const right = rectSample(2, 'right', [248, 0, 384, 240]); // cols 62..95: 2040 cells
    const exact = measureBoardBalance([left, right], true);
    expect(exact.bandX).toBeCloseTo(56 / 96, 12); // empty columns 6..61
    expect(exact.bandY).toBe(0);
    expect(exact.leftShare).toBeCloseTo(0.15, 12);
    expect(exact.groupDrift).toBe(0);

    const leftInside = rectPredicate([0, 0, 24, 240]);
    const notched = customSample(
      1,
      'left',
      [0, 0, 24, 240],
      (x, y) => leftInside(x, y) && !(x < 4 && y < 4),
    );
    const below = measureBoardBalance([notched, right], true);
    // Left side has 359 / 2399 cells, just below 15%: no internal band qualifies.
    expect(below.bandX).toBe(0);
  });

  it('requires at least 15% of full visible area above and below a row band', () => {
    const top = rectSample(1, 'top', [0, 0, 384, 12]); // rows 0..2: 288 cells = 15%
    const bottom = rectSample(2, 'bottom', [0, 152, 384, 220]); // rows 38..54: 1632 cells
    const exact = measureBoardBalance([top, bottom], true);
    // Empty rows 3..37 qualify; bottom-edge rows 55..59 have no visible side below them.
    expect(exact.bandY).toBeCloseTo(35 / 60, 12);
    expect(exact.bandX).toBe(0);
    expect(exact.groupDrift).toBe(0);

    const topInside = rectPredicate([0, 0, 384, 12]);
    const notched = customSample(
      1,
      'top',
      [0, 0, 384, 12],
      (x, y) => topInside(x, y) && !(x < 4 && y < 4),
    );
    const below = measureBoardBalance([notched, bottom], true);
    // Top side has 287 / 1919 cells, just below 15%: no internal band qualifies.
    expect(below.bandY).toBe(0);
  });
});

describe('sparse edge-only content', () => {
  it('does not invent an internal band from a single corner sample', () => {
    const result = measureBoardBalance([rectSample(1, 'bag', [0, 0, 8, 8])], true);
    expect(result.sampled).toBe(true);
    expect(result.occupancy).toBeCloseTo(4 / 5760, 12);
    expect(result.overlap).toBe(0);
    expect(result.groupDrift).toBe(0);
    expect(result.cx).toBeCloseTo(1 / 96, 12);
    expect(result.cy).toBeCloseTo(1 / 60, 12);
    expect(result.leftShare).toBe(1);
    expect(result.spanX).toBeCloseTo(2 / 96, 12);
    expect(result.spanY).toBeCloseTo(2 / 60, 12);
    expect(result.bandX).toBe(0);
    expect(result.bandY).toBe(0);
  });

  it('does not invent an internal band from a single top strip', () => {
    const result = measureBoardBalance([rectSample(1, 'top', [0, 0, 384, 4])], true);
    expect(result.sampled).toBe(true);
    expect(result.occupancy).toBeCloseTo(96 / 5760, 12);
    expect(result.cx).toBeCloseTo(0.5, 12);
    expect(result.cy).toBeCloseTo(1 / 120, 12);
    expect(result.leftShare).toBe(0.5);
    expect(result.spanX).toBe(1);
    expect(result.spanY).toBeCloseTo(1 / 60, 12);
    expect(result.bandX).toBe(0);
    expect(result.bandY).toBe(0);
  });

  it('reports a real central gap between sparse opposite-edge samples', () => {
    const result = measureBoardBalance(
      [
        rectSample(1, 'left', [0, 112, 16, 128]), // cols 0..3, rows 28..31
        rectSample(2, 'right', [368, 112, 384, 128]), // cols 92..95, rows 28..31
      ],
      true,
    );
    expect(result.sampled).toBe(true);
    expect(result.occupancy).toBeCloseTo(32 / 5760, 12);
    expect(result.overlap).toBe(0);
    expect(result.groupDrift).toBe(0);
    expect(result.cx).toBeCloseTo(0.5, 12);
    expect(result.cy).toBeCloseTo(0.5, 12);
    expect(result.leftShare).toBe(0.5);
    expect(result.spanX).toBe(1);
    expect(result.spanY).toBeCloseTo(4 / 60, 12);
    // Columns 4..91 are empty in the middle 70% band, 50% of visible cells on each side.
    expect(result.bandX).toBeCloseTo(88 / 96, 12);
    // No visible cells above/below the extra empty rows, so bandY stays 0.
    expect(result.bandY).toBe(0);
  });
});

describe('empty, invalid and out-of-frame inputs', () => {
  it('returns finite neutral metrics for empty or fully transparent inputs', () => {
    expectNeutral(measureBoardBalance([], true));
    expectNeutral(measureBoardBalance([], false));
    expectNeutral(
      measureBoardBalance(
        [customSample(1, 'top', [0, 0, BOARD_W, BOARD_H], () => false)],
        true,
      ),
    );
    expectNeutral(
      measureBoardBalance(
        [customSample(1, 'top', [0, 0, BOARD_W, BOARD_H], () => false)],
        false,
      ),
    );
  });

  it('skips samples whose boxes miss the board or are invalid', () => {
    let calls = 0;
    const counted = (): boolean => {
      calls++;
      return true;
    };
    const invalid: BalanceSample[] = [
      customSample(1, 'off-right', [400, 0, 500, 100], counted),
      customSample(2, 'off-left', [-100, 0, -10, 100], counted),
      customSample(3, 'off-top', [0, -80, 100, 0], counted),
      customSample(4, 'off-bottom', [0, 250, 100, 300], counted),
      customSample(5, 'reversed', [100, 100, 50, 50], counted),
      customSample(6, 'zero-area', [10, 10, 10, 50], counted),
      customSample(7, 'nan', [Number.NaN, 0, 100, 100], counted),
      customSample(8, 'infinite', [0, 0, Number.POSITIVE_INFINITY, 100], counted),
    ];
    expectNeutral(measureBoardBalance(invalid, true));
    expectNeutral(measureBoardBalance(invalid, false));
    expect(calls).toBe(0);
  });

  it('clips overflowing samples to the fixed board and never samples outside it', () => {
    const xs = new Set<number>();
    const ys = new Set<number>();
    let calls = 0;
    const all = customSample(1, 'all', [-100, -100, 500, 400], (x, y) => {
      calls++;
      xs.add(x);
      ys.add(y);
      return true;
    });
    const full = measureBoardBalance([all], true);
    expect(full).toEqual({
      occupancy: 1,
      overlap: 0,
      cx: 0.5,
      cy: 0.5,
      leftShare: 0.5,
      groupDrift: 0,
      bandX: 0,
      bandY: 0,
      spanX: 1,
      spanY: 1,
      sampled: true,
    });
    expect(calls).toBe(5760);
    expect(Math.min(...xs)).toBe(2);
    expect(Math.max(...xs)).toBe(382);
    expect(Math.min(...ys)).toBe(2);
    expect(Math.max(...ys)).toBe(238);
    for (const x of xs) expect(x > 0 && x < BOARD_W).toBe(true);
    for (const y of ys) expect(y > 0 && y < BOARD_H).toBe(true);

    const partial = [-40, 0, 192, 240] as const;
    for (const fine of [true, false]) {
      const clipped = measureBoardBalance(
        [customSample(1, 'left', partial, rectPredicate(partial))],
        fine,
      );
      expect(clipped.sampled).toBe(true);
      expect(clipped.occupancy).toBeCloseTo(0.5, 12);
      expect(clipped.overlap).toBe(0);
      expect(clipped.cx).toBeCloseTo(0.25, 12);
      expect(clipped.cy).toBeCloseTo(0.5, 12);
      expect(clipped.leftShare).toBe(1);
      expect(clipped.bandX).toBe(0);
      expect(clipped.bandY).toBe(0);
      expect(clipped.spanX).toBeCloseTo(0.5, 12);
      expect(clipped.spanY).toBe(1);
    }
  });
});

describe('resolution accuracy', () => {
  it('is exact at both resolutions for grid-aligned rectangles', () => {
    const items = [rectSample(1, 'top', [96, 48, 288, 192])];
    for (const fine of [true, false]) {
      const result = measureBoardBalance(items, fine);
      expect(result.sampled).toBe(true);
      expect(result.occupancy).toBeCloseTo(0.3, 12); // 192/384 * 144/240
      expect(result.overlap).toBe(0);
      expect(result.cx).toBeCloseTo(0.5, 12);
      expect(result.cy).toBeCloseTo(0.5, 12);
      expect(result.leftShare).toBeCloseTo(0.5, 12);
      expect(result.groupDrift).toBe(0);
      expect(result.bandX).toBe(0);
      expect(result.bandY).toBe(0);
      expect(result.spanX).toBeCloseTo(0.5, 12);
      expect(result.spanY).toBeCloseTo(0.6, 12);
    }
  });

  it('approximates a circular alpha mask more accurately with the fine grid', () => {
    const radius = 60;
    const centerX = 192;
    const centerY = 120;
    const circle = customSample(
      1,
      'hat',
      [centerX - radius, centerY - radius, centerX + radius, centerY + radius],
      (x, y) => (x - centerX) ** 2 + (y - centerY) ** 2 <= radius * radius,
    );
    const fine = measureBoardBalance([circle], true);
    const coarse = measureBoardBalance([circle], false);
    const exactOccupancy = (Math.PI * radius * radius) / (BOARD_W * BOARD_H);

    expect(fine.sampled).toBe(true);
    expect(coarse.sampled).toBe(true);
    expect(fine.occupancy).toBeCloseTo(716 / 5760, 10);
    expect(coarse.occupancy).toBeCloseTo(172 / 1440, 10);
    expect(Math.abs(fine.occupancy - exactOccupancy)).toBeLessThan(
      Math.abs(coarse.occupancy - exactOccupancy),
    );
    expect(fine.spanX).toBeCloseTo(120 / BOARD_W, 10);
    expect(fine.spanY).toBeCloseTo(120 / BOARD_H, 10);
    expect(coarse.spanX).toBeCloseTo(112 / BOARD_W, 10);
    expect(coarse.spanY).toBeCloseTo(112 / BOARD_H, 10);
    for (const result of [fine, coarse]) {
      expect(result.cx).toBeCloseTo(0.5, 12);
      expect(result.cy).toBeCloseTo(0.5, 12);
      expect(result.leftShare).toBeCloseTo(0.5, 12);
      expect(result.overlap).toBe(0);
      expect(result.groupDrift).toBe(0);
      expect(result.bandX).toBe(0);
      expect(result.bandY).toBe(0);
    }
  });

  it('resolves a 4px-wide bar on the fine grid that falls between coarse cell centers', () => {
    const bar = [160, 0, 164, 240] as const;
    const items = [rectSample(1, 'accessory', bar)];

    const fine = measureBoardBalance(items, true);
    expect(fine.sampled).toBe(true);
    expect(fine.occupancy).toBeCloseTo(60 / 5760, 12);
    expect(fine.overlap).toBe(0);
    expect(fine.cx).toBeCloseTo(162 / BOARD_W, 12);
    expect(fine.cy).toBeCloseTo(0.5, 12);
    expect(fine.leftShare).toBe(1);
    expect(fine.spanX).toBeCloseTo(1 / 96, 12);
    expect(fine.spanY).toBe(1);
    expect(fine.bandX).toBe(0);
    expect(fine.bandY).toBe(0);

    // Coarse cell (20, *) is centered at x = 164, outside [160, 164).
    expectNeutral(measureBoardBalance(items, false));
  });

  it('uses finer central-band sampling in the fine grid', () => {
    const items = [
      rectSample(1, 'left', [0, 0, 96, 240]),
      rectSample(2, 'right', [288, 0, 384, 240]),
      rectSample(3, 'detail', [160, 36, 176, 40]),
    ];
    const fine = measureBoardBalance(items, true);
    // 4 fine columns each hold 1/42 < 3% band cells: columns stay empty, gap = 48 columns.
    expect(fine.bandX).toBeCloseTo(48 / 96, 12);
    const coarse = measureBoardBalance(items, false);
    // 2 coarse columns each hold 1/21 >= 3% band cells: gap splits into 8 and 14 columns.
    expect(coarse.bandX).toBeCloseTo(14 / 48, 12);
  });
});

describe('viewport independence and determinism', () => {
  function makeMixedSamples(): BalanceSample[] {
    return [
      rectSample(1, 'top', [48, 24, 336, 216]),
      rectSample(2, 'bag', [240, 96, 360, 192]),
      rectSample(3, 'shoes', [16, 176, 112, 232]),
    ];
  }

  it('returns identical results regardless of call history and never shares cached state', () => {
    const expected = measureBoardBalance(makeMixedSamples(), true);
    expect(expected.sampled).toBe(true);

    measureBoardBalance(makeMixedSamples(), false);
    measureBoardBalance([], true);
    measureBoardBalance([rectSample(9, 'all', [-50, -50, 500, 500])], true);

    const mutated = measureBoardBalance(makeMixedSamples(), true);
    mutated.occupancy = -1;
    mutated.bandX = -1;

    const fresh = measureBoardBalance(makeMixedSamples(), true);
    expect(fresh).toEqual(expected);
    expect(fresh.occupancy).toBeGreaterThan(0);
    expect(fresh.occupancy).toBeLessThanOrEqual(1);
  });

  it('samples only the fixed 384x240 cell centers for fine and coarse grids', () => {
    const collectCenters = (
      fine: boolean,
    ): { xs: number[]; ys: number[]; count: number; result: BoardBalance } => {
      const xs = new Set<number>();
      const ys = new Set<number>();
      let count = 0;
      const item = customSample(1, 'all', [-10, -10, 400, 260], (x, y) => {
        xs.add(x);
        ys.add(y);
        count++;
        return true;
      });
      const result = measureBoardBalance([item], fine);
      return {
        xs: [...xs].sort((a, b) => a - b),
        ys: [...ys].sort((a, b) => a - b),
        count,
        result,
      };
    };

    const fineFirst = collectCenters(true);
    const coarse = collectCenters(false);
    const fineAgain = collectCenters(true);

    expect(fineAgain).toEqual(fineFirst);
    expect(fineFirst.count).toBe(96 * 60);
    expect(fineFirst.xs).toEqual(Array.from({ length: 96 }, (_, index) => (index + 0.5) * 4));
    expect(fineFirst.ys).toEqual(Array.from({ length: 60 }, (_, index) => (index + 0.5) * 4));
    expect(fineFirst.result.occupancy).toBeCloseTo(1, 12);
    expect(fineFirst.result.cx).toBeCloseTo(0.5, 12);
    expect(fineFirst.result.cy).toBeCloseTo(0.5, 12);

    expect(coarse.count).toBe(48 * 30);
    expect(coarse.xs).toEqual(Array.from({ length: 48 }, (_, index) => (index + 0.5) * 8));
    expect(coarse.ys).toEqual(Array.from({ length: 30 }, (_, index) => (index + 0.5) * 8));
    expect(coarse.result.occupancy).toBeCloseTo(1, 12);
    expect(coarse.result.cx).toBeCloseTo(0.5, 12);
    expect(coarse.result.cy).toBeCloseTo(0.5, 12);
  });
});
